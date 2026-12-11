import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  EnvironmentValidationError,
  loadEnvironment,
  validateEnvironment,
  validateStartupEnvironment,
} from '../../src/config/env.js';

const defaults = {
  NODE_ENV: 'development',
  PORT: 5000,
  CORS_ORIGINS: [],
  LOG_LEVEL: 'info',
  RATE_LIMIT_WINDOW_MS: 900000,
  RATE_LIMIT_MAX_REQUESTS: 300,
  SHUTDOWN_TIMEOUT_MS: 10000,
  AUTH_ENABLED: false,
  auth: { enabled: false },
};

const invalidCorsOrigins = ['*', 'null', 'ftp://shop.example.com', 'https://shop.example.com/path'];
const supportedLogLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

describe('validateEnvironment', () => {
  it.each(['development', 'test', 'production'])('accepts NODE_ENV=%s', (nodeEnv) => {
    expect(validateEnvironment({ NODE_ENV: nodeEnv, PORT: '8080' })).toEqual({
      ...defaults,
      NODE_ENV: nodeEnv,
      PORT: 8080,
    });
  });

  it('uses defaults when supported variables are absent', () => {
    expect(validateEnvironment({})).toEqual(defaults);
  });

  it('converts a valid PORT string to an integer', () => {
    const config = validateEnvironment({ PORT: '4321' });

    expect(config.PORT).toBe(4321);
    expect(Number.isInteger(config.PORT)).toBe(true);
  });

  it.each([
    ['invalid NODE_ENV', { NODE_ENV: 'staging' }, 'NODE_ENV'],
    ['non-numeric PORT', { PORT: 'not-a-port' }, 'PORT'],
    ['decimal PORT', { PORT: '5000.5' }, 'PORT'],
    ['zero PORT', { PORT: '0' }, 'PORT'],
    ['negative PORT', { PORT: '-1' }, 'PORT'],
    ['out-of-range PORT', { PORT: '65536' }, 'PORT'],
    ['empty NODE_ENV', { NODE_ENV: '' }, 'NODE_ENV'],
    ['empty PORT', { PORT: '' }, 'PORT'],
  ])('rejects %s and identifies the variable', (_description, environment, variable) => {
    expect(() => validateEnvironment(environment)).toThrow(
      expect.objectContaining({ invalidVariables: expect.arrayContaining([variable]) }),
    );
  });

  it('normalizes and deduplicates allowed CORS origins', () => {
    expect(
      validateEnvironment({
        CORS_ORIGINS:
          ' https://shop.example.com/,https://admin.example.com,https://shop.example.com',
      }).CORS_ORIGINS,
    ).toEqual(['https://shop.example.com', 'https://admin.example.com']);
  });

  it.each(invalidCorsOrigins)('rejects invalid CORS origin %s', (origin) => {
    expect(() => validateEnvironment({ CORS_ORIGINS: origin })).toThrow(
      expect.objectContaining({ invalidVariables: ['CORS_ORIGINS'] }),
    );
  });

  it('validates MongoDB URI structure without requiring it for base configuration', () => {
    expect(validateEnvironment({}).MONGODB_URI).toBeUndefined();
    expect(
      validateEnvironment({ MONGODB_URI: 'mongodb://localhost:27017/greenmince' }),
    ).toMatchObject({ MONGODB_URI: 'mongodb://localhost:27017/greenmince' });
    expect(
      validateEnvironment({ MONGODB_URI: 'mongodb+srv://user:password@example.mongodb.net/db' }),
    ).toMatchObject({ MONGODB_URI: 'mongodb+srv://user:password@example.mongodb.net/db' });
  });

  it('accepts valid standard MongoDB URIs with multiple hosts', () => {
    const uri = 'mongodb://user:password@mongo-a.example:27017,mongo-b.example:27017/greenmince';

    expect(validateEnvironment({ MONGODB_URI: uri }).MONGODB_URI).toBe(uri);
  });

  it('requires MongoDB URI only for startup configuration', () => {
    expect(() => validateStartupEnvironment({})).toThrow(
      expect.objectContaining({ invalidVariables: ['MONGODB_URI'] }),
    );
    expect(
      validateStartupEnvironment({ MONGODB_URI: 'mongodb://localhost:27017/greenmince' })
        .MONGODB_URI,
    ).toBe('mongodb://localhost:27017/greenmince');
  });

  it('rejects invalid MongoDB URIs without exposing their value', () => {
    const sensitiveUri = 'not-a-uri-with-private-credentials';

    try {
      validateEnvironment({ MONGODB_URI: sensitiveUri });
      throw new Error('Expected validation to fail.');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvironmentValidationError);
      expect(error.invalidVariables).toContain('MONGODB_URI');
      expect(error.message).not.toContain(sensitiveUri);
    }
  });

  it.each([
    'mongodb://host-a,,host-b/db',
    'mongodb://host-a:invalid/db',
    'mongodb+srv://host:27017/db',
  ])('rejects malformed MongoDB host configuration %s', (MONGODB_URI) => {
    expect(() => validateEnvironment({ MONGODB_URI })).toThrow(
      expect.objectContaining({ invalidVariables: ['MONGODB_URI'] }),
    );
  });

  it.each(supportedLogLevels)('accepts log level %s', (LOG_LEVEL) => {
    expect(validateEnvironment({ LOG_LEVEL }).LOG_LEVEL).toBe(LOG_LEVEL);
  });

  it.each([
    ['RATE_LIMIT_WINDOW_MS', '2.5'],
    ['RATE_LIMIT_MAX_REQUESTS', '0'],
    ['SHUTDOWN_TIMEOUT_MS', '-5'],
  ])('rejects invalid numeric configuration %s', (name, value) => {
    expect(() => validateEnvironment({ [name]: value })).toThrow(
      expect.objectContaining({ invalidVariables: [name] }),
    );
  });

  it('ignores unrelated variables without returning them', () => {
    const config = validateEnvironment({ NODE_ENV: 'test', OTHER_SETTING: 'value' });

    expect(config).toMatchObject({ ...defaults, NODE_ENV: 'test' });
    expect(config).not.toHaveProperty('OTHER_SETTING');
  });

  it('does not expose authentication secrets and fails closed when authentication is enabled', () => {
    const secret = Buffer.alloc(32, 1).toString('base64url');
    expect(() => validateEnvironment({ AUTH_ENABLED: 'true', AUTH_JWT_SECRET: secret })).toThrow(
      expect.objectContaining({ invalidVariables: expect.arrayContaining(['AUTH_JWT_KEY_ID']) }),
    );
    expect(
      validateEnvironment({ AUTH_ENABLED: 'false', AUTH_JWT_SECRET: secret }),
    ).not.toHaveProperty('AUTH_JWT_SECRET');
  });

  it('loads a supplied environment without changing process.env', () => {
    const environment = { NODE_ENV: 'test', PORT: '4321' };
    const missingEnvPath = fileURLToPath(new URL('../../.env.unit-test-missing', import.meta.url));

    expect(loadEnvironment({ environment, path: missingEnvPath })).toMatchObject({
      ...defaults,
      NODE_ENV: 'test',
      PORT: 4321,
    });
    expect(environment).toEqual({ NODE_ENV: 'test', PORT: '4321' });
  });

  it('does not expose supplied values in validation errors', () => {
    const sensitiveValue = 'synthetic-secret-value';

    try {
      validateEnvironment({ PORT: sensitiveValue, API_SECRET: sensitiveValue });
      throw new Error('Expected validation to fail.');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvironmentValidationError);
      expect(error.message).toContain('PORT');
      expect(error.message).not.toContain(sensitiveValue);
      expect(error.invalidVariables).not.toContain('API_SECRET');
    }
  });
});
