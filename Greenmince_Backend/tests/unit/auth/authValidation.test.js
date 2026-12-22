import { describe, expect, it } from 'vitest';
import { loginSchema } from '../../../src/validations/auth/login.validation.js';
import { registrationSchema } from '../../../src/validations/auth/registration.validation.js';
import { otpVerificationSchema } from '../../../src/validations/auth/otp.validation.js';
import { googleAuthenticationSchema } from '../../../src/validations/auth/google.validation.js';
import {
  passwordChangeSchema,
  passwordResetSchema,
  passwordSetSchema,
  forgotPasswordSchema,
  passwordRecoveryResendSchema,
} from '../../../src/validations/auth/password.validation.js';
import { passwordReauthenticationSchema } from '../../../src/validations/auth/reauthentication.validation.js';
import { logoutSchema, refreshSchema } from '../../../src/validations/auth/session.validation.js';
import {
  adminRegistrationSchema,
  adminLoginSchema,
  adminPasswordResetVerificationSchema,
  adminPasswordResetSchema,
} from '../../../src/validations/auth/adminAuth.validation.js';

describe('strict authentication request validation', () => {
  const validRegistration = {
    name: ' Asha Nair ',
    email: 'Asha+shop@example.in',
    mobile: '09876543210',
    password: 'Aa1!bcde',
  };
  it('normalizes identity values without provider alias collapsing', () => {
    expect(registrationSchema.parse(validRegistration)).toMatchObject({
      name: 'Asha Nair',
      emailNormalized: 'asha+shop@example.in',
      mobile: '+919876543210',
    });
  });
  it('rejects role injection and unknown properties', () => {
    expect(registrationSchema.safeParse({ ...validRegistration, role: 'admin' }).success).toBe(
      false,
    );
    expect(registrationSchema.safeParse({ ...validRegistration, status: 'active' }).success).toBe(
      false,
    );
  });
  it('keeps login policy separate from new-password minimum', () => {
    expect(loginSchema.safeParse({ email: 'a@example.com', password: 'old' }).success).toBe(true);
    expect(registrationSchema.safeParse({ ...validRegistration, password: 'short' }).success).toBe(
      false,
    );
  });
  it('requires OTP as a six-character string, preserving leading zeroes', () => {
    expect(
      otpVerificationSchema.safeParse({ challengeId: 'A'.repeat(32), otp: '000019' }).success,
    ).toBe(true);
    expect(otpVerificationSchema.safeParse({ challengeId: 'A'.repeat(32), otp: 19 }).success).toBe(
      false,
    );
  });
  it('bounds Google ID token input and rejects frontend identity claims', () => {
    expect(
      googleAuthenticationSchema.safeParse({
        challengeId: 'A'.repeat(32),
        idToken: 'x'.repeat(100),
        email: 'trusted@example.com',
      }).success,
    ).toBe(false);
    expect(
      googleAuthenticationSchema.safeParse({
        challengeId: 'A'.repeat(32),
        idToken: 'x'.repeat(100),
      }).success,
    ).toBe(true);
  });
  it('rejects unapproved administrator MFA recovery proof fields', () => {
    const common = { recoveryChallengeId: 'A'.repeat(32), otp: '000019' };
    expect(adminPasswordResetVerificationSchema.safeParse(common).success).toBe(true);
    expect(
      adminPasswordResetVerificationSchema.safeParse({ ...common, totpCode: '123456' }).success,
    ).toBe(false);
    expect(
      adminPasswordResetVerificationSchema.safeParse({ ...common, recoveryCode: 'secret' }).success,
    ).toBe(false);
  });
  it('validates finalized password and recent reauthentication contracts strictly', () => {
    const validNewPassword = 'Aa1!bcde';
    expect(passwordResetSchema.safeParse({ newPassword: validNewPassword }).success).toBe(true);
    expect(passwordSetSchema.safeParse({ newPassword: validNewPassword }).success).toBe(true);
    expect(passwordChangeSchema.safeParse({ newPassword: validNewPassword }).success).toBe(true);
    expect(passwordChangeSchema.safeParse({ newPassword: 'short' }).success).toBe(false);
    expect(
      passwordChangeSchema.safeParse({ currentPassword: 'legacy', newPassword: validNewPassword })
        .success,
    ).toBe(false);
    expect(
      passwordReauthenticationSchema.safeParse({
        password: 'legacy',
        operation: 'link_google',
      }).success,
    ).toBe(true);
    expect(
      passwordReauthenticationSchema.safeParse({
        password: 'legacy',
        operation: 'admin_mfa_reset',
      }).success,
    ).toBe(false);
  });
  it('normalizes recovery email and strictly validates recovery challenge identifiers', () => {
    const parsed = forgotPasswordSchema.safeParse({ email: ' Recovery@Example.in ' });
    expect(parsed.success).toBe(true);
    expect(parsed.data.email.emailNormalized).toBe('recovery@example.in');
    expect(forgotPasswordSchema.safeParse({ email: 'bad', role: 'admin' }).success).toBe(false);
    expect(
      passwordRecoveryResendSchema.safeParse({ recoveryChallengeId: 'x'.repeat(32) }).success,
    ).toBe(true);
    expect(
      passwordRecoveryResendSchema.safeParse({
        recoveryChallengeId: 'x'.repeat(32),
        email: 'x@x.in',
      }).success,
    ).toBe(false);
  });
  it('enforces empty session bodies and strict administrator request schemas', () => {
    expect(refreshSchema.safeParse({}).success).toBe(true);
    expect(logoutSchema.safeParse({ role: 'admin' }).success).toBe(false);
    expect(
      adminLoginSchema.safeParse({ email: 'ADMIN@EXAMPLE.IN', password: 'old-password' }).success,
    ).toBe(true);
    const reset = {
      recoveryChallengeId: 'R'.repeat(32),
      otp: '000012',
      newPassword: 'A valid long new password',
    };
    expect(adminPasswordResetSchema.safeParse({ newPassword: reset.newPassword }).success).toBe(
      true,
    );
    expect(adminPasswordResetSchema.safeParse({ ...reset, recoveryCode: 'secret' }).success).toBe(
      false,
    );
  });
  it('enforces customer composition and Unicode/byte boundaries across new-password schemas', () => {
    const valid = 'Aa1!bcde';
    expect(registrationSchema.safeParse({ ...validRegistration, password: valid }).success).toBe(
      true,
    );
    for (const invalid of ['Aa1!bcd', 'aa1!bcde', 'AA1!BCDE', 'Aa!!bcde', 'Aa1 bcde']) {
      expect(
        registrationSchema.safeParse({ ...validRegistration, password: invalid }).success,
      ).toBe(false);
    }
    const unicode = 'Äß١€abc1';
    expect(registrationSchema.safeParse({ ...validRegistration, password: unicode }).success).toBe(
      true,
    );
    const exactly72Bytes = `Aa1!${'é'.repeat(34)}`;
    expect(Buffer.byteLength(exactly72Bytes, 'utf8')).toBe(72);
    expect(passwordResetSchema.safeParse({ newPassword: exactly72Bytes }).success).toBe(true);
    expect(passwordResetSchema.safeParse({ newPassword: `${exactly72Bytes}a` }).success).toBe(
      false,
    );
    expect(passwordChangeSchema.safeParse({ newPassword: ' Aa1!bcde ' }).success).toBe(true);
  });
  it('preserves the administrator 15-character policy without customer composition rules', () => {
    const adminPassword = 'abcdefghijklmnop';
    expect(adminPassword.length).toBeGreaterThanOrEqual(15);
    const input = { name: 'Admin User', email: 'admin@example.test', password: adminPassword };
    expect(adminRegistrationSchema.safeParse(input).success).toBe(true);
    expect(
      adminRegistrationSchema.safeParse({ ...input, password: 'abcdefghijklmn' }).success,
    ).toBe(false);
    expect(adminRegistrationSchema.safeParse({ ...input, password: 'A'.repeat(15) }).success).toBe(
      true,
    );
  });
});
