import { z } from 'zod';
import {
  FULFILLMENT_STATUSES,
  ORDER_SLOTS,
  PARENT_ORDER_STATUSES,
} from '../../constants/order.constants.js';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';
import { normalizeIndianMobile } from '../../utils/auth/identityNormalization.js';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine(isBusinessDate);
const uuid = z.string().uuid();
const orderNumber = z.string().regex(/^GM-\d{8}-\d{6}$/u);
const email = z
  .string()
  .trim()
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
const mobile = z
  .string()
  .trim()
  .min(10)
  .max(16)
  .transform((value, context) => {
    try {
      return normalizeIndianMobile(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'Invalid Indian mobile number.' });
      return z.NEVER;
    }
  });

export const adminOrderParamsSchema = z.object({ orderId: uuid }).strict();
export const adminOrderNumberParamsSchema = z.object({ orderNumber }).strict();
export const adminOrdersQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,256}$/u)
      .optional(),
    status: z.enum(PARENT_ORDER_STATUSES).optional(),
    paymentStatus: z
      .enum([
        'pending',
        'captured',
        'failed',
        'reconciliation_required',
        'cod_due',
        'cod_collected',
      ])
      .optional(),
    createdFrom: date.optional(),
    createdTo: date.optional(),
    deliveryFrom: date.optional(),
    deliveryTo: date.optional(),
    slot: z.enum(ORDER_SLOTS).optional(),
    fulfillmentStatus: z.enum(FULFILLMENT_STATUSES).optional(),
    customerId: z
      .string()
      .regex(/^[a-f\d]{24}$/iu)
      .optional(),
    email: email.optional(),
    mobile: mobile.optional(),
  })
  .strict()
  .refine((value) => [value.customerId, value.email, value.mobile].filter(Boolean).length <= 1, {
    message: 'Provide only one exact customer search key.',
    path: ['customerId'],
  })
  .refine(
    (value) => !value.createdFrom || !value.createdTo || value.createdTo >= value.createdFrom,
    {
      message: 'createdTo must not precede createdFrom.',
      path: ['createdTo'],
    },
  )
  .refine(
    (value) => !value.deliveryFrom || !value.deliveryTo || value.deliveryTo >= value.deliveryFrom,
    {
      message: 'deliveryTo must not precede deliveryFrom.',
      path: ['deliveryTo'],
    },
  )
  .refine((value) => Boolean(value.createdFrom) === Boolean(value.createdTo), {
    message: 'Both creation date bounds are required.',
    path: ['createdTo'],
  })
  .refine((value) => Boolean(value.deliveryFrom) === Boolean(value.deliveryTo), {
    message: 'Both delivery date bounds are required.',
    path: ['deliveryTo'],
  });

export const adminOrderSummaryQuerySchema = z
  .object({
    from: date.optional(),
    to: date.optional(),
  })
  .strict()
  .refine((value) => !value.from || !value.to || value.to >= value.from, {
    message: 'to must not precede from.',
    path: ['to'],
  })
  .refine(
    (value) =>
      !value.from ||
      !value.to ||
      (Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / 86_400_000 <
        31,
    {
      message: 'Summary range cannot exceed 31 calendar days.',
      path: ['to'],
    },
  );
