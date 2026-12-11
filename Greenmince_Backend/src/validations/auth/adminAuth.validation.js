import { z } from 'zod';
import {
  challengeIdSchema,
  emailSchema,
  emptyBodySchema,
  existingPasswordSchema,
  nameSchema,
  newPasswordSchema,
  otpSchema,
} from './common.validation.js';

export const adminRegistrationSchema = z
  .object({
    name: nameSchema,
    email: emailSchema,
    password: newPasswordSchema,
  })
  .strict()
  .transform(({ email, ...rest }) => ({
    ...rest,
    email: email.email,
    emailNormalized: email.emailNormalized,
  }));

export const adminLoginSchema = z
  .object({
    email: emailSchema,
    password: existingPasswordSchema,
  })
  .strict()
  .transform(({ email, ...rest }) => ({
    ...rest,
    email: email.email,
    emailNormalized: email.emailNormalized,
  }));

export const adminRegistrationVerificationSchema = z
  .object({ challengeId: challengeIdSchema, otp: otpSchema })
  .strict();
export const adminRegistrationResendSchema = z.object({ challengeId: challengeIdSchema }).strict();
export const adminForgotPasswordSchema = z.object({ email: emailSchema }).strict();
export const adminPasswordResetResendSchema = z
  .object({ recoveryChallengeId: challengeIdSchema })
  .strict();
export const adminPasswordResetVerificationSchema = z
  .object({ recoveryChallengeId: challengeIdSchema, otp: otpSchema })
  .strict();
export const adminPasswordResetSchema = z.object({ newPassword: newPasswordSchema }).strict();
export const adminPasswordChangeSchema = z
  .object({ currentPassword: existingPasswordSchema, newPassword: newPasswordSchema })
  .strict();
export const adminLogoutSchema = emptyBodySchema;
