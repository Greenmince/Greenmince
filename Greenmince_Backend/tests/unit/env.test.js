import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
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
  MEDIA_STORAGE_ROOT: fileURLToPath(
    new URL('../../../../Greenmince_Media/', import.meta.url),
  ).replace(/[\\/]$/u, ''),
  MEDIA_MAX_UPLOAD_BYTES: 5 * 1024 * 1024,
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

  it('rejects a relative media root so storage does not depend on process cwd', () => {
    expect(() => validateEnvironment({ MEDIA_STORAGE_ROOT: 'uploads/catalog' })).toThrow(
      expect.objectContaining({ invalidVariables: ['MEDIA_STORAGE_ROOT'] }),
    );
  });

  it('converts a valid PORT string to an integer', () => {
    const config = validateEnvironment({ PORT: '4321' });

    expect(config.PORT).toBe(4321);
    expect(Number.isInteger(config.PORT)).toBe(true);
  });

  it('resolves configurable media storage and bounds upload size', () => {
    const mediaStorageRoot = resolve(tmpdir(), 'Greenmince-Media');
    expect(validateEnvironment({ MEDIA_STORAGE_ROOT: mediaStorageRoot }).MEDIA_STORAGE_ROOT).toBe(
      mediaStorageRoot,
    );
    expect(validateEnvironment({ MEDIA_MAX_UPLOAD_BYTES: '1048576' }).MEDIA_MAX_UPLOAD_BYTES).toBe(
      1048576,
    );
    expect(() => validateEnvironment({ MEDIA_MAX_UPLOAD_BYTES: '21' })).toThrow(
      expect.objectContaining({
        invalidVariables: expect.arrayContaining(['MEDIA_MAX_UPLOAD_BYTES']),
      }),
    );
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

    expect(loadEnvironment({ environment, path: missingEnvPath })).toBe(environment);
    expect(environment).toEqual({ NODE_ENV: 'test', PORT: '4321' });
  });

  it('does not load dotenv when the explicit isolation flag is set', () => {
    const environment = {
      GREENMINCE_DISABLE_DOTENV: 'true',
      SENTINEL: 'synthetic-only',
    };
    expect(
      loadEnvironment({
        environment,
        path: fileURLToPath(new URL('../../.env.must-not-be-read', import.meta.url)),
      }),
    ).toBe(environment);
    expect(environment).toEqual({
      GREENMINCE_DISABLE_DOTENV: 'true',
      SENTINEL: 'synthetic-only',
    });
  });

  it('preserves complete synthetic auth input until one final startup validation', () => {
    const keys = [
      Buffer.alloc(64, 1).toString('base64url'),
      Buffer.alloc(32, 2).toString('base64url'),
      Buffer.alloc(32, 3).toString('base64url'),
      Buffer.alloc(32, 4).toString('base64url'),
      Buffer.alloc(32, 5).toString('base64url'),
    ];
    const environment = {
      NODE_ENV: 'development',
      PORT: '5000',
      MONGODB_URI: 'mongodb://synthetic.invalid:27017/greenmince-test',
      CORS_ORIGINS: 'http://localhost:5173',
      AUTH_ENABLED: 'true',
      AUTH_JWT_ALGORITHM: 'HS256',
      AUTH_JWT_KEY_ID: 'current',
      AUTH_JWT_SECRET: keys[0],
      AUTH_JWT_ISSUER: 'greenmince-api',
      AUTH_CUSTOMER_AUDIENCE: 'greenmince-customer',
      AUTH_ADMIN_AUDIENCE: 'greenmince-admin',
      AUTH_CUSTOMER_SESSION_MAX_AGE_SECONDS: '2592000',
      AUTH_ADMIN_SESSION_MAX_AGE_SECONDS: '86400',
      AUTH_ACCESS_TOKEN_TTL_SECONDS: '900',
      AUTH_PREAUTH_TTL_SECONDS: '1800',
      AUTH_OTP_TTL_SECONDS: '300',
      AUTH_OTP_HMAC_KEY: keys[1],
      AUTH_REFRESH_TOKEN_HMAC_KEY: keys[2],
      AUTH_CSRF_SECRET: keys[3],
      AUTH_RATE_LIMIT_HMAC_KEY: keys[4],
      AUTH_BCRYPT_COST: '12',
      AUTH_COOKIE_SECURE: 'false',
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'synthetic@gmail.test',
      SMTP_PASSWORD: 'synthetic-app-password',
      AUTH_EMAIL_FROM: 'synthetic@gmail.test',
      AUTH_GOOGLE_ENABLED: 'true',
      AUTH_GOOGLE_CLIENT_IDS: 'synthetic-client.apps.googleusercontent.test',
      AUTH_GOOGLE_TRUSTED_WORKSPACE_DOMAINS: '',
      ADMIN_ALLOWED_EMAILS: '',
    };
    const missingEnvPath = fileURLToPath(new URL('../../.env.unit-test-missing', import.meta.url));
    const prematurelyParsed = validateEnvironment(environment);
    expect(() => validateStartupEnvironment(prematurelyParsed)).toThrow(
      expect.objectContaining({
        invalidVariables: expect.arrayContaining([
          'AUTH_JWT_SECRET',
          'AUTH_JWT_KEY_ID',
          'AUTH_JWT_ISSUER',
          'AUTH_CUSTOMER_AUDIENCE',
          'AUTH_ADMIN_AUDIENCE',
          'AUTH_OTP_HMAC_KEY',
          'AUTH_REFRESH_TOKEN_HMAC_KEY',
          'AUTH_CSRF_SECRET',
          'AUTH_RATE_LIMIT_HMAC_KEY',
          'SMTP_HOST',
          'SMTP_PORT',
          'SMTP_USER',
          'SMTP_PASSWORD',
          'AUTH_EMAIL_FROM',
        ]),
      }),
    );
    const loadedInput = loadEnvironment({ environment, path: missingEnvPath });
    const configuration = validateStartupEnvironment(loadedInput);

    expect(configuration).toMatchObject({
      AUTH_ENABLED: true,
      PORT: 5000,
      CORS_ORIGINS: ['http://localhost:5173'],
      auth: {
        enabled: true,
        algorithm: 'HS256',
        jwtIssuer: 'greenmince-api',
        customerAudience: 'greenmince-customer',
        adminAudience: 'greenmince-admin',
        smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
        google: {
          enabled: true,
          clientIds: ['synthetic-client.apps.googleusercontent.test'],
          trustedWorkspaceDomains: [],
        },
        adminAllowedEmails: [],
      },
    });
    expect(configuration.auth.jwtSecret).toHaveLength(64);
    expect(configuration).not.toHaveProperty('AUTH_JWT_SECRET');
    expect(configuration).not.toHaveProperty('SMTP_PASSWORD');

    const googleDisabledEnvironment = {
      ...environment,
      AUTH_GOOGLE_ENABLED: 'false',
      AUTH_GOOGLE_CLIENT_IDS: '',
    };
    expect(validateStartupEnvironment(googleDisabledEnvironment).auth.google).toEqual({
      enabled: false,
      clientIds: [],
      trustedWorkspaceDomains: [],
    });
  });

  it('fails closed through startup validation for missing, malformed, duplicate and insecure auth settings', () => {
    const keys = Array.from({ length: 5 }, (_, index) =>
      Buffer.alloc(32, index + 11).toString('base64url'),
    );
    const base = {
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://synthetic.invalid:27017/greenmince-test',
      AUTH_ENABLED: 'true',
      AUTH_JWT_SECRET: keys[0],
      AUTH_JWT_KEY_ID: 'current',
      AUTH_JWT_ISSUER: 'greenmince-api',
      AUTH_CUSTOMER_AUDIENCE: 'greenmince-customer',
      AUTH_ADMIN_AUDIENCE: 'greenmince-admin',
      AUTH_OTP_HMAC_KEY: keys[1],
      AUTH_REFRESH_TOKEN_HMAC_KEY: keys[2],
      AUTH_CSRF_SECRET: keys[3],
      AUTH_RATE_LIMIT_HMAC_KEY: keys[4],
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'synthetic@gmail.test',
      SMTP_PASSWORD: 'synthetic-password',
      AUTH_EMAIL_FROM: 'synthetic@gmail.test',
    };
    const missing = { ...base };
    delete missing.SMTP_PASSWORD;
    expect(() => validateStartupEnvironment(missing)).toThrow(
      expect.objectContaining({ invalidVariables: expect.arrayContaining(['SMTP_PASSWORD']) }),
    );
    const invalidKey = { ...base, AUTH_CSRF_SECRET: 'malformed-synthetic-key' };
    try {
      validateStartupEnvironment(invalidKey);
      throw new Error('Expected invalid synthetic key to fail startup validation.');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvironmentValidationError);
      expect(error.invalidVariables).toContain('AUTH_CSRF_SECRET');
      expect(error.message).not.toContain(invalidKey.AUTH_CSRF_SECRET);
    }
    const duplicateKey = { ...base, AUTH_CSRF_SECRET: base.AUTH_OTP_HMAC_KEY };
    expect(() => validateStartupEnvironment(duplicateKey)).toThrow(
      expect.objectContaining({ invalidVariables: expect.arrayContaining(['AUTH_CSRF_SECRET']) }),
    );
    const insecureProduction = {
      ...base,
      NODE_ENV: 'production',
      AUTH_COOKIE_SECURE: 'false',
    };
    expect(() => validateStartupEnvironment(insecureProduction)).toThrow(
      expect.objectContaining({ invalidVariables: expect.arrayContaining(['AUTH_COOKIE_SECURE']) }),
    );
    expect(validateStartupEnvironment({ MONGODB_URI: base.MONGODB_URI }).auth).toEqual({
      enabled: false,
    });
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
