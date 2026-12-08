import mongoose from 'mongoose';

const SERVER_SELECTION_TIMEOUT_MS = 5000;
const connectionAttempts = new WeakMap();
const connectionStates = new Map([
  [0, 'disconnected'],
  [1, 'connected'],
  [2, 'connecting'],
  [3, 'disconnecting'],
]);

export function getDatabaseConnectionState(mongooseClient = mongoose) {
  return connectionStates.get(mongooseClient.connection.readyState) ?? 'unknown';
}

export function isDatabaseConnected(mongooseClient = mongoose) {
  return mongooseClient.connection.readyState === 1;
}

export async function connectDatabase(configuration, { mongooseClient = mongoose, logger } = {}) {
  if (typeof configuration?.MONGODB_URI !== 'string' || configuration.MONGODB_URI.length === 0) {
    throw new TypeError('A validated MongoDB URI is required to connect to the database.');
  }

  if (isDatabaseConnected(mongooseClient)) {
    return mongooseClient.connection;
  }

  const currentAttempt = connectionAttempts.get(mongooseClient);

  if (currentAttempt) {
    return currentAttempt;
  }

  if (getDatabaseConnectionState(mongooseClient) === 'connecting') {
    return mongooseClient.connection.asPromise();
  }

  const attempt = (async () => {
    try {
      await mongooseClient.connect(configuration.MONGODB_URI, {
        serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
      });
      logger?.info({ event: 'database.connected' }, 'MongoDB connection established');
      return mongooseClient.connection;
    } finally {
      connectionAttempts.delete(mongooseClient);
    }
  })();

  connectionAttempts.set(mongooseClient, attempt);
  return attempt;
}

export async function disconnectDatabase({ mongooseClient = mongoose, logger } = {}) {
  if (getDatabaseConnectionState(mongooseClient) === 'disconnected') {
    return;
  }

  await mongooseClient.disconnect();
  logger?.info({ event: 'database.disconnected' }, 'MongoDB connection closed');
}
