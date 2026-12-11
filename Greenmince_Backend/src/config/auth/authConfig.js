import { z } from 'zod';
import { AUTH_POLICY } from '../../constants/auth/auth.constants.js';

const keyIdPattern = /^[A-Za-z0-9_-]{1,32}$/;
const base64UrlPattern = /^[A-Za-z0-9_-]+$/;

function parseBoolean(value) {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false' || value === undefined) return false;
  return value;
}

function parseInteger(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return value;
}

function decodeKey(value) {
  if (typeof value !== 'string' || !base64UrlPattern.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.toString('base64url') === value ? decoded : null;
}

const secretSchema = z.string().min(1);
const positiveInteger = z.preprocess(parseInteger, z.number().int().positive());
const booleanSchema = z.preprocess(parseBoolean, z.boolean());

const enabledAuthSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    AUTH_ENABLED: booleanSchema.default(true),
    AUTH_JWT_SECRET: secretSchema,
    AUTH_JWT_ALGORITHM: z.literal('HS256').default('HS256'),
    AUTH_JWT_KEY_ID: z.string().regex(keyIdPattern),
    AUTH_JWT_PREVIOUS_SECRET: secretSchema.optional(),
    AUTH_JWT_PREVIOUS_KEY_ID: z.string().regex(keyIdPattern).optional(),
    AUTH_JWT_ISSUER: z.string().trim().min(1).max(200),
    AUTH_CUSTOMER_AUDIENCE: z.string().trim().min(1).max(200),
    AUTH_ADMIN_AUDIENCE: z.string().trim().min(1).max(200),
    AUTH_CUSTOMER_SESSION_MAX_AGE_SECONDS: positiveInteger.default(
      AUTH_POLICY.CUSTOMER_SESSION_MAX_AGE_SECONDS,
    ),
    AUTH_ADMIN_SESSION_MAX_AGE_SECONDS: positiveInteger.default(
      AUTH_POLICY.ADMIN_SESSION_MAX_AGE_SECONDS,
    ),
    AUTH_ACCESS_TOKEN_TTL_SECONDS: positiveInteger.default(AUTH_POLICY.ACCESS_TOKEN_TTL_SECONDS),
    AUTH_OTP_TTL_SECONDS: positiveInteger.default(AUTH_POLICY.OTP_TTL_SECONDS),
    AUTH_OTP_HMAC_KEY: secretSchema,
    AUTH_REFRESH_TOKEN_HMAC_KEY: secretSchema,
    AUTH_CSRF_SECRET: secretSchema,
    AUTH_RATE_LIMIT_HMAC_KEY: secretSchema,
    AUTH_COOKIE_SECURE: booleanSchema.default(false),
    AUTH_PREAUTH_TTL_SECONDS: positiveInteger.default(AUTH_POLICY.PRE_AUTH_CONTEXT_TTL_SECONDS),
    AUTH_BCRYPT_COST: z.preprocess(
      parseInteger,
      z.number().int().min(4).max(15).default(AUTH_POLICY.BCRYPT_COST),
    ),
    SMTP_HOST: z.string().trim().min(1).max(253),
    SMTP_PORT: z.preprocess(parseInteger, z.number().int().min(1).max(65535)),
    SMTP_SECURE: booleanSchema,
    SMTP_USER: z.string().min(1).max(320),
    SMTP_PASSWORD: z.string().min(1).max(1024),
    AUTH_EMAIL_FROM: z.string().email().max(320),
    AUTH_GOOGLE_ENABLED: booleanSchema.default(false),
    AUTH_GOOGLE_CLIENT_IDS: z.string().optional(),
    AUTH_GOOGLE_TRUSTED_WORKSPACE_DOMAINS: z.string().optional(),
    ADMIN_ALLOWED_EMAILS: z.string().optional(),
  })
  .superRefine((configuration, context) => {
    const variableIssue = (name, message) =>
      context.addIssue({ code: 'custom', path: [name], message });

    if (configuration.AUTH_CUSTOMER_AUDIENCE === configuration.AUTH_ADMIN_AUDIENCE) {
      variableIssue('AUTH_ADMIN_AUDIENCE', 'Authentication audiences must be distinct.');
    }

    if (
      (configuration.AUTH_JWT_PREVIOUS_SECRET === undefined) !==
      (configuration.AUTH_JWT_PREVIOUS_KEY_ID === undefined)
    ) {
      variableIssue(
        'AUTH_JWT_PREVIOUS_SECRET',
        'Previous key ID and secret must be configured together.',
      );
    }
    if (configuration.AUTH_JWT_KEY_ID === configuration.AUTH_JWT_PREVIOUS_KEY_ID) {
      variableIssue('AUTH_JWT_PREVIOUS_KEY_ID', 'JWT key IDs must be distinct.');
    }

    const keys = [
      ['AUTH_JWT_SECRET', configuration.AUTH_JWT_SECRET],
      ['AUTH_JWT_PREVIOUS_SECRET', configuration.AUTH_JWT_PREVIOUS_SECRET],
      ['AUTH_OTP_HMAC_KEY', configuration.AUTH_OTP_HMAC_KEY],
      ['AUTH_REFRESH_TOKEN_HMAC_KEY', configuration.AUTH_REFRESH_TOKEN_HMAC_KEY],
      ['AUTH_CSRF_SECRET', configuration.AUTH_CSRF_SECRET],
      ['AUTH_RATE_LIMIT_HMAC_KEY', configuration.AUTH_RATE_LIMIT_HMAC_KEY],
    ].filter(([, value]) => value !== undefined);
    const decodedKeys = [];

    for (const [name, encoded] of keys) {
      const bytes = decodeKey(encoded);
      if (!bytes || bytes.length < AUTH_POLICY.TOKEN_HMAC_SECRET_MIN_BYTES) {
        variableIssue(
          name,
          'Key must be canonical base64url encoding of at least 32 random bytes.',
        );
      } else {
        decodedKeys.push([name, bytes]);
      }
    }

    for (let left = 0; left < decodedKeys.length; left += 1) {
      for (let right = left + 1; right < decodedKeys.length; right += 1) {
        if (decodedKeys[left][1].equals(decodedKeys[right][1])) {
          variableIssue(decodedKeys[right][0], 'Cryptographic keys must not be reused.');
        }
      }
    }

    if (
      configuration.AUTH_CUSTOMER_SESSION_MAX_AGE_SECONDS !==
      AUTH_POLICY.CUSTOMER_SESSION_MAX_AGE_SECONDS
    ) {
      variableIssue(
        'AUTH_CUSTOMER_SESSION_MAX_AGE_SECONDS',
        'Customer absolute lifetime must be 30 days.',
      );
    }
    if (
      configuration.AUTH_ADMIN_SESSION_MAX_AGE_SECONDS !== AUTH_POLICY.ADMIN_SESSION_MAX_AGE_SECONDS
    ) {
      variableIssue(
        'AUTH_ADMIN_SESSION_MAX_AGE_SECONDS',
        'Administrator absolute lifetime must be 24 hours.',
      );
    }
    if (configuration.AUTH_OTP_TTL_SECONDS !== AUTH_POLICY.OTP_TTL_SECONDS) {
      variableIssue('AUTH_OTP_TTL_SECONDS', 'Email OTP lifetime must be exactly 300 seconds.');
    }
    if (configuration.AUTH_ACCESS_TOKEN_TTL_SECONDS > AUTH_POLICY.ACCESS_TOKEN_TTL_SECONDS) {
      variableIssue(
        'AUTH_ACCESS_TOKEN_TTL_SECONDS',
        'Access token lifetime cannot exceed 900 seconds.',
      );
    }
    if (
      configuration.AUTH_ACCESS_TOKEN_TTL_SECONDS >
      configuration.AUTH_CUSTOMER_SESSION_MAX_AGE_SECONDS
    ) {
      variableIssue(
        'AUTH_ACCESS_TOKEN_TTL_SECONDS',
        'Access token cannot exceed the session lifetime.',
      );
    }
    if (
      configuration.AUTH_ACCESS_TOKEN_TTL_SECONDS > configuration.AUTH_ADMIN_SESSION_MAX_AGE_SECONDS
    ) {
      variableIssue(
        'AUTH_ACCESS_TOKEN_TTL_SECONDS',
        'Access token cannot exceed the administrator session lifetime.',
      );
    }
    if (configuration.AUTH_PREAUTH_TTL_SECONDS !== AUTH_POLICY.PRE_AUTH_CONTEXT_TTL_SECONDS) {
      variableIssue(
        'AUTH_PREAUTH_TTL_SECONDS',
        'Pre-authentication lifetime must be 1800 seconds.',
      );
    }
    if (configuration.NODE_ENV === 'production' && !configuration.AUTH_COOKIE_SECURE) {
      variableIssue('AUTH_COOKIE_SECURE', 'Authentication cookies must be Secure in production.');
    }
    if (configuration.NODE_ENV !== 'test' && configuration.AUTH_BCRYPT_COST < 10) {
      variableIssue('AUTH_BCRYPT_COST', 'Deployed bcrypt cost must be at least 10.');
    }
    const clientIds = (configuration.AUTH_GOOGLE_CLIENT_IDS ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (configuration.AUTH_GOOGLE_ENABLED && clientIds.length === 0) {
      variableIssue('AUTH_GOOGLE_CLIENT_IDS', 'Google authentication requires client IDs.');
    }
    if (new Set(clientIds).size !== clientIds.length) {
      variableIssue('AUTH_GOOGLE_CLIENT_IDS', 'Google client IDs must be distinct.');
    }
    const workspaceDomains = (configuration.AUTH_GOOGLE_TRUSTED_WORKSPACE_DOMAINS ?? '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    if (
      workspaceDomains.some(
        (domain) => !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain),
      )
    ) {
      variableIssue('AUTH_GOOGLE_TRUSTED_WORKSPACE_DOMAINS', 'Invalid trusted Workspace domain.');
    }
    const adminEmailsRaw = configuration.ADMIN_ALLOWED_EMAILS ?? '';
    const adminEmails = adminEmailsRaw
      ? adminEmailsRaw.split(',').map((value) => value.trim())
      : [];
    if (
      adminEmails.some(
        (email) =>
          !email ||
          email.length > 254 ||
          !z.string().email().max(254).safeParse(email).success ||
          /[*]/.test(email),
      )
    ) {
      variableIssue(
        'ADMIN_ALLOWED_EMAILS',
        'Administrator allowlist must contain exact email addresses.',
      );
    }
    const normalizedAdminEmails = adminEmails.filter(Boolean).map((email) => email.toLowerCase());
    if (new Set(normalizedAdminEmails).size !== normalizedAdminEmails.length) {
      variableIssue('ADMIN_ALLOWED_EMAILS', 'Administrator allowlist entries must be unique.');
    }
  });

