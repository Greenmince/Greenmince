import { z } from 'zod';
import { challengeIdSchema, emailSchema, otpSchema } from './common.validation.js';

export const otpVerificationSchema = z
  .object({ challengeId: challengeIdSchema, otp: otpSchema })
  .strict();
export const otpResendSchema = z.object({ challengeId: challengeIdSchema }).strict();
export const forgotPasswordSchema = z
  .object({ email: emailSchema })
  .strict()
  .transform(({ email }) => ({ email: email.email, emailNormalized: email.emailNormalized }));
export const recoveryResendSchema = z.object({ recoveryChallengeId: challengeIdSchema }).strict();
export const recoveryVerificationSchema = z
  .object({ recoveryChallengeId: challengeIdSchema, otp: otpSchema })
  .strict();
