import { z } from 'zod';
import {
  challengeIdSchema,
  emptyBodySchema,
  otpSchema,
  operationSchema,
} from './common.validation.js';

export const googleChallengeSchema = emptyBodySchema;
export const googleAuthenticationSchema = z
  .object({ challengeId: challengeIdSchema, idToken: z.string().min(100).max(8192) })
  .strict();
export const googleEmailVerificationSchema = z
  .object({ verificationChallengeId: challengeIdSchema, otp: otpSchema })
  .strict();
export const googleEmailResendSchema = z
  .object({ verificationChallengeId: challengeIdSchema })
  .strict();
export const googleReauthenticationChallengeSchema = z
  .object({ operation: operationSchema })
  .strict();
export const googleReauthenticationVerificationSchema = z
  .object({ challengeId: challengeIdSchema, idToken: z.string().min(100).max(8192) })
  .strict();
export const googleLinkSchema = z
  .object({ challengeId: challengeIdSchema, idToken: z.string().min(100).max(8192) })
  .strict();
