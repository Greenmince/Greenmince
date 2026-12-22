import { describe, expect, it } from 'vitest';
import { AUTH_POLICY } from '../../../src/constants/auth/auth.constants.js';
import {
  createCredentialBindingDigest,
  createProtectedDigest,
  deriveRateLimitCounterId,
  deriveCsrfToken,
  digestEmailOtp,
  digestOpaqueToken,
  generateEmailOtp,
  generateOpaqueToken,
  isEmailOtpFormatValid,
  isValidOpaqueToken,
  compareProtectedDigests,
} from '../../../src/utils/auth/crypto.js';
import {
  calculateAbsoluteSessionExpiry,
  calculateAccessTokenExpiry,
  calculateEmailOtpExpiry,
  calculateRefreshTokenExpiry,
  hasRequiredLifetime,
  isExpired,
} from '../../../src/utils/auth/expiration.js';
import {
  hashPassword,
  getDummyPasswordHash,
  getPasswordUtf8ByteLength,
  isAdminNewPasswordValid,
  isNewPasswordValid,
  isPasswordHashInputWithinBcryptLimit,
  verifyPassword,
} from '../../../src/utils/auth/password.js';
import {
  isValidName,
  normalizeEmail,
  normalizeIndianMobile,
} from '../../../src/utils/auth/identityNormalization.js';

const key = Buffer.alloc(32, 7);

