import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createServerLifecycle } from '../../src/server.js';
import { EnvironmentValidationError } from '../../src/config/env.js';

function makeDependencies(overrides = {}) {
  const processRef = new EventEmitter();
  processRef.exitCode = 0;
  const server = new EventEmitter();
  server.listening = false;
  server.listen = vi.fn(() => {
    server.listening = true;
    queueMicrotask(() => server.emit('listening'));
  });
  server.close = vi.fn((callback) => {
    server.listening = false;
    callback();
  });
  server.closeAllConnections = vi.fn();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const dependencies = {
    loadEnvironment: vi.fn(() => ({ synthetic: true })),
    validateStartupEnvironment: vi.fn(() => ({
      NODE_ENV: 'test',
      PORT: 5000,
      LOG_LEVEL: 'silent',
      SHUTDOWN_TIMEOUT_MS: 1000,
    })),
    createLogger: vi.fn(() => logger),
    connectDatabase: vi.fn(async () => {}),
    disconnectDatabase: vi.fn(async () => {}),
    isDatabaseConnected: vi.fn(() => true),
    createApp: vi.fn(() => ({})),
    createHttpServer: vi.fn(() => server),
    exitProcess: vi.fn(),
    writeStartupDiagnostic: vi.fn(),
    processRef,
    ...overrides,
  };

  return { dependencies, logger, processRef, server };
}

