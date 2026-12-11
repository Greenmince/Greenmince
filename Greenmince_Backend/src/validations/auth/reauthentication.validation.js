import { z } from 'zod';
import { existingPasswordSchema, operationSchema } from './common.validation.js';

export const passwordReauthenticationSchema = z
  .object({ password: existingPasswordSchema, operation: operationSchema })
  .strict();
