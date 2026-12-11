import { z } from 'zod';
import { mobileSchema, nameSchema } from './common.validation.js';

export const customerProfilePatchSchema = z
  .object({
    name: nameSchema.optional(),
    mobile: mobileSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one profile field is required.');

export const adminProfilePatchSchema = z.object({ name: nameSchema }).strict();
