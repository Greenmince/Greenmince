import dotenv from 'dotenv';
import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { isAbsolute, resolve } from 'node:path';
import { AuthConfigurationError, validateAuthConfiguration } from './auth/authConfig.js';

const envFilePath = fileURLToPath(new URL('../../.env', import.meta.url));
const defaultMediaStorageRoot = fileURLToPath(
  new URL('../../../../Greenmince_Media/', import.meta.url),
);
const supportedLogLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

function parsePositiveInteger(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return Number(value);
  }

  return value;
}

const portSchema = z
  .preprocess(parsePositiveInteger, z.number().int().min(1).max(65535))
  .default(5000);

const positiveIntegerSchema = z.preprocess(
  parsePositiveInteger,
  z.number().int().min(1).max(2147483647),
);
const booleanSchema = z.preprocess((value) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}, z.boolean());

function hasValidStandardMongoHosts(uri) {
  const match = /^mongodb:\/\/(?:[^@/?#]+@)?([^/?#]+)(?:\/[^?#]*)?(?:\?[^#]*)?$/.exec(uri);

  if (!match) {
    return false;
  }

  const hosts = match[1].split(',');

  return hosts.every((host) => {
    if (!host || host.endsWith(':')) {
      return false;
    }

    try {
      const parsedHost = new URL(`http://${host}`);
      return (
        parsedHost.hostname.length > 0 &&
        parsedHost.pathname === '/' &&
        parsedHost.search === '' &&
        parsedHost.hash === ''
      );
    } catch {
      return false;
    }
  });
}

const corsOriginSchema = z
  .string()
  .superRefine((origin, context) => {
    try {
      const parsedOrigin = new URL(origin);
      const isHttpOrigin = parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:';
      const hasOnlyOriginParts =
        parsedOrigin.username === '' &&
        parsedOrigin.password === '' &&
        parsedOrigin.pathname === '/' &&
        parsedOrigin.search === '' &&
        parsedOrigin.hash === '';

      if (!isHttpOrigin || !parsedOrigin.hostname || !hasOnlyOriginParts || origin === '*') {
        context.addIssue({ code: 'custom', message: 'Invalid origin.' });
      }
    } catch {
      context.addIssue({ code: 'custom', message: 'Invalid origin.' });
    }
  })
  .transform((origin) => new URL(origin).origin);

const corsOriginsSchema = z
  .preprocess((value) => {
    if (value === undefined || value === '') {
      return [];
    }

    if (typeof value === 'string') {
      return value.split(',').map((origin) => origin.trim());
    }

    return value;
  }, z.array(corsOriginSchema))
  .transform((origins) => [...new Set(origins)])
  .default([]);

const mongoUriSchema = z
  .string()
  .min(1)
  .superRefine((uri, context) => {
    let parsedUri;

    try {
      parsedUri = new URL(uri);
    } catch {
      if (hasValidStandardMongoHosts(uri)) {
        return;
      }

      context.addIssue({ code: 'custom', message: 'Invalid MongoDB URI.' });
      return;
    }

    const isSrvProtocol = parsedUri.protocol === 'mongodb+srv:';
    const isStandardProtocol = parsedUri.protocol === 'mongodb:';
    const hasHost = parsedUri.hostname.length > 0;
    const validSrvPort = parsedUri.protocol !== 'mongodb+srv:' || parsedUri.port === '';
    const validStandardUri = isStandardProtocol && hasValidStandardMongoHosts(uri);
    const validSrvUri = isSrvProtocol && hasHost && validSrvPort;

    if ((!validStandardUri && !validSrvUri) || parsedUri.hash !== '') {
      context.addIssue({ code: 'custom', message: 'Invalid MongoDB URI.' });
    }
  })
  .optional();

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: portSchema,
  MONGODB_URI: mongoUriSchema,
  CORS_ORIGINS: corsOriginsSchema,
  LOG_LEVEL: z.enum(supportedLogLevels).default('info'),
  RATE_LIMIT_WINDOW_MS: positiveIntegerSchema.default(900000),
  RATE_LIMIT_MAX_REQUESTS: positiveIntegerSchema.default(300),
  SHUTDOWN_TIMEOUT_MS: positiveIntegerSchema.default(10000),
  AUTH_ENABLED: booleanSchema.default(false),
  MEDIA_STORAGE_ROOT: z
    .string()
    .trim()
    .min(1)
    .refine(isAbsolute, 'MEDIA_STORAGE_ROOT must be an absolute path.')
    .default(defaultMediaStorageRoot)
    .transform((value) => resolve(value)),
  MEDIA_MAX_UPLOAD_BYTES: z
    .preprocess(
      parsePositiveInteger,
      z
        .number()
        .int()
        .min(1024)
        .max(20 * 1024 * 1024),
    )
    .default(5 * 1024 * 1024),
});

export class EnvironmentValidationError extends Error {
  constructor(invalidVariables) {
    super(`Invalid environment configuration for: ${invalidVariables.join(', ')}`);
    this.name = 'EnvironmentValidationError';
    this.invalidVariables = invalidVariables;
  }
}

export function validateEnvironment(environment) {
  const result = environmentSchema.safeParse(environment);

  if (!result.success) {
    const invalidVariables = [
      ...new Set(
        result.error.issues
          .map((issue) => issue.path[0])
          .filter((variable) => typeof variable === 'string'),
      ),
    ];

    throw new EnvironmentValidationError(invalidVariables);
  }

  let authConfiguration = Object.freeze({ enabled: false });
  if (result.data.AUTH_ENABLED) {
    try {
      authConfiguration = validateAuthConfiguration(environment);
    } catch (error) {
      if (error instanceof AuthConfigurationError) {
        throw new EnvironmentValidationError(error.invalidVariables);
      }
      throw error;
    }
  }

  return Object.freeze({ ...result.data, auth: authConfiguration });
}

export function validateStartupEnvironment(environment) {
  const configuration = validateEnvironment(environment);

  if (!configuration.MONGODB_URI) {
    throw new EnvironmentValidationError(['MONGODB_URI']);
  }

  return configuration;
}

export function loadEnvironment({ environment = process.env, path = envFilePath } = {}) {
  if (environment.GREENMINCE_DISABLE_DOTENV === 'true') return environment;
  const result = dotenv.config({ path, processEnv: environment, override: false });

  if (result.error && result.error.code !== 'ENOENT') {
    throw new Error('Unable to load the backend environment file.');
  }

  // Return the complete input only to the startup validation boundary. Parsing it
  // here would strip authentication and SMTP keys before validateStartupEnvironment.
  return environment;
}
