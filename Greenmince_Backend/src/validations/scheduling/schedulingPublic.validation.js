import { z } from 'zod';
import { SCHEDULING_SLOTS } from '../../constants/scheduling.constants.js';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';
import { AppError } from '../../utils/AppError.js';

const date = z.string().refine(isBusinessDate, 'Must be a valid YYYY-MM-DD date.');
const objectId = z.string().regex(/^[a-f\d]{24}$/iu);
const uuid = z.string().uuid();

export const publicStatusQuerySchema = z.object({}).strict();
export const publicMenuQuerySchema = z.object({ deliveryDate: date.optional() }).strict();
export const publicAvailabilityParamsSchema = z
  .object({ productId: objectId, variantId: uuid })
  .strict();
export const publicAvailabilityQuerySchema = z
  .object({ deliveryDate: date.optional(), slot: z.enum(SCHEDULING_SLOTS).optional() })
  .strict();

export function validatePublicScheduling(schema, location = 'query') {
  return (request, _response, next) => {
    const source = location === 'params' ? request.params : request.query;
    const parsed = schema.safeParse(source);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path[0]))].filter(
        (field) => typeof field === 'string',
      );
      next(
        new AppError(
          `Invalid scheduling request${fields.length ? `: ${fields.join(', ')}` : ''}.`,
          400,
          'VALIDATION_ERROR',
        ),
      );
      return;
    }
    if (location === 'params') request.validatedParams = parsed.data;
    else request.validatedQuery = parsed.data;
    next();
  };
}
