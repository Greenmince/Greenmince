import { z } from 'zod';
import { MEAL_PERIODS, WEEKLY_PACKAGE_LIMITS } from '../../constants/scheduling.constants.js';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';
import { AppError } from '../../utils/AppError.js';

const packageId = z.string().uuid();
const objectId = z.string().regex(/^[a-f\d]{24}$/iu);
const mealPeriod = z.enum(MEAL_PERIODS);
const configuration = {
  name: z.string().trim().min(1).max(WEEKLY_PACKAGE_LIMITS.name),
  description: z.string().trim().max(WEEKLY_PACKAGE_LIMITS.description),
  pricePaise: z.number().int().min(1).max(WEEKLY_PACKAGE_LIMITS.pricePaise),
  status: z.enum(['draft', 'active', 'archived']),
  available: z.boolean(),
};
export const packageIdParamsSchema = z.object({ packageId }).strict();
export const packageCreateSchema = z
  .object({
    mealPeriod,
    name: configuration.name,
    description: configuration.description.optional().default(''),
    pricePaise: configuration.pricePaise,
  })
  .strict();
export const packageUpdateSchema = z
  .object(
    Object.fromEntries(
      Object.entries(configuration).map(([key, schema]) => [key, schema.optional()]),
    ),
  )
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one update is required.');
export const packageListQuerySchema = z.object({}).strict();
const selection = z
  .object({
    deliveryDate: z.string().refine(isBusinessDate),
    productId: objectId,
    variantId: z.string().uuid(),
  })
  .strict();
export const packageEligibilitySchema = z
  .object({
    bookingSunday: z.string().refine(isBusinessDate),
    selections: z.array(selection).length(5),
  })
  .strict()
  .superRefine(({ selections }, context) => {
    if (new Set(selections.map((item) => item.deliveryDate)).size !== 5)
      context.addIssue({
        code: 'custom',
        path: ['selections'],
        message: 'Five unique delivery dates are required.',
      });
  });

export function validateWeeklyPackage(schema, location = 'body') {
  return (request, _response, next) => {
    const source =
      location === 'params' ? request.params : location === 'query' ? request.query : request.body;
    const parsed = schema.safeParse(source);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path[0]))].filter(
        (value) => typeof value === 'string',
      );
      next(
        new AppError(
          `Invalid weekly package request${fields.length ? `: ${fields.join(', ')}` : ''}.`,
          400,
          'VALIDATION_ERROR',
        ),
      );
      return;
    }
    if (location === 'params') request.validatedParams = parsed.data;
    else if (location === 'query') request.validatedQuery = parsed.data;
    else request.validatedBody = parsed.data;
    next();
  };
}
