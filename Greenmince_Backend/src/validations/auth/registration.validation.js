import { z } from 'zod';
import { normalizedIdentitySchema, challengeIdSchema, otpSchema } from './common.validation.js';

export const registrationSchema = normalizedIdentitySchema;
export const registrationVerificationSchema = z
  .object({ challengeId: challengeIdSchema, otp: otpSchema })
  .strict();
export const registrationResendSchema = z.object({ challengeId: challengeIdSchema }).strict();
