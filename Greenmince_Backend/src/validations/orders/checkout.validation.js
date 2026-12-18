import { z } from 'zod';

const uuid = z.string().uuid();
export const checkoutReviewSchema = z.object({}).strict();
export const purchaseSubmissionSchema = z
  .object({
    confirmationId: uuid,
    confirmationToken: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/u),
  })
  .strict();
export const purchaseParamsSchema = z.object({ orderId: uuid }).strict();
export const purchaseNumberParamsSchema = z
  .object({ orderNumber: z.string().regex(/^GM-\d{8}-\d{6}$/u) })
  .strict();
export const purchaseHistoryQuerySchema = z
  .object({
    limit: z.coerce.number().int().safe().min(1).max(50).default(20),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,256}$/u)
      .optional(),
  })
  .strict();
export const paymentPolicyUpdateSchema = z
  .object({
    expectedVersion: z.number().int().safe().min(0),
    onlineEnabled: z.boolean(),
  })
  .strict();
