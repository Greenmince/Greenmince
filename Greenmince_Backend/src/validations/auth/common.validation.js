import { z } from 'zod';
import { AUTH_POLICY } from '../../constants/auth/auth.constants.js';
import {
  isValidName,
  normalizeEmail,
  normalizeIndianMobile,
} from '../../utils/auth/identityNormalization.js';
import {
  getPasswordUtf8ByteLength,
  isNewPasswordValid,
  isPasswordHashInputWithinBcryptLimit,
} from '../../utils/auth/password.js';

export const nameSchema = z
  .string()
  .transform((value) => value.trim())
  .refine(isValidName, 'Name must be 2 to 100 Unicode characters without control characters.');
export const emailSchema = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .email()
  .transform((value) => ({ email: value, emailNormalized: normalizeEmail(value) }));
export const mobileSchema = z
  .string()
  .trim()
  .min(10)
  .max(16)
  .transform((value, ctx) => {
    try {
      return normalizeIndianMobile(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid Indian mobile number.' });
      return z.NEVER;
    }
  });
export const newPasswordSchema = z
  .string()
  .refine(
    isNewPasswordValid,
    'Password must contain at least 15 Unicode code points and no more than 72 UTF-8 bytes.',
  );
export const existingPasswordSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(isPasswordHashInputWithinBcryptLimit, 'Password exceeds the supported input length.');
export const otpSchema = z.string().regex(new RegExp(`^\\d{${AUTH_POLICY.OTP_LENGTH}}$`));
export const challengeIdSchema = z
  .string()
  .min(32)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
export const challengeParamsSchema = z.object({ challengeId: challengeIdSchema }).strict();
export const opaqueTokenSchema = z
  .string()
  .min(43)
  .max(2048)
  .regex(/^[A-Za-z0-9_-]+$/);
export const emptyBodySchema = z.object({}).strict();
export const operationSchema = z.enum([
  'link_google',
  'unlink_google',
  'set_password',
  'change_password',
]);
export const normalizedIdentitySchema = z
  .object({
    name: nameSchema,
    email: emailSchema,
    mobile: mobileSchema,
    password: newPasswordSchema,
  })
  .strict()
  .transform(({ email, ...rest }) => ({
    ...rest,
    email: email.email,
    emailNormalized: email.emailNormalized,
  }));

export function hasSafeLoginPassword(value) {
  return (
    typeof value === 'string' &&
    getPasswordUtf8ByteLength(value) <= AUTH_POLICY.PASSWORD_MAX_UTF8_BYTES
  );
}
