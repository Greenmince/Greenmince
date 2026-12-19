import { z } from 'zod';
import { FULFILLMENT_STATUSES, ORDER_SLOTS } from '../../constants/order.constants.js';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine(isBusinessDate);
const day = 86_400_000;
const objectId = z
  .string()
  .regex(/^[a-f\d]{24}$/iu)
  .transform((value) => value.toLowerCase());
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const groupBy = z.enum(['day', 'week']).default('day');

function rangeRules(schema, required) {
  return schema
    .strict()
    .refine(
      (value) =>
        required ? Boolean(value.from && value.to) : Boolean(value.from) === Boolean(value.to),
      {
        message: required
          ? 'Both date bounds are required.'
          : 'Provide both date bounds or neither.',
        path: ['to'],
      },
    )
    .refine((value) => !value.from || value.to >= value.from, {
      message: 'Range end must not precede its start.',
      path: ['to'],
    })
    .refine(
      (value) =>
        !value.from ||
        (Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / day < 31,
      {
        message: 'Range cannot exceed 31 inclusive calendar days.',
        path: ['to'],
      },
    );
}

export const adminDashboardQuerySchema = rangeRules(
  z.object({ from: date.optional(), to: date.optional() }),
  false,
);

export const adminSalesQuerySchema = rangeRules(
  z.object({
    from: date,
    to: date,
    groupBy,
  }),
  true,
);

export const adminProductsQuerySchema = rangeRules(
  z.object({
    from: date,
    to: date,
    groupBy,
    slot: z.enum(ORDER_SLOTS).optional(),
    productId: objectId.optional(),
    variantId: uuid.optional(),
    offeringType: z.enum(['daily', 'weekly', 'combo']).optional(),
    limit: z.coerce.number().int().safe().min(1).max(100).default(20),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,1024}$/u)
      .optional(),
  }),
  true,
).refine((value) => !value.variantId || value.productId, {
  message: 'variantId requires productId.',
  path: ['variantId'],
});

export const adminCustomersQuerySchema = rangeRules(
  z.object({ from: date.optional(), to: date.optional() }),
  false,
);
const deliveryFields = {
  from: date,
  to: date,
  groupBy,
  slot: z.enum(ORDER_SLOTS).optional(),
  status: z.enum(FULFILLMENT_STATUSES).optional(),
};
export const adminDeliveriesQuerySchema = rangeRules(
  z.object({
    ...deliveryFields,
    limit: z.coerce.number().int().safe().min(1).max(100).default(20),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,1024}$/u)
      .optional(),
  }),
  true,
);
const productExportFields = {
  from: date,
  to: date,
  groupBy,
  slot: z.enum(ORDER_SLOTS).optional(),
  productId: objectId.optional(),
  variantId: uuid.optional(),
  offeringType: z.enum(['daily', 'weekly', 'combo']).optional(),
};
export const adminProductExportQuerySchema = rangeRules(z.object(productExportFields), true).refine(
  (value) => !value.variantId || value.productId,
  { message: 'variantId requires productId.', path: ['variantId'] },
);
export const adminDeliveryExportQuerySchema = rangeRules(z.object(deliveryFields), true);
export const adminReportExportQuerySchemas = Object.freeze({
  dashboard: adminDashboardQuerySchema,
  sales: adminSalesQuerySchema,
  products: adminProductExportQuerySchema,
  customers: adminCustomersQuerySchema,
  deliveries: adminDeliveryExportQuerySchema,
});
