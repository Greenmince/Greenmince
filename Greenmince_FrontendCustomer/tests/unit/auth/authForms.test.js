import { describe, expect, it } from 'vitest';
import {
  loginFormSchema,
  registrationFormSchema,
  resetFormSchema,
  safeReturnPath,
  recoveryErrorMessage,
  passwordResetErrorMessage,
  googleAuthErrorMessage,
  authErrorMessage,
} from '../../../src/features/auth/authForms.js';
import { parseGoogleClientId } from '../../../src/config/env.js';

describe('customer authentication form contracts', () => {
  it('validates login fields without applying registration password rules', () => {
    expect(
      loginFormSchema.safeParse({ email: 'a@example.test', password: 'short-ok-for-existing' })
        .success,
    ).toBe(true);
    expect(loginFormSchema.safeParse({ email: 'bad', password: '' }).success).toBe(false);
  });

  it('matches registration identity, Indian mobile and password constraints', () => {
    const valid = {
      name: 'Asha Customer',
      email: 'asha@example.test',
      mobile: '+91 98765 43210',
      password: 'Aa1!bcde',
      confirmPassword: 'Aa1!bcde',
    };
    expect(registrationFormSchema.safeParse(valid).success).toBe(true);
    expect(registrationFormSchema.safeParse({ ...valid, mobile: '1234567890' }).success).toBe(
      false,
    );
    expect(
      registrationFormSchema.safeParse({ ...valid, confirmPassword: 'different password value' })
        .success,
    ).toBe(false);
    expect(registrationFormSchema.safeParse({ ...valid, password: 'short' }).success).toBe(false);
  });

  it('validates reset password and rejects unsafe return paths', () => {
    expect(
      resetFormSchema.safeParse({
        password: 'Aa1!bcde',
        confirmPassword: 'Aa1!bcde',
      }).success,
    ).toBe(true);
    expect(safeReturnPath('/account/private?tab=profile')).toBe('/account/private?tab=profile');
    expect(safeReturnPath('//outside.example')).toBe('/');
    expect(safeReturnPath('https://outside.example')).toBe('/');
    expect(safeReturnPath('/\\outside.example')).toBe('/');
    expect(safeReturnPath('/%2f%2foutside.example')).toBe('/');
    expect(safeReturnPath('/account/login')).toBe('/');
    expect(safeReturnPath(undefined)).toBe('/');
  });

  it('accepts only a public Google Web client ID shape', () => {
    expect(parseGoogleClientId('1234567890-webid.apps.googleusercontent.com')).toBe(
      '1234567890-webid.apps.googleusercontent.com',
    );
    expect(parseGoogleClientId('not-a-client-id')).toBeUndefined();
    expect(parseGoogleClientId('')).toBeUndefined();
  });

  it('uses operation-specific recovery and Google failure messages', () => {
    const expiredPreauth = { code: 'AUTHENTICATION_FAILED', status: 401 };
    expect(recoveryErrorMessage(expiredPreauth)).toMatch(/recovery request has expired/i);
    expect(recoveryErrorMessage(expiredPreauth)).not.toMatch(/email address or password/i);
    expect(passwordResetErrorMessage(expiredPreauth)).toMatch(
      /password reset session has expired/i,
    );
    expect(googleAuthErrorMessage({ code: 'ACCOUNT_LINK_REQUIRED', status: 409 })).toMatch(
      /sign in using your email and password/i,
    );
    expect(googleAuthErrorMessage({ status: 'FETCH_ERROR' })).toMatch(
      /use your email and password/i,
    );
  });

  it('distinguishes invalid login credentials from an invalid preauthentication context', () => {
    expect(authErrorMessage({ code: 'AUTHENTICATION_FAILED', status: 401 })).toMatch(
      /incorrect email address or password/i,
    );
    expect(authErrorMessage({ code: 'AUTH_CONTEXT_INVALID', status: 401 })).toMatch(
      /sign-in step has expired/i,
    );
  });
});
