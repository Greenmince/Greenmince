import { z } from 'zod';
import { getPasswordPolicyFailure } from './passwordPolicy.js';

const emailSchema = z
  .string({ error: 'Please enter your email address.' })
  .superRefine((input, ctx) => {
    const value = input.trim();
    if (!value) {
      ctx.addIssue({ code: 'custom', message: 'Please enter your email address.' });
      return;
    }
    if (!z.email().max(254).safeParse(value).success) {
      ctx.addIssue({ code: 'custom', message: 'Please enter a valid email address.' });
    }
  })
  .transform((value) => value.trim());

const passwordSchema = z
  .string({ error: 'Please enter your password.' })
  .superRefine((value, ctx) => {
    if (!value) {
      ctx.addIssue({ code: 'custom', message: 'Please enter your password.' });
      return;
    }
    const failure = getPasswordPolicyFailure(value);
    if (failure) ctx.addIssue({ code: 'custom', message: failure });
  });

const existingPasswordSchema = z
  .string({ error: 'Please enter your password.' })
  .min(1, { error: 'Please enter your password.' })
  .max(1024, { error: 'Please check your password and try again.' })
  .superRefine((value, ctx) => {
    if (new TextEncoder().encode(value).length > 72) {
      ctx.addIssue({ code: 'custom', message: 'Please check your password and try again.' });
    }
  });

const confirmationSchema = z
  .string({ error: 'Please confirm your password.' })
  .min(1, { error: 'Please confirm your password.' });

export const loginFormSchema = z.object({
  email: emailSchema,
  password: existingPasswordSchema,
});

export const registrationFormSchema = z
  .object({
    name: z
      .string({ error: 'Please enter your full name.' })
      .trim()
      .superRefine((value, ctx) => {
        if (!value) {
          ctx.addIssue({ code: 'custom', message: 'Please enter your full name.' });
          return;
        }
        const length = Array.from(value).length;
        const hasControlCharacter = Array.from(value).some((character) => {
          const codePoint = character.codePointAt(0);
          return codePoint < 32 || (codePoint >= 127 && codePoint <= 159);
        });
        if (length < 2 || length > 100 || hasControlCharacter) {
          ctx.addIssue({
            code: 'custom',
            message: 'Enter a name between 2 and 100 characters.',
          });
        }
      }),
    email: emailSchema,
    mobile: z
      .string({ error: 'Please enter your mobile number.' })
      .trim()
      .min(1, { error: 'Please enter your mobile number.' })
      .refine((value) => {
        if (!value) return true;
        if (value.length < 10 || value.length > 16) return false;
        const compact = value.replace(/[\s()-]/g, '');
        const national = compact.startsWith('+91')
          ? compact.slice(3)
          : compact.startsWith('0091')
            ? compact.slice(4)
            : compact.startsWith('91') && compact.length === 12
              ? compact.slice(2)
              : compact.startsWith('0') && compact.length === 11
                ? compact.slice(1)
                : compact;
        return /^[6-9]\d{9}$/.test(national);
      }, 'Enter a valid Indian mobile number.'),
    password: passwordSchema,
    confirmPassword: confirmationSchema,
  })
  .refine((value) => !value.confirmPassword || value.password === value.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match.',
  });

export const recoveryFormSchema = z.object({ email: emailSchema });
export const resetFormSchema = z
  .object({ password: passwordSchema, confirmPassword: confirmationSchema })
  .refine((value) => !value.confirmPassword || value.password === value.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match.',
  });

export const reauthenticationFormSchema = z.object({
  password: existingPasswordSchema,
});

export const profileFormSchema = z.object({
  name: z
    .string({ error: 'Please enter your full name.' })
    .trim()
    .superRefine((value, ctx) => {
      if (!value) {
        ctx.addIssue({ code: 'custom', message: 'Please enter your full name.' });
        return;
      }
      const length = Array.from(value).length;
      const containsControl = Array.from(value).some((character) => {
        const point = character.codePointAt(0);
        return point < 32 || (point >= 127 && point <= 159);
      });
      if (length < 2 || length > 100 || containsControl) {
        ctx.addIssue({ code: 'custom', message: 'Enter a name between 2 and 100 characters.' });
      }
    }),
  mobile: z.string().refine((value) => {
    if (!value.trim()) return true;
    const compact = value.trim().replace(/[\s()-]/g, '');
    const national = compact.startsWith('+91')
      ? compact.slice(3)
      : compact.startsWith('0091')
        ? compact.slice(4)
        : compact.startsWith('91') && compact.length === 12
          ? compact.slice(2)
          : compact.startsWith('0') && compact.length === 11
            ? compact.slice(1)
            : compact;
    return /^[6-9]\d{9}$/.test(national);
  }, 'Please enter a valid Indian mobile number.'),
});

export const otpFieldError = (otp) =>
  /^\d{6}$/.test(otp) ? undefined : 'Please enter your six-digit verification code.';

export function getFieldError(schema, values, field) {
  const result = schema.safeParse(values);
  if (result.success) return undefined;
  return result.error.issues.find((issue) => issue.path.includes(field))?.message;
}

export function getFormErrors(schema, values) {
  const result = schema.safeParse(values);
  if (result.success) return {};
  return Object.fromEntries(result.error.issues.map((issue) => [issue.path[0], issue.message]));
}

