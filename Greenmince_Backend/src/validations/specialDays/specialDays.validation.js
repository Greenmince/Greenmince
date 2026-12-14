import { z } from 'zod';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isBusinessDate);
const offering = z
  .object({
    productId: z.string().regex(/^[a-f\d]{24}$/i),
    variantIds: z.array(z.string().uuid()).min(1).max(50),
    displayOrder: z.number().int().min(0).max(1000).default(0),
  })
  .strict();
const fields = {
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).default(''),
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(120),
  banner: z
    .object({
      assetId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
      alt: z.string().trim().min(1).max(200),
    })
    .strict()
    .optional(),
  presentationStyle: z.enum(['default', 'festive', 'seasonal', 'celebration']).default('default'),
  visibilityStartAt: z
    .string()
    .datetime({ offset: false })
    .refine((v) => v.endsWith('Z')),
  visibilityEndAt: z
    .string()
    .datetime({ offset: false })
    .refine((v) => v.endsWith('Z')),
  deliveryDates: z.array(date).min(1).max(31),
  offerings: z.array(offering).max(100),
  status: z.enum(['draft', 'published', 'archived']),
  available: z.boolean(),
};
export const specialDayCreateSchema = z
  .object({
    ...fields,
    status: z.literal('draft').default('draft'),
    available: z.boolean().default(true),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (new Date(v.visibilityStartAt) >= new Date(v.visibilityEndAt))
      ctx.addIssue({
        code: 'custom',
        path: ['visibilityEndAt'],
        message: 'Visibility end must follow start.',
      });
    if (new Set(v.deliveryDates).size !== v.deliveryDates.length)
      ctx.addIssue({
        code: 'custom',
        path: ['deliveryDates'],
        message: 'Delivery dates must be unique.',
      });
    if (v.offerings.reduce((n, o) => n + o.variantIds.length, 0) > 500)
      ctx.addIssue({ code: 'custom', path: ['offerings'], message: 'Too many variants.' });
    const variants = v.offerings.flatMap((o) => o.variantIds.map((id) => `${o.productId}:${id}`));
    if (new Set(variants).size !== variants.length)
      ctx.addIssue({
        code: 'custom',
        path: ['offerings'],
        message: 'Duplicate offerings are not allowed.',
      });
  });
export const specialDayUpdateSchema = z
  .object({
    ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])),
    banner: fields.banner.nullable().optional(),
  })
  .strict();
export const specialDayIdSchema = z.object({ specialDayId: z.string().uuid() }).strict();
export const specialDayListSchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    status: z.enum(['draft', 'published', 'archived']).optional(),
  })
  .strict();
export function validateSpecialDay(schema, source = 'body') {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      return next(new AppError('Request validation failed.', 400, 'VALIDATION_ERROR'));
    }
    req[
      source === 'body'
        ? 'validatedBody'
        : source === 'params'
          ? 'validatedParams'
          : 'validatedQuery'
    ] = result.data;
    next();
  };
}
import { AppError } from '../../utils/AppError.js';
