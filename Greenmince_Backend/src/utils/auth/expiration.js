import { AUTH_CONTEXT, AUTH_POLICY } from '../../constants/auth/auth.constants.js';

function toEpochMilliseconds(value, label) {
  const date = value instanceof Date ? value : new Date(value);
  const time = date.getTime();
  if (!Number.isFinite(time)) throw new TypeError(`${label} must be a valid date.`);
  return time;
}

export function calculateEmailOtpExpiry(issuedAt, parentExpiresAt) {
  const issuedAtMs = toEpochMilliseconds(issuedAt, 'issuedAt');
  const otpExpiryMs = issuedAtMs + AUTH_POLICY.OTP_TTL_SECONDS * 1000;

  if (parentExpiresAt !== undefined && parentExpiresAt !== null) {
    const parentExpiryMs = toEpochMilliseconds(parentExpiresAt, 'parentExpiresAt');
    if (otpExpiryMs > parentExpiryMs) return null;
  }

  return new Date(otpExpiryMs);
}

export function isExpired(expiresAt, now = new Date()) {
  return toEpochMilliseconds(now, 'now') >= toEpochMilliseconds(expiresAt, 'expiresAt');
}

export function hasRequiredLifetime(expiresAt, requiredSeconds, now = new Date()) {
  if (!Number.isInteger(requiredSeconds) || requiredSeconds < 0) {
    throw new RangeError('requiredSeconds must be a nonnegative integer.');
  }
  return (
    toEpochMilliseconds(expiresAt, 'expiresAt') - toEpochMilliseconds(now, 'now') >=
    requiredSeconds * 1000
  );
}

export function calculateAbsoluteSessionExpiry(createdAt, context) {
  const startedAt = toEpochMilliseconds(createdAt, 'createdAt');
  const lifetimeSeconds =
    context === AUTH_CONTEXT.CUSTOMER
      ? AUTH_POLICY.CUSTOMER_SESSION_MAX_AGE_SECONDS
      : context === AUTH_CONTEXT.ADMIN
        ? AUTH_POLICY.ADMIN_SESSION_MAX_AGE_SECONDS
        : null;

  if (lifetimeSeconds === null) throw new TypeError('Invalid authentication context.');
  return new Date(startedAt + lifetimeSeconds * 1000);
}

export function calculateAccessTokenExpiry(issuedAt, absoluteExpiresAt) {
  const issuedAtMs = toEpochMilliseconds(issuedAt, 'issuedAt');
  const sessionExpiryMs = toEpochMilliseconds(absoluteExpiresAt, 'absoluteExpiresAt');
  return new Date(
    Math.min(issuedAtMs + AUTH_POLICY.ACCESS_TOKEN_TTL_SECONDS * 1000, sessionExpiryMs),
  );
}

export function calculateRefreshTokenExpiry(absoluteExpiresAt) {
  return new Date(toEpochMilliseconds(absoluteExpiresAt, 'absoluteExpiresAt'));
}
