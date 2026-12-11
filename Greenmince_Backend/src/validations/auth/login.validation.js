import { z } from 'zod';
import { emailSchema, existingPasswordSchema } from './common.validation.js';

export const loginSchema = z
  .object({ email: emailSchema, password: existingPasswordSchema })
  .strict()
  .transform(({ email, ...rest }) => ({
    ...rest,
    email: email.email,
    emailNormalized: email.emailNormalized,
  }));
