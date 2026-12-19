import { z } from 'zod';
import { ORDER_SLOTS } from '../../constants/order.constants.js';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine(isBusinessDate);

const commonFields = {
  from: date.optional(),
  to: date.optional(),
  slot: z.enum(ORDER_SLOTS).optional(),
  dietaryClassification: z
    .enum(['vegetarian', 'non_vegetarian', 'egg', 'unknown', 'vegan'])
    .optional(),
  productId: z
    .string()
    .regex(/^[a-f\d]{24}$/iu)
    .optional(),
  variantId: z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase())
    .optional(),
  ingredientId: z
    .string()
    .regex(/^[a-f\d]{24}$/iu)
    .transform((value) => value.toLowerCase())
    .optional(),
  limit: z.coerce.number().int().safe().min(1).max(100).default(20),
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,1024}$/u)
    .optional(),
};

function withKitchenQueryRules(schema) {
  return schema
    .strict()
    .refine((value) => Boolean(value.from) === Boolean(value.to), {
      message: 'Provide both inclusive delivery date bounds.',
      path: ['to'],
    })
    .refine((value) => !value.from || value.to >= value.from, {
      message: 'Delivery range end must not precede its start.',
      path: ['to'],
    })
    .refine(
      (value) =>
        !value.from ||
        (Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / 86_400_000 <
          31,
      { message: 'Delivery range cannot exceed 31 inclusive calendar days.', path: ['to'] },
    )
    .refine((value) => !value.variantId || Boolean(value.productId), {
      message: 'variantId requires productId.',
      path: ['variantId'],
    });
}

export const adminKitchenProductionQuerySchema = withKitchenQueryRules(
  z.object(
    Object.fromEntries(Object.entries(commonFields).filter(([key]) => key !== 'ingredientId')),
  ),
);
export const adminKitchenIngredientsQuerySchema = withKitchenQueryRules(z.object(commonFields));
