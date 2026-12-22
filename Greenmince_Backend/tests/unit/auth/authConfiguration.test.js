import { describe, expect, it } from 'vitest';
import {
  validateAuthConfiguration,
  AuthConfigurationError,
} from '../../../src/config/auth/authConfig.js';

const makeEnvironment = () => {
  const keys = Array.from({ length: 6 }, (_, index) =>
    Buffer.alloc(32, index + 1).toString('base64url'),
  );
  return {
    NODE_ENV: 'test',
    AUTH_ENABLED: 'true',
    AUTH_JWT_SECRET: keys[0],
    AUTH_JWT_KEY_ID: 'current',
    AUTH_JWT_ISSUER: 'greenmince-test',
    AUTH_CUSTOMER_AUDIENCE: 'customer-test',
    AUTH_ADMIN_AUDIENCE: 'admin-test',
    AUTH_OTP_HMAC_KEY: keys[1],
    AUTH_REFRESH_TOKEN_HMAC_KEY: keys[2],
    AUTH_CSRF_SECRET: keys[3],
    AUTH_RATE_LIMIT_HMAC_KEY: keys[4],
    AUTH_COOKIE_SECURE: 'false',
    AUTH_BCRYPT_COST: '4',
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'greenmince-test',
    SMTP_PASSWORD: 'synthetic-smtp-password',
    AUTH_EMAIL_FROM: 'no-reply@example.test',
  };
};

