import { describe, expect, it, vi } from 'vitest';
import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseConnectionState,
  isDatabaseConnected,
} from '../../src/config/database.js';

function createMongooseClient(readyState = 0) {
  const client = {
    connection: {
      readyState,
      asPromise: vi.fn(async () => client.connection),
    },
    connect: vi.fn(async () => {
      client.connection.readyState = 1;
      return client;
    }),
    disconnect: vi.fn(async () => {
      client.connection.readyState = 0;
    }),
  };

  return client;
}

const configuration = { MONGODB_URI: 'mongodb://127.0.0.1:27017/synthetic-test' };

describe('database connection management', () => {
  it('connects with a bounded server selection timeout', async () => {
    const mongooseClient = createMongooseClient();
    const logger = { info: vi.fn(), error: vi.fn() };

    await connectDatabase(configuration, { mongooseClient, logger });

    expect(mongooseClient.connect).toHaveBeenCalledWith(configuration.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    });
    expect(logger.info).toHaveBeenCalledOnce();
    expect(isDatabaseConnected(mongooseClient)).toBe(true);
  });

  it('reuses an already established connection', async () => {
    const mongooseClient = createMongooseClient(1);

    const connection = await connectDatabase(configuration, { mongooseClient });

    expect(connection).toBe(mongooseClient.connection);
    expect(mongooseClient.connect).not.toHaveBeenCalled();
  });

  it('shares an in-progress connection attempt', async () => {
    let finishConnection;
    const mongooseClient = createMongooseClient();
    mongooseClient.connect.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishConnection = resolve;
        }),
    );

    const firstAttempt = connectDatabase(configuration, { mongooseClient });
    const secondAttempt = connectDatabase(configuration, { mongooseClient });
    finishConnection();

    await Promise.all([firstAttempt, secondAttempt]);

    expect(mongooseClient.connect).toHaveBeenCalledOnce();
  });

  it('propagates connection failures for logging at the owning boundary', async () => {
    const mongooseClient = createMongooseClient();
    const logger = { info: vi.fn(), error: vi.fn() };
    const secretMessage = 'mongodb password must-not-be-logged';
    mongooseClient.connect.mockRejectedValueOnce(new Error(secretMessage));

    await expect(connectDatabase(configuration, { mongooseClient, logger })).rejects.toThrow(
      secretMessage,
    );
    expect(logger.error).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(secretMessage);
  });

  it('disconnects an established connection and skips an already disconnected client', async () => {
    const mongooseClient = createMongooseClient(1);

    await disconnectDatabase({ mongooseClient });
    await disconnectDatabase({ mongooseClient });

    expect(mongooseClient.disconnect).toHaveBeenCalledOnce();
    expect(getDatabaseConnectionState(mongooseClient)).toBe('disconnected');
  });

  it('exposes safe connection states without database details', () => {
    const mongooseClient = createMongooseClient(2);

    expect(getDatabaseConnectionState(mongooseClient)).toBe('connecting');
    expect(isDatabaseConnected(mongooseClient)).toBe(false);
  });
});