describe('authentication cryptography and expiration', () => {
  it('generates URL-safe 32-byte opaque tokens', () => {
    const token = generateOpaqueToken();
    expect(isValidOpaqueToken(token)).toBe(true);
    expect(generateOpaqueToken()).not.toBe(token);
  });
  it('generates six digit OTPs including leading-zero-capable string output', () => {
    for (let index = 0; index < 100; index += 1) expect(generateEmailOtp()).toMatch(/^\d{6}$/);
  });
  it('uses purpose and context separation in keyed digests', () => {
    expect(createProtectedDigest({ secret: key, purpose: 'a', fields: ['b'] })).not.toBe(
      createProtectedDigest({ secret: key, purpose: 'b', fields: ['b'] }),
    );
    expect(
      digestEmailOtp({
        otp: '000012',
        purpose: 'registration_otp',
        challengeId: 'c1',
        secret: key,
      }),
    ).not.toBe(
      digestEmailOtp({
        otp: '000012',
        purpose: 'password_reset_otp',
        challengeId: 'c1',
        secret: key,
      }),
    );
  });
  it('normalizes email and Indian mobile without provider alias collapsing', () => {
    expect(normalizeEmail('  ASHA+shop@gmail.com  ')).toBe('asha+shop@gmail.com');
    expect(normalizeEmail('a.sha@gmail.com')).not.toBe(normalizeEmail('asha@gmail.com'));
    expect(normalizeIndianMobile('09876543210')).toBe('+919876543210');
    expect(normalizeIndianMobile('0091 98765-43210')).toBe('+919876543210');
    expect(normalizeIndianMobile('+91 (98765) 43210')).toBe('+919876543210');
    expect(isValidName('  José O’Neil  ')).toBe(true);
    expect(isValidName('A')).toBe(false);
    expect(isValidName('A\u0000B')).toBe(false);
    expect(isValidName(null)).toBe(false);
    expect(() => normalizeEmail(4)).toThrow();
    expect(() => normalizeEmail(' '.repeat(256))).toThrow();
    for (const invalidMobile of ['+1 2025550100', '12345', '+91987654321', null]) {
      expect(() => normalizeIndianMobile(invalidMobile)).toThrow();
    }
  });
  it('binds registration credentials to every supplied field', () => {
    const base = {
      secret: key,
      registrationId: 'r',
      revision: 1,
      emailNormalized: 'a@b.co',
      name: 'A B',
      mobile: '+919876543210',
      passwordHash: 'hash',
      preAuthContextDigest: 'ctx',
    };
    const digest = createCredentialBindingDigest(base);
    for (const field of [
      'registrationId',
      'emailNormalized',
      'name',
      'mobile',
      'passwordHash',
      'preAuthContextDigest',
    ]) {
      expect(
        createCredentialBindingDigest({ ...base, [field]: `${base[field]}-changed` }),
      ).not.toBe(digest);
    }
    expect(createCredentialBindingDigest({ ...base, revision: 2 })).not.toBe(digest);
  });
  it('expires email OTP exactly at 300 seconds and caps at parent deadline', () => {
    const issued = new Date('2026-01-01T00:00:00Z');
    const expires = calculateEmailOtpExpiry(issued);
    expect(expires.getTime() - issued.getTime()).toBe(300000);
    expect(isExpired(expires, expires)).toBe(true);
    expect(calculateEmailOtpExpiry(issued, new Date(issued.getTime() + 299999))).toBeNull();
  });
  it('uses immutable absolute session and capped access expiries', () => {
    const start = new Date('2026-01-01T00:00:00Z');
    expect(calculateAbsoluteSessionExpiry(start, 'admin').getTime() - start.getTime()).toBe(
      86400000,
    );
    expect(calculateAbsoluteSessionExpiry(start, 'customer').getTime() - start.getTime()).toBe(
      30 * 86400000,
    );
    expect(calculateAccessTokenExpiry(start, new Date(start.getTime() + 1000)).getTime()).toBe(
      start.getTime() + 1000,
    );
    expect(AUTH_POLICY.OTP_TTL_SECONDS).toBe(300);
    expect(calculateRefreshTokenExpiry(new Date(start.getTime() + 1000)).getTime()).toBe(
      start.getTime() + 1000,
    );
    expect(hasRequiredLifetime(new Date(start.getTime() + 300000), 300, start)).toBe(true);
    expect(hasRequiredLifetime(new Date(start.getTime() + 299999), 300, start)).toBe(false);
    expect(() => hasRequiredLifetime(start, -1, start)).toThrow();
    expect(() => calculateAbsoluteSessionExpiry(start, 'unknown')).toThrow();
    expect(() => isExpired('not-a-date', start)).toThrow();
    expect(() => calculateEmailOtpExpiry(start, 'invalid-parent-date')).toThrow();
  });
  it('validates opaque token, OTP, digest, binding and CSRF input boundaries', () => {
    const token = generateOpaqueToken();
    expect(digestOpaqueToken(token, key)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isValidOpaqueToken('!'.repeat(64))).toBe(false);
    expect(isValidOpaqueToken(123)).toBe(false);
    expect(() => generateOpaqueToken(16)).toThrow();
    expect(() => digestOpaqueToken('short', key)).toThrow();
    expect(isEmailOtpFormatValid('000007')).toBe(true);
    expect(isEmailOtpFormatValid(7)).toBe(false);
    expect(() =>
      digestEmailOtp({ otp: '123456', purpose: 'unknown', challengeId: 'c', secret: key }),
    ).toThrow();
    expect(compareProtectedDigests('a'.repeat(43), 'b'.repeat(43))).toBe(false);
    expect(compareProtectedDigests('a'.repeat(42), 'a'.repeat(43))).toBe(false);
    expect(() =>
      createProtectedDigest({ secret: Buffer.alloc(4), purpose: 'x', fields: ['y'] }),
    ).toThrow();
    expect(() => createProtectedDigest({ secret: key, purpose: 'x', fields: [1] })).toThrow();
    const leftDigest = createProtectedDigest({ secret: key, purpose: 'compare', fields: ['left'] });
    const rightDigest = createProtectedDigest({
      secret: key,
      purpose: 'compare',
      fields: ['right'],
    });
    expect(compareProtectedDigests(leftDigest, rightDigest)).toBe(false);
    const preauth = deriveCsrfToken({ secret: key, context: 'customer', contextId: 'ctx-1' });
    expect(deriveCsrfToken({ secret: key, context: 'customer', contextId: 'ctx-1' })).toBe(preauth);
    expect(deriveCsrfToken({ secret: key, context: 'customer', contextId: 'ctx-2' })).not.toBe(
      preauth,
    );
    const sessionToken = deriveCsrfToken({
      secret: key,
      context: 'customer',
      sessionId: 's1',
      csrfVersion: 0,
    });
    expect(
      deriveCsrfToken({ secret: key, context: 'customer', sessionId: 's1', csrfVersion: 1 }),
    ).not.toBe(sessionToken);
    expect(() =>
      deriveCsrfToken({ secret: key, context: 'admin', contextId: 'ctx-1' }),
    ).not.toThrow();
    expect(() =>
      deriveCsrfToken({ secret: key, context: 'unknown', contextId: 'ctx-1' }),
    ).toThrow();
    expect(() =>
      createCredentialBindingDigest({ secret: key, registrationId: 'r', revision: -1 }),
    ).toThrow();
    expect(() =>
      deriveRateLimitCounterId({
        secret: key,
        scope: 'email',
        action: 'otp_send',
        subjectDigest: 'd'.repeat(43),
        windowStart: 'invalid-date',
      }),
    ).toThrow();
  });
});

