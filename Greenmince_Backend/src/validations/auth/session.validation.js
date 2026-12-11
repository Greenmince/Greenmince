import { z } from 'zod';
import { emptyBodySchema } from './common.validation.js';

export const refreshSchema = emptyBodySchema;
export const logoutSchema = emptyBodySchema;
export const logoutAllSchema = emptyBodySchema;
export const csrfBootstrapQuerySchema = z
  .object({ context: z.enum(['preauth', 'session']) })
  .strict();
