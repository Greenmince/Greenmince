import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase, isDatabaseConnected } from './config/database.js';
import {
  EnvironmentValidationError,
  loadEnvironment,
  validateStartupEnvironment,
} from './config/env.js';
import { createLogger, getSafeErrorName } from './config/logger.js';
import { createReservationExpiryRunner } from './modules/orders/reservationExpiryRunner.js';

function listen(server, port) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolveListen();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen(port);
    } catch (error) {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
      rejectListen(error);
    }
  });
}

export function createServerLifecycle(overrides = {}) {
  const dependencies = {
    loadEnvironment,
    validateStartupEnvironment,
    createLogger,
    connectDatabase,
    disconnectDatabase,
    isDatabaseConnected,
    createApp,
    createHttpServer: createServer,
    createReservationExpiryRunner,
    processRef: process,
    setTimeout,
    clearTimeout,
    writeStartupDiagnostic: (line) => process.stderr.write(`${line}\n`),
    ...overrides,
  };
  const state = {
    ready: false,
    shuttingDown: false,
    startupInterrupted: false,
    shutdownTimedOut: false,
    shutdownFailed: false,
  };
  let server;
  let logger;
  let configuration;
  let databaseAttempted = false;
  let reservationExpiryRunner;
  let shutdownPromise;
  let signalHandlers = [];
  let startupStage = 'environment-loading';

  async function closeServer() {
    if (!server?.listening) return;
    await new Promise((resolveClose, rejectClose) => {
      server.close((error) => (error ? rejectClose(error) : resolveClose()));
    });
  }

  function shutdown(reason = 'shutdown') {
    if (shutdownPromise) return shutdownPromise;
    state.shuttingDown = true;
    state.ready = false;
    const expiryStop = reservationExpiryRunner?.stop() ?? Promise.resolve();
    shutdownPromise = (async () => {
      let timedOut = false;
      let timer;
      const deadline = new Promise((resolveDeadline) => {
        timer = dependencies.setTimeout(() => {
          timedOut = true;
          state.shutdownTimedOut = true;
          server?.closeAllConnections?.();
          resolveDeadline();
        }, configuration?.SHUTDOWN_TIMEOUT_MS ?? 10000);
        timer.unref?.();
      });
      const cleanup = (async () => {
        let cleanupError;

        try {
          await closeServer();
        } catch (error) {
          cleanupError = error;
        }

        try {
          await expiryStop;
        } catch (error) {
          cleanupError ??= error;
        }

        if (databaseAttempted) {
          try {
            await dependencies.disconnectDatabase({ logger });
          } catch (error) {
            cleanupError ??= error;
          }
        }

        if (cleanupError) throw cleanupError;
      })();

      try {
        await Promise.race([cleanup, deadline]);
        if (timedOut) {
          cleanup.catch((error) =>
            logger?.error(
              { event: 'shutdown.cleanup_failed', errorName: getSafeErrorName(error) },
              'Shutdown cleanup failed after deadline',
            ),
          );
          logger?.error({ event: 'shutdown.timeout', reason }, 'Shutdown deadline exceeded');
          state.shutdownFailed = true;
          return 1;
        }
        logger?.info({ event: 'shutdown.complete', reason }, 'Server shutdown complete');
        return 0;
      } catch (error) {
        logger?.error(
          { event: 'shutdown.cleanup_failed', errorName: getSafeErrorName(error) },
          'Server cleanup failed',
        );
        state.shutdownFailed = true;
        return 1;
      } finally {
        if (timer) dependencies.clearTimeout(timer);
        for (const [signal, handler] of signalHandlers)
          dependencies.processRef.removeListener(signal, handler);
        signalHandlers = [];
      }
    })();
    return shutdownPromise;
  }

  function installSignalHandlers() {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const handler = () => {
        if (!state.ready) {
          state.startupInterrupted = true;
          state.shuttingDown = true;
          return;
        }
        void shutdown(signal)
          .then((status) => {
            dependencies.processRef.exitCode = Math.max(
              dependencies.processRef.exitCode ?? 0,
              status,
            );
            if (status !== 0) dependencies.exitProcess?.(status);
          })
          .catch(() => {
            dependencies.processRef.exitCode = 1;
            dependencies.exitProcess?.(1);
          });
      };
      dependencies.processRef.on(signal, handler);
      signalHandlers.push([signal, handler]);
    }
  }

  async function start() {
    try {
      const loadedConfiguration = dependencies.loadEnvironment();
      startupStage = 'environment-validation';
      configuration = dependencies.validateStartupEnvironment(loadedConfiguration);
      startupStage = 'logger-initialization';
      logger = dependencies.createLogger({ level: configuration.LOG_LEVEL });
      installSignalHandlers();
      startupStage = 'database-connection';
      databaseAttempted = true;
      await dependencies.connectDatabase(configuration, { logger });
      if (state.startupInterrupted) throw new Error('Startup interrupted');
      startupStage = 'application-initialization';
      const app = dependencies.createApp({
        configuration,
        databaseConnected: dependencies.isDatabaseConnected,
        startupReady: () => state.ready,
        shuttingDown: () => state.shuttingDown,
        logger,
        onCheckoutService: (service) => {
          if (typeof service?.processDuePurchases === 'function')
            reservationExpiryRunner = dependencies.createReservationExpiryRunner({
              processDuePurchases: service.processDuePurchases,
              logger,
            });
        },
      });
      server = dependencies.createHttpServer(app);
      startupStage = 'http-listen';
      await listen(server, configuration.PORT);
      if (state.startupInterrupted || state.shuttingDown) throw new Error('Startup interrupted');
      state.ready = true;
      reservationExpiryRunner?.start();
      logger.info(
        { event: 'server.started', port: configuration.PORT },
        'Greenmince backend started',
      );
      return { server, configuration, logger, shutdown, state };
    } catch (error) {
      state.ready = false;
      state.shuttingDown = true;
      logger?.error(
        {
          event: 'server.startup_failed',
          errorName: getSafeErrorName(error),
          ...(error?.code === 'EADDRINUSE' || error?.code === 'EACCES' ? { code: error.code } : {}),
        },
        'Greenmince backend startup failed',
      );
      const diagnostic = {
        event: 'server.startup_failed',
        stage: startupStage,
        errorName: getSafeErrorName(error),
        ...(error instanceof EnvironmentValidationError
          ? { invalidVariables: error.invalidVariables }
          : {}),
        ...(error?.code === 'EADDRINUSE' || error?.code === 'EACCES' ? { code: error.code } : {}),
      };
      dependencies.writeStartupDiagnostic(JSON.stringify(diagnostic));
      if (server?.listening || databaseAttempted) {
        await shutdown('startup-failure');
      } else {
        for (const [signal, handler] of signalHandlers)
          dependencies.processRef.removeListener(signal, handler);
        signalHandlers = [];
      }
      throw error;
    }
  }

  return { start, shutdown, state };
}

export async function startServer(overrides) {
  return createServerLifecycle(overrides).start();
}

const isDirectExecution =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  const lifecycle = createServerLifecycle({ exitProcess: (status) => process.exit(status) });
  lifecycle.start().catch(() => {
    if (lifecycle.state.shutdownFailed) {
      process.exit(1);
    }
    process.exitCode = 1;
  });
}
