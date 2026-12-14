import { z } from 'zod';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';

const objectId = z.string().regex(/^[0-9a-f]{24}$/iu);
const uuid = z.string().uuid();
const revision = z.string().regex(/^[a-f0-9]{64}$/u);
const quantity = z.number().int().safe().min(1).max(100);
const dailySelection = z
  .object({
    deliveryDate: z.string().refine(isBusinessDate),
    productId: objectId,
    variantId: uuid,
    commercialRevision: revision,
  })
  .strict();
const reviewedSelection = dailySelection.omit({ commercialRevision: true });

export const addDailyCartSchema = z
  .object({
    productId: objectId,
    variantId: uuid,
    slot: z.enum(['morning', 'noon', 'evening']),
    quantity,
    commercialRevision: revision,
  })
  .strict();

export const patchCartLineSchema = z
  .object({
    quantity: quantity.optional(),
    variantId: uuid.optional(),
    slot: z.enum(['morning', 'noon', 'evening']).optional(),
    commercialRevision: revision.optional(),
    selection: dailySelection.optional(),
    selections: z.array(dailySelection).length(5).optional(),
    packageRevision: revision.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0)
  .refine(
    (body) => !(body.selection && body.selections),
    'Use one weekly selection form at a time.',
  )
  .superRefine((body, context) => {
    if (body.selections && new Set(body.selections.map((item) => item.deliveryDate)).size !== 5)
      context.addIssue({
        code: 'custom',
        path: ['selections'],
        message: 'Five distinct delivery dates are required.',
      });
  });

export const cartLineParamsSchema = z.object({ lineId: uuid }).strict();
export const addWeeklyCartSchema = z
  .object({
    packageId: uuid,
    bookingSunday: z.string().refine(isBusinessDate),
    selections: z.array(dailySelection).length(5),
    quantity: z.number().int().safe().min(1).max(10),
    packageRevision: revision,
  })
  .strict()
  .superRefine(({ selections }, context) => {
    if (new Set(selections.map((item) => item.deliveryDate)).size !== 5)
      context.addIssue({
        code: 'custom',
        path: ['selections'],
        message: 'Five distinct delivery dates are required.',
      });
  });
export const weeklyReviewSchema = z
  .object({
    packageId: uuid,
    bookingSunday: z.string().refine(isBusinessDate),
    selections: z.array(reviewedSelection).length(5),
  })
  .strict()
  .superRefine(({ selections }, context) => {
    if (new Set(selections.map((item) => item.deliveryDate)).size !== 5)
      context.addIssue({
        code: 'custom',
        path: ['selections'],
        message: 'Five distinct delivery dates are required.',
      });
  });
export const addComboCartSchema = z
  .object({
    comboId: uuid,
    slot: z.enum(['morning', 'noon', 'evening']),
    quantity: z.number().int().safe().min(1).max(10),
    commercialRevision: revision,
  })
  .strict();
export const comboReviewSchema = z
  .object({
    comboId: uuid,
    slot: z.enum(['morning', 'noon', 'evening']),
  })
  .strict();

const lineIds = z
  .array(uuid)
  .min(1)
  .max(100)
  .refine((values) => new Set(values).size === values.length);
export const cartActivitySchema = z.object({}).strict();
export const commercialReviewSchema = z.object({ lineIds }).strict();
export const commercialAcknowledgmentSchema = z
  .object({
    acknowledgments: z
      .array(z.object({ lineId: uuid, revision }).strict())
      .min(1)
      .max(100)
      .refine((values) => new Set(values.map((item) => item.lineId)).size === values.length),
  })
  .strict();
export const reschedulePreviewSchema = z
  .object({
    selections: z
      .array(z.object({ lineId: uuid, slot: z.enum(['morning', 'noon', 'evening']) }).strict())
      .min(1)
      .max(100)
      .refine((values) => new Set(values.map((item) => item.lineId)).size === values.length),
  })
  .strict();
export const rescheduleConfirmationSchema = z
  .object({
    selections: z
      .array(
        z
          .object({
            lineId: uuid,
            targetDate: z.string().refine(isBusinessDate),
            slot: z.enum(['morning', 'noon', 'evening']),
            commercialRevision: revision,
            reviewRevision: revision,
          })
          .strict(),
      )
      .min(1)
      .max(100)
      .refine((values) => new Set(values.map((item) => item.lineId)).size === values.length),
  })
  .strict();
export const cartAddressSelectionSchema = z.object({ addressId: uuid }).strict();
export const deliveryChargeAcknowledgmentSchema = z.object({ revision }).strict();