describe('password utility', () => {
  it('enforces character and bcrypt byte limits without trimming', async () => {
    expect(isNewPasswordValid('Aa1!bcde')).toBe(true);
    expect(isNewPasswordValid('              ')).toBe(false);
    expect(isNewPasswordValid('a'.repeat(72))).toBe(false);
    expect(isNewPasswordValid('Aa1!bcd')).toBe(false);
    expect(isNewPasswordValid('Aa1 bcde')).toBe(false);
    expect(isNewPasswordValid('Äß١€abc1')).toBe(true);
    expect(isNewPasswordValid(`Aa1!${'é'.repeat(34)}`)).toBe(true);
    expect(isNewPasswordValid(`Aa1!${'é'.repeat(34)}a`)).toBe(false);
    expect(isAdminNewPasswordValid('abcdefghijklmnop')).toBe(true);
    expect(isAdminNewPasswordValid('abcdefghijklmn')).toBe(false);
    expect(isPasswordHashInputWithinBcryptLimit('a'.repeat(72))).toBe(true);
    expect(isPasswordHashInputWithinBcryptLimit('a'.repeat(73))).toBe(false);
    expect(isPasswordHashInputWithinBcryptLimit('\u00e9'.repeat(36))).toBe(true);
    expect(isPasswordHashInputWithinBcryptLimit('\u00e9'.repeat(37))).toBe(false);
    expect(isNewPasswordValid('é'.repeat(36) + 'a')).toBe(false);
    const password = '  Aa1! password  ';
    const hash = await hashPassword(password, 4);
    expect(await verifyPassword(password, hash)).toBe(true);
    expect(await verifyPassword(password.trim(), hash)).toBe(false);
    expect(await verifyPassword('wrong', 'bad-hash')).toBe(false);
    await expect(hashPassword('short', 4)).rejects.toThrow(/new-password policy/);
    await expect(hashPassword('Aa1!bcde', 3)).rejects.toThrow(/bcrypt cost/);
    await expect(hashPassword('Aa1!bcde', 16)).rejects.toThrow(/bcrypt cost/);
    await expect(hashPassword(null, 4)).rejects.toThrow(/new-password policy/);
    const adminHash = await hashPassword('abcdefghijklmnop', 4, 'admin');
    expect(await verifyPassword('abcdefghijklmnop', adminHash)).toBe(true);
    expect(await verifyPassword(null, 'anything')).toBe(false);
    expect(await verifyPassword('x'.repeat(73), 'malformed')).toBe(false);
    expect(await verifyPassword('a sufficiently long password', 'not-a-hash')).toBe(false);
    expect(getPasswordUtf8ByteLength('é'.repeat(36))).toBe(72);
    const dummyOne = getDummyPasswordHash(4);
    const dummyTwo = getDummyPasswordHash(4);
    expect(dummyOne).toBe(dummyTwo);
    await expect(dummyOne).resolves.toMatch(/^\$2[aby]\$04\$/);
    expect(() => getDummyPasswordHash(16)).toThrow();
  });
});
