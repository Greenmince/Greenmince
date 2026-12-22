import { describe, expect, it } from 'vitest';
import { validateEnvironment } from '../../src/config/env.js';
import { adminPasswordSchema, otpSchema } from '../../src/features/auth/validation.js';
import {
  clearPrivateContext,
  getCsrf,
  getCsrfContext,
  forgetTransientValue,
  readTransientValue,
  setCsrf,
  stashCredential,
  takeCredential,
} from '../../src/state/privateContext.js';

describe('administrator-specific validation', () => {
  it('rejects missing and malformed API configuration', () => {
    expect(validateEnvironment({}).success).toBe(false);
    expect(validateEnvironment({ VITE_API_BASE_URL: 'not-a-url' }).success).toBe(false);
    expect(validateEnvironment({ VITE_API_BASE_URL: 'http://localhost:5000' }).success).toBe(true);
    expect(validateEnvironment({ VITE_API_BASE_URL: 'http://localhost:5000/api' }).success).toBe(
      false,
    );
  });

  it('requires 15 Unicode code points and does not impose composition rules', () => {
    expect(adminPasswordSchema.safeParse('abcdefghijklmno').success).toBe(true);
    expect(adminPasswordSchema.safeParse('Abcdefghijklm1!').success).toBe(true);
    expect(adminPasswordSchema.safeParse('short1!').success).toBe(false);
    expect(adminPasswordSchema.safeParse('\u{1f600}'.repeat(19)).success).toBe(false);
  });

  it('accepts six numeric OTP digits only', () => {
    expect(otpSchema.safeParse('012345').success).toBe(true);
    expect(otpSchema.safeParse('12345').success).toBe(false);
    expect(otpSchema.safeParse('12a456').success).toBe(false);
  });
});

describe('transient security context', () => {
  it('keeps CSRF context in memory and consumes credentials once', () => {
    setCsrf('synthetic-csrf', 'admin-preauth');
    const key = stashCredential({ password: 'synthetic password' });
    expect(key).not.toContain('synthetic password');
    expect(getCsrf()).toBe('synthetic-csrf');
    expect(getCsrfContext()).toBe('admin-preauth');
    expect(takeCredential(key)).toEqual({ password: 'synthetic password' });
    expect(takeCredential(key)).toBeUndefined();
    clearPrivateContext();
    expect(getCsrf()).toBeNull();
    expect(getCsrfContext()).toBeNull();
  });

  it('keeps verification challenge IDs behind an opaque, disposable flow key', () => {
    const key = stashCredential({ challengeId: 'synthetic-challenge-id' });
    expect(key).not.toContain('synthetic-challenge-id');
    expect(readTransientValue(key)).toEqual({ challengeId: 'synthetic-challenge-id' });
    forgetTransientValue(key);
    expect(readTransientValue(key)).toBeUndefined();
  });
});
