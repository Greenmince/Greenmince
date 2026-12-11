import { validateEnvironment } from '../../../src/config/env.js';

const syntheticKeys = Array.from({ length: 6 }, (_, index) =>
  Buffer.alloc(32, index + 41).toString('base64url'),
);

export function createEnabledAuthConfiguration({ nowEnv = 'test' } = {}) {
  return validateEnvironment({
    NODE_ENV: nowEnv,
    AUTH_ENABLED: 'true',
    AUTH_JWT_SECRET: syntheticKeys[0],
    AUTH_JWT_KEY_ID: 'test-current',
    AUTH_JWT_ISSUER: 'greenmince-test',
    AUTH_CUSTOMER_AUDIENCE: 'greenmince-customer-test',
    AUTH_ADMIN_AUDIENCE: 'greenmince-admin-test',
    AUTH_OTP_HMAC_KEY: syntheticKeys[1],
    AUTH_REFRESH_TOKEN_HMAC_KEY: syntheticKeys[2],
    AUTH_CSRF_SECRET: syntheticKeys[3],
    AUTH_RATE_LIMIT_HMAC_KEY: syntheticKeys[4],
    AUTH_COOKIE_SECURE: 'false',
    AUTH_BCRYPT_COST: '4',
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'greenmince-test',
    SMTP_PASSWORD: 'synthetic-smtp-password',
    AUTH_EMAIL_FROM: 'no-reply@example.test',
    ADMIN_ALLOWED_EMAILS: 'admin@example.test,owner@example.test',
    CORS_ORIGINS: 'http://localhost:3000',
  });
}
