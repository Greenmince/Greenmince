import { z } from 'zod';
import { COMBO_LIMITS, CAPACITY_LIMITS } from '../../constants/catalog.constants.js';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';
import { AppError } from '../../utils/AppError.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/iu);
const uuid = z.string().uuid();
const date = z.string().refine(isBusinessDate, 'Must be a valid YYYY-MM-DD business date.');
const component = z
  .object({
    productId: objectId,
    variantId: uuid,
    quantity: z.number().int().min(1).max(COMBO_LIMITS.componentQuantity),
  })
  .strict();
const fields = {
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
    .max(120),
  name: z.string().trim().min(1).max(COMBO_LIMITS.name),
  description: z.string().trim().max(COMBO_LIMITS.description).default(''),
  pricePaise: z.number().int().safe().min(1).max(COMBO_LIMITS.pricePaise),
  components: z.array(component).max(COMBO_LIMITS.components),
  presentationStyle: z.enum(['default', 'festive', 'seasonal', 'celebration']).default('default'),
  displayOrder: z.number().int().min(0).max(COMBO_LIMITS.displayOrder).default(0),
  status: z.enum(['draft', 'active', 'archived']),
  available: z.boolean(),
};
function validateComponents(value, ctx) {
  if (value.components.reduce((sum, item) => sum + item.quantity, 0) > COMBO_LIMITS.totalQuantity)
    ctx.addIssue({
      code: 'custom',
      path: ['components'],
      message: 'Aggregate component quantity exceeds the supported limit.',
    });
  const keys = value.components.map((item) => `${item.productId}:${item.variantId}`);
  if (new Set(keys).size !== keys.length)
    ctx.addIssue({
      code: 'custom',
      path: ['components'],
      message: 'Duplicate component identities are not allowed.',
    });
  if (value.status === 'active' && keys.length < 2)
    ctx.addIssue({
      code: 'custom',
      path: ['components'],
      message: 'Active combos require at least two distinct components.',
    });
}
export const comboCreateSchema = z
  .object({
    ...fields,
    status: z.literal('draft').default('draft'),
    available: z.boolean().default(true),
  })
  .strict()
  .superRefine(validateComponents);
export const comboUpdateSchema = z
  .object({
    ...Object.fromEntries(Object.entries(fields).map(([key, schema]) => [key, schema.optional()])),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.components) validateComponents({ ...value, status: value.status ?? 'draft' }, ctx);
  });
export const comboIdParamsSchema = z.object({ comboId: uuid }).strict();
export const comboListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(COMBO_LIMITS.maxPageSize)
      .default(COMBO_LIMITS.defaultPageSize),
    status: z.enum(['draft', 'active', 'archived']).optional(),
  })
  .strict();
export const comboPublicQuerySchema = z
  .object({
    deliveryDate: date.optional(),
    slot: z.enum(['morning', 'noon', 'evening']).optional(),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(COMBO_LIMITS.maxPageSize)
      .default(COMBO_LIMITS.defaultPageSize),
  })
  .strict();
export const capacityCreateSchema = z
  .object({
    productId: objectId,
    variantId: uuid,
    deliveryDate: date,
    maxQuantity: z.number().int().safe().min(1).max(CAPACITY_LIMITS.quantity),
    confirmOverallocated: z.boolean().optional(),
    capacityAuthorityVersion: z.number().int().safe().min(0).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.confirmOverallocated && value.capacityAuthorityVersion === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['capacityAuthorityVersion'],
        message: 'Current capacity authority version is required for confirmation.',
      });
  });
export const capacityUpdateSchema = z
  .object({
    maxQuantity: z.number().int().safe().min(1).max(CAPACITY_LIMITS.quantity).optional(),
    state: z.enum(['enabled', 'disabled']).optional(),
    confirmOverallocated: z.boolean().optional(),
    capacityAuthorityVersion: z.number().int().safe().min(0).optional(),
  })
  .strict()
  .refine(
    (v) => Object.keys(v).some((key) => ['maxQuantity', 'state'].includes(key)),
    'At least one capacity field is required.',
  )
  .superRefine((value, ctx) => {
    if (value.confirmOverallocated && value.capacityAuthorityVersion === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['capacityAuthorityVersion'],
        message: 'Current capacity authority version is required for confirmation.',
      });
  });
export const capacityDemandQuerySchema = z
  .object({
    productId: objectId,
    variantId: uuid,
    deliveryDate: date,
  })
  .strict();
export const capacityIdParamsSchema = z.object({ limitId: uuid }).strict();
export const capacityListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(CAPACITY_LIMITS.maxPageSize)
      .default(CAPACITY_LIMITS.defaultPageSize),
    productId: objectId.optional(),
    variantId: uuid.optional(),
    deliveryDate: date.optional(),
    fromDate: date.optional(),
    toDate: date.optional(),
    state: z.enum(['enabled', 'disabled']).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.fromDate && v.toDate && v.fromDate > v.toDate)
      ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'Date range is inverted.' });
  });
export function validateCombo(schema, source = 'body') {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success)
      return next(new AppError('Request validation failed.', 400, 'VALIDATION_ERROR'));
    req[
      source === 'body'
        ? 'validatedBody'
        : source === 'params'
          ? 'validatedParams'
          : 'validatedQuery'
    ] = parsed.data;
    next();
  };
}
