import { z } from 'zod';
import {
  FULFILLMENT_STATUSES,
  ORDER_SLOTS,
  PARENT_ORDER_STATUSES,
} from '../../constants/order.constants.js';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';
import { mobileSchema } from '../auth/common.validation.js';

const uuid = z.string().uuid();
const versionedIdentity = z
  .object({
    fulfillmentId: uuid,
  })
  .strict();

export const fulfillmentParamsSchema = versionedIdentity;

export const fulfillmentTransitionSchema = z
  .object({
    operationId: uuid,
    expectedVersion: z.number().int().safe().min(0),
    status: z.enum(['preparing', 'prepared', 'packed', 'out_for_delivery', 'delivered']),
    correction: z
      .object({
        reasonCode: z.enum(['operator_entry_error', 'quality_rework', 'packing_rework', 'other']),
        note: z.string().trim().min(3).max(500),
      })
      .strict()
      .optional(),
  })
  .strict();

export const productionCommitmentSchema = z
  .object({
    operationId: uuid,
    expectedVersion: z.number().int().safe().min(0),
    reasonCode: z.enum(['procurement_committed', 'batch_preparation_started']),
    note: z.string().trim().min(3).max(500),
  })
  .strict();

const operationBase = z.object({
  operationId: uuid,
  expectedVersion: z.number().int().safe().min(0),
});

export const deliveryFailureSchema = operationBase
  .extend({
    reasonCode: z.enum([
      'customer_unavailable',
      'address_inaccessible',
      'business_unable_to_deliver',
      'other',
    ]),
    customerSafeReason: z.string().trim().min(3).max(160),
    note: z.string().trim().min(5).max(500),
  })
  .strict();

export const deliveryRetrySchema = operationBase
  .extend({
    reasonCode: z.enum(['food_safe_same_fulfillment']),
    safeToRetry: z.literal(true),
    note: z.string().trim().min(5).max(500),
  })
  .strict();

export const deliveryClosureSchema = operationBase
  .extend({
    reasonCode: z.enum(['business_unable_to_deliver', 'customer_unavailable', 'other']),
    responsibility: z.enum(['greenmince', 'customer_related', 'uncertain']),
    note: z.string().trim().min(5).max(500),
  })
  .strict();

export const deliveryFinancialResolutionSchema = operationBase
  .extend({
    treatment: z.enum(['full', 'partial', 'none']),
    amountPaise: z.number().int().safe().nonnegative().optional(),
    reasonCode: z.enum(['customer_related', 'uncertain_review', 'other']),
    note: z.string().trim().min(5).max(500),
  })
  .strict()
  .refine((value) => (value.treatment === 'partial' ? value.amountPaise !== undefined : true));

const businessDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine(isBusinessDate);
const fulfillmentNumber = z.string().regex(/^GM-\d{8}-\d{6}-F\d{2,3}$/u);
const dateFilters = {
  deliveryDate: businessDate.optional(),
  from: businessDate.optional(),
  to: businessDate.optional(),
};
const boundedRange = (value) => Boolean(value.from) === Boolean(value.to);
const orderedRange = (value) => !value.from || !value.to || value.to >= value.from;
export const fulfillmentNumberParamsSchema = z.object({ fulfillmentNumber }).strict();
export const adminFulfillmentQuerySchema = z
  .object({
    ...dateFilters,
    slot: z.enum(ORDER_SLOTS).optional(),
    status: z.enum(FULFILLMENT_STATUSES).optional(),
    orderStatus: z.enum(PARENT_ORDER_STATUSES).optional(),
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
    orderNumber: z
      .string()
      .regex(/^GM-\d{8}-\d{6}$/u)
      .optional(),
    limit: z.coerce.number().int().safe().min(1).max(100).default(20),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,256}$/u)
      .optional(),
  })
  .strict()
  .refine((value) => !(value.deliveryDate && (value.from || value.to)), {
    message: 'Use one delivery date or a date range, not both.',
  })
  .refine(boundedRange, { message: 'Both delivery range bounds are required.' })
  .refine(orderedRange, { message: 'The delivery range end must not precede its start.' });

export const adminFulfillmentSummaryQuerySchema = z
  .object({ ...dateFilters, slot: z.enum(ORDER_SLOTS).optional() })
  .strict()
  .refine((value) => !(value.deliveryDate && (value.from || value.to)), {
    message: 'Use one delivery date or a date range, not both.',
  })
  .refine(boundedRange, { message: 'Both delivery range bounds are required.' })
  .refine(orderedRange, { message: 'The delivery range end must not precede its start.' });

const correctionFields = {
  recipientName: z.string().trim().min(1).max(100).optional(),
  recipientMobile: mobileSchema.optional(),
  landmark: z.string().trim().max(150).optional(),
  deliveryInstructions: z.string().trim().max(300).optional(),
};
export const deliveryDetailsCorrectionSchema = z
  .object({
    operationId: uuid,
    expectedVersion: z.number().int().safe().min(0),
    reasonCode: z.enum([
      'operator_entry_error',
      'customer_contact_update',
      'delivery_guidance_update',
      'other',
    ]),
    note: z.string().trim().min(5).max(500),
    ...correctionFields,
  })
  .strict()
  .refine((value) => Object.keys(correctionFields).some((field) => value[field] !== undefined), {
    message: 'At least one delivery detail must be corrected.',
  });
