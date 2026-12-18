import { z } from 'zod';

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