describe('authentication configuration boundary', () => {
  it('keeps unused authentication configuration optional until enabled', () =>
    expect(validateAuthConfiguration({ AUTH_ENABLED: false })).toEqual({ enabled: false }));
  it('accepts synthetic isolated test keys and returns decoded buffers', () => {
    const config = validateAuthConfiguration(makeEnvironment());
    expect(config.algorithm).toBe('HS256');
    expect(config.otpTtlSeconds).toBe(300);
    expect(config.adminSessionMaxAgeSeconds).toBe(86400);
    expect(config.jwtSecret).toBeInstanceOf(Buffer);
  });
  it('accepts the recommended development settings with Gmail implicit TLS and empty optional lists', () => {
    const environment = makeEnvironment();
    Object.assign(environment, {
      NODE_ENV: 'development',
      AUTH_ENABLED: 'true',
      AUTH_JWT_ALGORITHM: 'HS256',
      AUTH_JWT_KEY_ID: 'local-current',
      AUTH_JWT_ISSUER: 'greenmince-api',
      AUTH_CUSTOMER_AUDIENCE: 'greenmince-customer',
      AUTH_ADMIN_AUDIENCE: 'greenmince-admin',
      AUTH_CUSTOMER_SESSION_MAX_AGE_SECONDS: '2592000',
      AUTH_ADMIN_SESSION_MAX_AGE_SECONDS: '86400',
      AUTH_ACCESS_TOKEN_TTL_SECONDS: '900',
      AUTH_PREAUTH_TTL_SECONDS: '1800',
      AUTH_OTP_TTL_SECONDS: '300',
      AUTH_BCRYPT_COST: '12',
      AUTH_COOKIE_SECURE: 'false',
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'synthetic@gmail.test',
      SMTP_PASSWORD: 'synthetic-app-password',
      AUTH_EMAIL_FROM: 'synthetic@gmail.test',
      AUTH_GOOGLE_ENABLED: 'true',
      AUTH_GOOGLE_CLIENT_IDS: 'synthetic-web-client.apps.googleusercontent.test',
      AUTH_GOOGLE_TRUSTED_WORKSPACE_DOMAINS: '',
      ADMIN_ALLOWED_EMAILS: '',
    });

    const config = validateAuthConfiguration(environment);
    expect(config.smtp).toMatchObject({ port: 465, secure: true });
    expect(config.google.clientIds).toEqual(['synthetic-web-client.apps.googleusercontent.test']);
    expect(config.google.trustedWorkspaceDomains).toEqual([]);
    expect(config.adminAllowedEmails).toEqual([]);
  });
  it('rejects incomplete and reused key configuration without exposing values', () => {
    expect(() => validateAuthConfiguration({ AUTH_ENABLED: true })).toThrow(AuthConfigurationError);
    const env = makeEnvironment();
    env.AUTH_CSRF_SECRET = env.AUTH_OTP_HMAC_KEY;
    try {
      validateAuthConfiguration(env);
    } catch (error) {
      expect(error.invalidVariables).toContain('AUTH_CSRF_SECRET');
      expect(error.message).not.toContain(env.AUTH_CSRF_SECRET);
    }
  });
  it('keeps Google disabled by default and validates configured client and Workspace identifiers', () => {
    const disabled = validateAuthConfiguration(makeEnvironment());
    expect(disabled.google).toEqual({ enabled: false, clientIds: [], trustedWorkspaceDomains: [] });
    const enabled = makeEnvironment();
    enabled.AUTH_GOOGLE_ENABLED = 'true';
    enabled.AUTH_GOOGLE_CLIENT_IDS = 'customer-web, customer-mobile';
    enabled.AUTH_GOOGLE_TRUSTED_WORKSPACE_DOMAINS = 'greenmince.example';
    expect(validateAuthConfiguration(enabled).google).toEqual({
      enabled: true,
      clientIds: ['customer-web', 'customer-mobile'],
      trustedWorkspaceDomains: ['greenmince.example'],
    });
    const missing = makeEnvironment();
    missing.AUTH_GOOGLE_ENABLED = 'true';
    expect(() => validateAuthConfiguration(missing)).toThrow(AuthConfigurationError);
    const duplicate = makeEnvironment();
    duplicate.AUTH_GOOGLE_ENABLED = 'true';
    duplicate.AUTH_GOOGLE_CLIENT_IDS = 'customer-web,customer-web';
    expect(() => validateAuthConfiguration(duplicate)).toThrow(AuthConfigurationError);
  });
  it('normalizes exact administrator allowlist entries and rejects wildcards or malformed lists', () => {
    const allowed = makeEnvironment();
    allowed.ADMIN_ALLOWED_EMAILS = ' Admin@Example.Test,owner@example.test ';
    expect(validateAuthConfiguration(allowed).adminAllowedEmails).toEqual([
      'admin@example.test',
      'owner@example.test',
    ]);
    for (const value of ['*@example.test', 'admin@example.test,', 'not-an-email']) {
      const invalid = makeEnvironment();
      invalid.ADMIN_ALLOWED_EMAILS = value;
      expect(() => validateAuthConfiguration(invalid)).toThrow(AuthConfigurationError);
    }
    expect(validateAuthConfiguration(makeEnvironment()).adminAllowedEmails).toEqual([]);
  });
  it.each([
    ['AUTH_OTP_TTL_SECONDS', '600'],
    ['AUTH_ADMIN_SESSION_MAX_AGE_SECONDS', '86401'],
    ['AUTH_COOKIE_SECURE', 'invalid'],
    ['AUTH_BCRYPT_COST', '16'],
  ])('rejects invalid %s', (key, value) => {
    const env = makeEnvironment();
    env[key] = value;
    expect(() => validateAuthConfiguration(env)).toThrow(AuthConfigurationError);
  });
  it('rejects malformed keys, unsupported algorithms, duplicate audiences and insecure production cookies', () => {
    const malformed = makeEnvironment();
    malformed.AUTH_RATE_LIMIT_HMAC_KEY = 'not a canonical key';
    expect(() => validateAuthConfiguration(malformed)).toThrow(AuthConfigurationError);
    const duplicateAudience = makeEnvironment();
    duplicateAudience.AUTH_ADMIN_AUDIENCE = duplicateAudience.AUTH_CUSTOMER_AUDIENCE;
    expect(() => validateAuthConfiguration(duplicateAudience)).toThrow(AuthConfigurationError);
    const unsupported = makeEnvironment();
    unsupported.AUTH_JWT_ALGORITHM = 'RS256';
    expect(() => validateAuthConfiguration(unsupported)).toThrow(AuthConfigurationError);
    const insecureProduction = makeEnvironment();
    insecureProduction.NODE_ENV = 'production';
    expect(() => validateAuthConfiguration(insecureProduction)).toThrow(AuthConfigurationError);
  });
});
