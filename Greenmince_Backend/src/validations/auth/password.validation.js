import { z } from 'zod';
import { challengeIdSchema, newPasswordSchema, emailSchema } from './common.validation.js';

export const forgotPasswordSchema = z.object({ email: emailSchema }).strict();
export const passwordRecoveryResendSchema = z
  .object({ recoveryChallengeId: challengeIdSchema })
  .strict();

export const passwordResetSchema = z.object({ newPassword: newPasswordSchema }).strict();
export const passwordChangeSchema = z.object({ newPassword: newPasswordSchema }).strict();
export const passwordSetSchema = z.object({ newPassword: newPasswordSchema }).strict();
export const passwordResetChallengeSchema = z
  .object({ recoveryChallengeId: challengeIdSchema, otp: z.string().regex(/^\d{6}$/) })
  .strict();