export function safeReturnPath(value) {
  const authPaths = [
    '/account/login',
    '/account/register',
    '/account/verify',
    '/account/recovery',
    '/account/recovery/reset',
  ];
  if (typeof value !== 'string') return '/';
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return '/';
  }
  const pathname = value.split(/[?#]/, 1)[0];
  const decodedPathname = decoded.split(/[?#]/, 1)[0];
  const hasControlCharacters = (input) =>
    Array.from(input).some((character) => {
      const point = character.codePointAt(0);
      return point < 32 || (point >= 127 && point <= 159);
    });
  if (
    !value.startsWith('/') ||
    value.startsWith('//') ||
    decoded.startsWith('//') ||
    value.includes('\\') ||
    hasControlCharacters(value) ||
    /%(?:2f|5c)/i.test(value) ||
    decoded.includes('\\') ||
    hasControlCharacters(decoded) ||
    /(?:^|\/)\.\.(?:\/|$)/.test(decodedPathname) ||
    authPaths.some((path) => {
      const normalizedPathname = pathname.toLowerCase();
      return normalizedPathname === path || normalizedPathname.startsWith(`${path}/`);
    })
  ) {
    return '/';
  }
  return value;
}

const messages = {
  AUTHENTICATION_FAILED: 'Incorrect email address or password.',
  CREDENTIALS_INVALID: 'Incorrect email address or password.',
  OTP_INVALID: 'Incorrect verification code. Please try again.',
  OTP_EXPIRED: 'Your verification code has expired. Request a new code.',
  OTP_ATTEMPTS_EXHAUSTED: 'Too many incorrect codes. Request a new code to continue.',
  CHALLENGE_EXPIRED: 'This step has expired. Start again to get a new code.',
  CHALLENGE_INVALID: 'This step is no longer available. Start again to continue.',
  AUTH_CONTEXT_INVALID: 'This sign-in step has expired. Please start again.',
  RATE_LIMIT_EXCEEDED: 'Too many attempts. Please wait a little before trying again.',
  AUTH_TEMPORARILY_UNAVAILABLE: 'Authentication is temporarily unavailable. Try again shortly.',
  ACCOUNT_LINK_REQUIRED:
    'Please sign in using your email and password. You can connect Google from account security after signing in.',
  LINK_EMAIL_MISMATCH: 'The Google account email must match your verified Greenmince email.',
  LAST_AUTH_METHOD: 'Add another sign-in method before removing this one.',
  SESSION_EXPIRED: 'Your session has expired. Sign in again to continue.',
  SESSION_REVOKED: 'Your session has expired. Please sign in again.',
  CREDENTIAL_VERSION_MISMATCH: 'Your session has expired. Please sign in again.',
  CSRF_INVALID: 'Your security context expired. Refresh this page and try again.',
};

export function isRateLimitFailure(error) {
  return error?.code === 'RATE_LIMIT_EXCEEDED' || error?.status === 429;
}

export function authErrorMessage(
  error,
  fallback = 'We could not complete that request. Please try again.',
) {
  if (error?.code && messages[error.code]) return messages[error.code];
  if (error?.status === 'FETCH_ERROR' || error?.status === 'TIMEOUT_ERROR') {
    return 'We could not reach Greenmince. Check your connection and try again.';
  }
  if (error?.status === 429) return 'Too many attempts. Please wait before trying again.';
  if (typeof error?.status === 'number' && error.status >= 500) {
    return 'Greenmince is temporarily unavailable. Please try again shortly.';
  }
  return fallback;
}

export function recoveryErrorMessage(
  error,
  fallback = 'We could not process the recovery request. Please try again shortly.',
) {
  if (['AUTHENTICATION_FAILED', 'AUTH_CONTEXT_INVALID', 'CSRF_INVALID'].includes(error?.code)) {
    return 'This recovery request has expired. Please start again.';
  }
  return authErrorMessage(error, fallback);
}

export function passwordResetErrorMessage(
  error,
  fallback = 'We could not update your password. Please try again.',
) {
  if (['AUTHENTICATION_FAILED', 'AUTH_CONTEXT_INVALID', 'CSRF_INVALID'].includes(error?.code)) {
    return 'Your password reset session has expired. Please start password recovery again.';
  }
  return authErrorMessage(error, fallback);
}

export function verificationErrorMessage(error, flowType) {
  if (flowType === 'recovery')
    return recoveryErrorMessage(error, 'We could not verify that code. Please try again.');
  if (['AUTHENTICATION_FAILED', 'AUTH_CONTEXT_INVALID', 'CSRF_INVALID'].includes(error?.code)) {
    return 'This verification step has expired. Please start again.';
  }
  return authErrorMessage(error, 'We could not verify that code. Please try again.');
}

export function googleAuthErrorMessage(error, mode = 'signin') {
  if (
    mode === 'signin' &&
    (error?.code === 'AUTH_TEMPORARILY_UNAVAILABLE' ||
      error?.status === 'FETCH_ERROR' ||
      error?.status === 'TIMEOUT_ERROR' ||
      (typeof error?.status === 'number' && error.status >= 500))
  ) {
    return 'Unable to sign in with Google right now. Please try again or use your email and password.';
  }
  return authErrorMessage(
    error,
    mode === 'signin'
      ? 'Unable to sign in with Google right now. Please try again or use your email and password.'
      : 'Google could not verify this action. Please try again.',
  );
}