export class AuthConfigurationError extends Error {
  constructor(invalidVariables) {
    super(`Invalid authentication configuration for: ${[...new Set(invalidVariables)].join(', ')}`);
    this.name = 'AuthConfigurationError';
    this.invalidVariables = [...new Set(invalidVariables)];
  }
}

export function validateAuthConfiguration(environment) {
  const enabledResult = z
    .object({ AUTH_ENABLED: booleanSchema.default(false) })
    .safeParse(environment ?? {});

  if (!enabledResult.success) {
    throw new AuthConfigurationError(['AUTH_ENABLED']);
  }
  if (!enabledResult.data.AUTH_ENABLED) return Object.freeze({ enabled: false });

  const result = enabledAuthSchema.safeParse(environment ?? {});
  if (!result.success) {
    const invalidVariables = result.error.issues
      .map((issue) => issue.path[0])
      .filter((variable) => typeof variable === 'string');
    throw new AuthConfigurationError(invalidVariables);
  }

  const values = result.data;
  return Object.freeze({
    enabled: true,
    algorithm: values.AUTH_JWT_ALGORITHM,
    jwtIssuer: values.AUTH_JWT_ISSUER,
    jwtKeyId: values.AUTH_JWT_KEY_ID,
    jwtSecret: decodeKey(values.AUTH_JWT_SECRET),
    previousJwtKeyId: values.AUTH_JWT_PREVIOUS_KEY_ID,
    previousJwtSecret: values.AUTH_JWT_PREVIOUS_SECRET
      ? decodeKey(values.AUTH_JWT_PREVIOUS_SECRET)
      : undefined,
    customerAudience: values.AUTH_CUSTOMER_AUDIENCE,
    adminAudience: values.AUTH_ADMIN_AUDIENCE,
    customerSessionMaxAgeSeconds: values.AUTH_CUSTOMER_SESSION_MAX_AGE_SECONDS,
    adminSessionMaxAgeSeconds: values.AUTH_ADMIN_SESSION_MAX_AGE_SECONDS,
    accessTokenTtlSeconds: values.AUTH_ACCESS_TOKEN_TTL_SECONDS,
    otpTtlSeconds: values.AUTH_OTP_TTL_SECONDS,
    otpHmacKey: decodeKey(values.AUTH_OTP_HMAC_KEY),
    refreshTokenHmacKey: decodeKey(values.AUTH_REFRESH_TOKEN_HMAC_KEY),
    csrfSecret: decodeKey(values.AUTH_CSRF_SECRET),
    rateLimitHmacKey: decodeKey(values.AUTH_RATE_LIMIT_HMAC_KEY),
    cookieSecure: values.AUTH_COOKIE_SECURE,
    preAuthTtlSeconds: values.AUTH_PREAUTH_TTL_SECONDS,
    bcryptCost: values.AUTH_BCRYPT_COST,
    smtp: Object.freeze({
      host: values.SMTP_HOST,
      port: values.SMTP_PORT,
      secure: values.SMTP_SECURE,
      user: values.SMTP_USER,
      password: values.SMTP_PASSWORD,
      from: values.AUTH_EMAIL_FROM,
    }),
    google: Object.freeze({
      enabled: values.AUTH_GOOGLE_ENABLED,
      clientIds: (values.AUTH_GOOGLE_CLIENT_IDS ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      trustedWorkspaceDomains: (values.AUTH_GOOGLE_TRUSTED_WORKSPACE_DOMAINS ?? '')
        .split(',')
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
    }),
    adminAllowedEmails: (values.ADMIN_ALLOWED_EMAILS ?? '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  });
}
