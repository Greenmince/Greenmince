import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { AUTH_POLICY, EMAIL_OTP_PURPOSES } from '../../constants/auth/auth.constants.js';

const BASE64URL_TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

function assertSecret(secret) {
  if (!Buffer.isBuffer(secret) || secret.length < AUTH_POLICY.TOKEN_HMAC_SECRET_MIN_BYTES) {
    throw new TypeError('A cryptographic key of at least 32 bytes is required.');
  }
}

export function encodeCanonicalFields(fields) {
  if (!Array.isArray(fields) || fields.some((field) => typeof field !== 'string')) {
    throw new TypeError('Canonical fields must be an array of strings.');
  }

  return fields.map((field) => `${Buffer.byteLength(field, 'utf8')}:${field}`).join('|');
}

export function generateOpaqueToken(byteLength = AUTH_POLICY.REFRESH_TOKEN_BYTES) {
  if (!Number.isInteger(byteLength) || byteLength < AUTH_POLICY.REFRESH_TOKEN_BYTES) {
    throw new RangeError('Opaque tokens require at least 32 random bytes.');
  }

  return randomBytes(byteLength).toString('base64url');
}

export function isValidOpaqueToken(token) {
  if (typeof token !== 'string' || token.length < 43 || token.length > 2048) return false;
  if (!BASE64URL_TOKEN_PATTERN.test(token)) return false;

  try {
    const decoded = Buffer.from(token, 'base64url');
    return (
      decoded.length >= AUTH_POLICY.REFRESH_TOKEN_BYTES && decoded.toString('base64url') === token
    );
  } catch {
    return false;
  }
}

export function createProtectedDigest({ secret, purpose, fields }) {
  assertSecret(secret);
  if (typeof purpose !== 'string' || purpose.length === 0) {
    throw new TypeError('A digest purpose is required.');
  }

  const canonical = encodeCanonicalFields([purpose, ...fields]);
  return createHmac('sha256', secret).update(canonical, 'utf8').digest('base64url');
}

export function digestOpaqueToken(token, secret, purpose = 'refresh-token') {
  if (!isValidOpaqueToken(token)) throw new TypeError('Invalid opaque token format.');
  return createProtectedDigest({ secret, purpose, fields: [token] });
}

export function generateEmailOtp() {
  return randomInt(0, 10 ** AUTH_POLICY.OTP_LENGTH)
    .toString()
    .padStart(AUTH_POLICY.OTP_LENGTH, '0');
}

export function isEmailOtpFormatValid(otp) {
  return typeof otp === 'string' && new RegExp(`^\\d{${AUTH_POLICY.OTP_LENGTH}}$`).test(otp);
}

export function digestEmailOtp({ otp, purpose, challengeId, secret }) {
  if (
    !isEmailOtpFormatValid(otp) ||
    !EMAIL_OTP_PURPOSES.includes(purpose) ||
    typeof challengeId !== 'string' ||
    challengeId.length === 0
  ) {
    throw new TypeError('Invalid OTP input.');
  }

  return createProtectedDigest({
    secret,
    purpose: `email-otp:${purpose}`,
    fields: [challengeId, otp],
  });
}

export function compareProtectedDigests(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return false;
  const digestPattern = /^[A-Za-z0-9_-]{43}$/;
  if (!digestPattern.test(expected) || !digestPattern.test(actual)) return false;

  const expectedBuffer = Buffer.from(expected, 'base64url');
  const actualBuffer = Buffer.from(actual, 'base64url');

  if (expectedBuffer.length === 0 || expectedBuffer.length !== actualBuffer.length) return false;
  if (
    expectedBuffer.toString('base64url') !== expected ||
    actualBuffer.toString('base64url') !== actual
  )
    return false;
  return timingSafeEqual(expectedBuffer, actualBuffer);
}

export function deriveRateLimitCounterId({ secret, scope, action, subjectDigest, windowStart }) {
  const start =
    windowStart instanceof Date ? windowStart.toISOString() : new Date(windowStart).toISOString();
  return createProtectedDigest({
    secret,
    purpose: 'auth-rate-limit-counter-v1',
    fields: [scope, action, subjectDigest, start],
  });
}

export function createCredentialBindingDigest({
  secret,
  registrationId,
  revision,
  emailNormalized,
  name,
  mobile,
  passwordHash,
  preAuthContextDigest,
}) {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new TypeError('Registration revision must be a nonnegative integer.');
  }

  return createProtectedDigest({
    secret,
    purpose: 'registration-credential-binding-v1',
    fields: [
      registrationId,
      String(revision),
      emailNormalized,
      name,
      mobile,
      passwordHash,
      preAuthContextDigest,
    ],
  });
}

export function deriveCsrfToken({ secret, context, contextId, sessionId, csrfVersion }) {
  if (context !== 'customer' && context !== 'admin') throw new TypeError('Invalid CSRF context.');
  if (typeof contextId === 'string' && contextId.length > 0) {
    return createProtectedDigest({
      secret,
      purpose: 'csrf-preauth-v1',
      fields: [context, contextId],
    });
  }
  if (
    typeof sessionId !== 'string' ||
    sessionId.length === 0 ||
    !Number.isSafeInteger(csrfVersion)
  ) {
    throw new TypeError('A valid session CSRF binding is required.');
  }
  return createProtectedDigest({
    secret,
    purpose: 'csrf-session-v1',
    fields: [context, sessionId, String(csrfVersion)],
  });
}
