import { describe, expect, it } from 'vitest';
import {
  compareProtectedDigests,
  createProtectedDigest,
  deriveRateLimitCounterId,
  digestEmailOtp,
} from '../../../src/utils/auth/crypto.js';
import { registrationSchema } from '../../../src/validations/auth/registration.validation.js';

const key = Buffer.alloc(32, 9);

describe('authentication security boundaries', () => {
  it('rejects malformed digests and cross-purpose OTPs', () => {
    const digest = createProtectedDigest({ secret: key, purpose: 'purpose', fields: ['value'] });
    expect(compareProtectedDigests(digest, digest)).toBe(true);
    expect(compareProtectedDigests('not-a-digest', digest)).toBe(false);
    expect(() =>
      digestEmailOtp({
        otp: '123456',
        purpose: 'email_change',
        challengeId: 'challenge',
        secret: key,
      }),
    ).toThrow();
  });
  it('separates rate-limit counter windows and actions deterministically', () => {
    const base = {
      secret: key,
      scope: 'email',
      action: 'otp_send',
      subjectDigest: 'b'.repeat(43),
      windowStart: new Date('2026-01-01T00:00:00Z'),
    };
    expect(deriveRateLimitCounterId(base)).toBe(deriveRateLimitCounterId(base));
    expect(deriveRateLimitCounterId(base)).not.toBe(
      deriveRateLimitCounterId({ ...base, action: 'otp_invalid' }),
    );
    expect(deriveRateLimitCounterId(base)).not.toBe(
      deriveRateLimitCounterId({ ...base, windowStart: new Date('2026-01-01T01:00:00Z') }),
    );
  });
  it('rejects client role, verification and NoSQL operator properties', () => {
    const base = {
      name: 'Asha Nair',
      email: 'asha@example.in',
      mobile: '9876543210',
      password: 'A sufficiently long password',
    };
    for (const extra of [
      { role: 'admin' },
      { emailVerifiedAt: '2026-01-01' },
      { status: 'active' },
      { email: { $ne: null } },
    ]) {
      expect(registrationSchema.safeParse({ ...base, ...extra }).success).toBe(false);
    }
  });
});