describe('server lifecycle', () => {
  it('starts with injected infrastructure and marks ready only after listening', async () => {
    const { dependencies, processRef, server } = makeDependencies();
    const lifecycle = createServerLifecycle(dependencies);
    const running = await lifecycle.start();

    expect(running.server).toBe(server);
    expect(lifecycle.state.ready).toBe(true);
    expect(dependencies.connectDatabase).toHaveBeenCalledOnce();
    expect(dependencies.createApp).toHaveBeenCalledWith(
      expect.objectContaining({
        startupReady: expect.any(Function),
        shuttingDown: expect.any(Function),
      }),
    );
    expect(processRef.listenerCount('SIGTERM')).toBe(1);
    expect(await running.shutdown()).toBe(0);
    expect(lifecycle.state.ready).toBe(false);
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
    expect(processRef.listenerCount('SIGTERM')).toBe(0);
  });

  it('starts the expiry runner after listening and awaits it before database disconnect', async () => {
    let finishRunner;
    const runner = {
      start: vi.fn(),
      stop: vi.fn(
        () =>
          new Promise((resolve) => {
            finishRunner = resolve;
          }),
      ),
    };
    const processDuePurchases = vi.fn();
    const { dependencies } = makeDependencies({
      createApp: vi.fn(({ onCheckoutService }) => {
        onCheckoutService({ processDuePurchases });
        return {};
      }),
      createReservationExpiryRunner: vi.fn(() => runner),
    });
    const lifecycle = createServerLifecycle(dependencies);
    const running = await lifecycle.start();

    expect(dependencies.createReservationExpiryRunner).toHaveBeenCalledWith(
      expect.objectContaining({
        processDuePurchases,
        logger: dependencies.createLogger.mock.results[0].value,
      }),
    );
    expect(runner.start).toHaveBeenCalledOnce();
    const stopping = running.shutdown();
    expect(runner.stop).toHaveBeenCalledOnce();
    expect(dependencies.disconnectDatabase).not.toHaveBeenCalled();
    finishRunner();
    await stopping;
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
  });

  it('does not connect when startup configuration validation fails', async () => {
    const { dependencies, processRef } = makeDependencies({
      validateStartupEnvironment: vi.fn(() => {
        throw new EnvironmentValidationError(['AUTH_JWT_SECRET']);
      }),
    });
    const lifecycle = createServerLifecycle(dependencies);

    await expect(lifecycle.start()).rejects.toBeInstanceOf(EnvironmentValidationError);
    expect(dependencies.connectDatabase).not.toHaveBeenCalled();
    expect(processRef.listenerCount('SIGINT')).toBe(0);
    expect(dependencies.writeStartupDiagnostic).toHaveBeenCalledWith(
      expect.stringContaining('"invalidVariables":["AUTH_JWT_SECRET"]'),
    );
  });

  it('cleans up after a database connection failure', async () => {
    const { dependencies } = makeDependencies({
      connectDatabase: vi.fn(async () => {
        throw new Error('synthetic db failure');
      }),
    });
    const lifecycle = createServerLifecycle(dependencies);

    await expect(lifecycle.start()).rejects.toThrow('synthetic db failure');
    expect(dependencies.createHttpServer).not.toHaveBeenCalled();
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
    expect(dependencies.writeStartupDiagnostic).toHaveBeenCalledWith(
      expect.stringContaining('"stage":"database-connection"'),
    );
  });

  it('reports a safe database startup diagnostic without exposing provider error text', async () => {
    const secret = 'mongodb+srv://private-user:private-password@example.invalid/private-db';
    const { dependencies } = makeDependencies({
      connectDatabase: vi.fn(async () => {
        throw new Error(secret);
      }),
    });
    const lifecycle = createServerLifecycle(dependencies);

    await expect(lifecycle.start()).rejects.toThrow(secret);
    const diagnostic = dependencies.writeStartupDiagnostic.mock.calls[0][0];
    expect(diagnostic).toContain('"stage":"database-connection"');
    expect(diagnostic).not.toContain(secret);
    expect(diagnostic).not.toContain('private-password');
  });

  it('reports safe HTTP binding codes and closes startup dependencies', async () => {
    const { dependencies, server } = makeDependencies();
    server.listen = vi.fn(() => {
      queueMicrotask(() =>
        server.emit('error', Object.assign(new Error('address is in use'), { code: 'EADDRINUSE' })),
      );
    });
    const lifecycle = createServerLifecycle(dependencies);

    await expect(lifecycle.start()).rejects.toMatchObject({ code: 'EADDRINUSE' });
    const diagnostic = dependencies.writeStartupDiagnostic.mock.calls[0][0];
    expect(diagnostic).toContain('"stage":"http-listen"');
    expect(diagnostic).toContain('"code":"EADDRINUSE"');
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
  });

  it('finishes cleanup after a shutdown signal interrupts database startup', async () => {
    let finishConnection;
    const { dependencies, processRef } = makeDependencies({
      connectDatabase: vi.fn(
        () =>
          new Promise((resolveConnection) => {
            finishConnection = resolveConnection;
          }),
      ),
    });
    const lifecycle = createServerLifecycle(dependencies);
    const starting = lifecycle.start();

    processRef.emit('SIGTERM');
    finishConnection();

    await expect(starting).rejects.toThrow('Startup interrupted');
    expect(dependencies.createHttpServer).not.toHaveBeenCalled();
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
    expect(lifecycle.state.ready).toBe(false);
  });

  it('cleans up the database when HTTP listening fails', async () => {
    const { dependencies, server } = makeDependencies();
    server.listen = vi.fn(() => {
      queueMicrotask(() =>
        server.emit('error', Object.assign(new Error('busy'), { code: 'EADDRINUSE' })),
      );
    });
    const lifecycle = createServerLifecycle(dependencies);

    await expect(lifecycle.start()).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
    expect(lifecycle.state.ready).toBe(false);
  });

  it('coalesces repeated shutdown requests', async () => {
    const { dependencies } = makeDependencies();
    const lifecycle = createServerLifecycle(dependencies);
    const running = await lifecycle.start();

    const firstShutdown = running.shutdown('test');
    const secondShutdown = running.shutdown('repeat');
    expect(firstShutdown).toBe(secondShutdown);
    await firstShutdown;
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
  });

  it('handles SIGINT by withdrawing readiness and shutting down once', async () => {
    const { dependencies, processRef } = makeDependencies();
    const lifecycle = createServerLifecycle(dependencies);
    const running = await lifecycle.start();

    processRef.emit('SIGINT');
    await new Promise((resolveSignal) => {
      setImmediate(resolveSignal);
    });

    expect(lifecycle.state.ready).toBe(false);
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
    expect(processRef.exitCode).toBe(0);
    expect(processRef.listenerCount('SIGINT')).toBe(0);
    await running.shutdown();
  });

  it('attempts database cleanup even when HTTP server closure fails', async () => {
    const { dependencies, server } = makeDependencies();
    server.close = vi.fn((callback) => callback(new Error('synthetic close error')));
    const lifecycle = createServerLifecycle(dependencies);
    const running = await lifecycle.start();

    expect(await running.shutdown()).toBe(1);
    expect(dependencies.disconnectDatabase).toHaveBeenCalledOnce();
  });

  it('bounds the full cleanup lifecycle and closes lingering connections at deadline', async () => {
    const { dependencies, server } = makeDependencies({
      disconnectDatabase: vi.fn(() => new Promise(() => {})),
      validateStartupEnvironment: vi.fn(() => ({
        NODE_ENV: 'test',
        PORT: 5000,
        LOG_LEVEL: 'silent',
        SHUTDOWN_TIMEOUT_MS: 5,
      })),
    });
    const lifecycle = createServerLifecycle(dependencies);
    const running = await lifecycle.start();

    expect(await running.shutdown()).toBe(1);
    expect(server.closeAllConnections).toHaveBeenCalledOnce();
  });

  it('invokes the process-boundary exit handler when a signal shutdown times out', async () => {
    const { dependencies, processRef, server } = makeDependencies({
      disconnectDatabase: vi.fn(() => new Promise(() => {})),
      validateStartupEnvironment: vi.fn(() => ({
        NODE_ENV: 'test',
        PORT: 5000,
        LOG_LEVEL: 'silent',
        SHUTDOWN_TIMEOUT_MS: 5,
      })),
    });
    const lifecycle = createServerLifecycle(dependencies);
    await lifecycle.start();

    processRef.emit('SIGTERM');
    await new Promise((resolveSignal) => {
      setTimeout(resolveSignal, 20);
    });

    expect(server.closeAllConnections).toHaveBeenCalledOnce();
    expect(dependencies.exitProcess).toHaveBeenCalledWith(1);
    expect(lifecycle.state.shutdownTimedOut).toBe(true);
  });

  it('returns an unsuccessful status when cleanup fails', async () => {
    const { dependencies } = makeDependencies({
      disconnectDatabase: vi.fn(async () => {
        throw new Error('synthetic close failure');
      }),
    });
    const lifecycle = createServerLifecycle(dependencies);
    const running = await lifecycle.start();

    expect(await running.shutdown()).toBe(1);
  });

  it('uses the injected process exit handler after signal cleanup fails', async () => {
    const { dependencies, processRef } = makeDependencies({
      disconnectDatabase: vi.fn(async () => {
        throw new Error('synthetic disconnect failure');
      }),
    });
    const lifecycle = createServerLifecycle(dependencies);
    await lifecycle.start();

    processRef.emit('SIGTERM');
    await new Promise((resolveSignal) => {
      setImmediate(resolveSignal);
    });

    expect(dependencies.exitProcess).toHaveBeenCalledWith(1);
    expect(lifecycle.state.shutdownFailed).toBe(true);
  });

  it('imports without registering process handlers or starting a server', async () => {
    vi.resetModules();
    const signalHandlerCounts = ['SIGINT', 'SIGTERM'].map((signal) =>
      process.listenerCount(signal),
    );

    await import('../../src/server.js');

    expect(['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal))).toEqual(
      signalHandlerCounts,
    );
  });
});
