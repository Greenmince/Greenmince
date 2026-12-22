import bcrypt from 'bcrypt';
import { randomBytes } from 'node:crypto';
import { AUTH_POLICY } from '../../constants/auth/auth.constants.js';

const dummyHashes = new Map();

export function getPasswordUtf8ByteLength(password) {
  if (typeof password !== 'string') return null;
  return Buffer.byteLength(password, 'utf8');
}

export function isNewPasswordValid(password) {
  if (typeof password !== 'string') return false;
  return (
    Array.from(password).length >= AUTH_POLICY.PASSWORD_MIN_CODE_POINTS &&
    getPasswordUtf8ByteLength(password) <= AUTH_POLICY.PASSWORD_MAX_UTF8_BYTES &&
    /\p{Lu}/u.test(password) &&
    /\p{Ll}/u.test(password) &&
    /\p{Nd}/u.test(password) &&
    /[\p{P}\p{S}]/u.test(password)
  );
}

export function isAdminNewPasswordValid(password) {
  return (
    typeof password === 'string' &&
    Array.from(password).length >= AUTH_POLICY.ADMIN_PASSWORD_MIN_CODE_POINTS &&
    getPasswordUtf8ByteLength(password) <= AUTH_POLICY.PASSWORD_MAX_UTF8_BYTES
  );
}

export function isPasswordHashInputWithinBcryptLimit(password) {
  return (
    typeof password === 'string' &&
    getPasswordUtf8ByteLength(password) <= AUTH_POLICY.PASSWORD_MAX_UTF8_BYTES
  );
}

export async function hashPassword(password, cost = AUTH_POLICY.BCRYPT_COST, policy = 'customer') {
  const valid =
    policy === 'admin' ? isAdminNewPasswordValid(password) : isNewPasswordValid(password);
  if (!valid) {
    throw new RangeError('Password does not meet the new-password policy.');
  }
  if (!Number.isInteger(cost) || cost < 4 || cost > 15) {
    throw new RangeError('bcrypt cost must be an integer from 4 through 15.');
  }

  return bcrypt.hash(password, cost);
}

export async function verifyPassword(password, passwordHash) {
  if (typeof password !== 'string' || typeof passwordHash !== 'string') return false;
  if (!isPasswordHashInputWithinBcryptLimit(password)) return false;

  try {
    return await bcrypt.compare(password, passwordHash);
  } catch {
    return false;
  }
}

export function getDummyPasswordHash(cost = AUTH_POLICY.BCRYPT_COST) {
  if (!Number.isInteger(cost) || cost < 4 || cost > 15) {
    throw new RangeError('bcrypt cost must be an integer from 4 through 15.');
  }

  if (!dummyHashes.has(cost)) {
    const syntheticPassword = randomBytes(32).toString('base64url');
    dummyHashes.set(cost, bcrypt.hash(syntheticPassword, cost));
  }

  return dummyHashes.get(cost);
}
