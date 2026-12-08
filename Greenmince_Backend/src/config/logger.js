import pino from 'pino';
import { AppError } from '../utils/AppError.js';

const redactedPaths = [
  'password',
  '*.password',
  'token',
  '*.token',
  'secret',
  '*.secret',
  'apiKey',
  '*.apiKey',
  'api_key',
  '*.api_key',
  'accessToken',
  '*.accessToken',
  'refreshToken',
  '*.refreshToken',
  'MONGODB_URI',
  '*.MONGODB_URI',
  'DATABASE_URL',
  '*.DATABASE_URL',
  'connectionString',
  '*.connectionString',
  'authorization',
  '*.authorization',
  'cookie',
  '*.cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers.set-cookie',
  'req.headers.proxy-authorization',
  'req.headers.x-api-key',
  'req.query',
  'req.body',
  'env',
  '*.env',
];

const knownErrorNames = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'URIError',
  'AggregateError',
]);

export function getSafeErrorName(error) {
  return knownErrorNames.has(error?.name) ? error.name : 'Error';
}

export function serializeErrorSafely(error) {
  if (error instanceof AppError) {
    return {
      type: 'AppError',
      statusCode: error.statusCode,
      code: error.code,
      operational: true,
    };
  }

  return { type: getSafeErrorName(error) };
}

export function serializeRequestSafely(request) {
  let path = '/';

  try {
    path = new URL(request.url, 'http://localhost').pathname;
  } catch {
    path = '/invalid-path';
  }

  return {
    id: request.id,
    method: request.method,
    path,
  };
}

export function serializeResponseSafely(response) {
  return { statusCode: response.statusCode };
}

export function createLogger({ level = 'info', destination, enabled = true } = {}) {
  return pino(
    {
      level,
      enabled,
      base: { service: 'greenmince-backend' },
      redact: { paths: redactedPaths, censor: '[Redacted]' },
      serializers: {
        err: serializeErrorSafely,
        req: serializeRequestSafely,
        res: serializeResponseSafely,
      },
    },
    destination,
  );
}
