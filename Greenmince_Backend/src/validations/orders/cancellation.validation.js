import { z } from 'zod';

const uuid = z.string().uuid();
const businessDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const selection = z
  .object({
    lineId: uuid,
    quantity: z.number().int().safe().positive(),
    deliveryDates: z.array(businessDate).min(1).max(5).optional(),
  })
  .strict();
const selections = z.array(selection).min(1).max(100);

export const cancellationParamsSchema = z.object({ orderId: uuid }).strict();
export const customerCancellationPreviewSchema = z
  .object({ expectedOrderVersion: z.number().int().safe().min(0), selections })
  .strict()
  .superRefine((value, context) => {
    if (value.selections.some((item) => item.deliveryDates))
      context.addIssue({
        code: 'custom',
        path: ['selections'],
        message: 'Customer cancellation cannot select individual weekly dates.',
      });
  });
export const administratorCancellationPreviewSchema = z
  .object({
    expectedOrderVersion: z.number().int().safe().min(0),
    selections,
    reasonCode: z.literal('business_unable_to_fulfil'),
    note: z.string().trim().min(5).max(500),
  })
  .strict();
export const cancellationConfirmationSchema = z
  .object({
    confirmationId: uuid,
    confirmationToken: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/u),
  })
  .strict();
