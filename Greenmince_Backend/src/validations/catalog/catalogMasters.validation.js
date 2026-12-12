import { z } from 'zod';
import { CATALOG_LIMITS, CATALOG_STATUS } from '../../constants/catalog.constants.js';
import { AppError } from '../../utils/AppError.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/iu);
const status = z.enum(Object.values(CATALOG_STATUS));
const boundedName = (max) => z.string().trim().min(1).max(max);
const optionalDescription = z.string().trim().max(CATALOG_LIMITS.description).optional();
const displayOrder = z.number().int().min(0).max(CATALOG_LIMITS.displayOrder).optional();

const pageNumber = z
  .string()
  .regex(/^[1-9]\d{0,8}$/u)
  .transform(Number)
  .pipe(z.number().int().max(CATALOG_LIMITS.page));
const pageSize = z
  .string()
  .regex(/^[1-9]\d{0,2}$/u)
  .transform(Number)
  .pipe(z.number().int().max(CATALOG_LIMITS.maxPageSize));
const booleanQuery = z.enum(['true', 'false']).transform((value) => value === 'true');
const queryBase = z.object({
  page: pageNumber.optional(),
  limit: pageSize.optional(),
  search: z.string().trim().min(1).max(CATALOG_LIMITS.search).optional(),
  status: status.optional(),
  includeArchived: booleanQuery.optional(),
  sort: z.enum(['displayOrder', 'name', 'createdAt']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
});

export const categoryCreateSchema = z
  .object({
    name: boundedName(CATALOG_LIMITS.categoryName),
    description: optionalDescription,
    displayOrder,
  })
  .strict();

export const categoryUpdateSchema = z
  .object({
    name: boundedName(CATALOG_LIMITS.categoryName).optional(),
    description: optionalDescription,
    displayOrder,
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one editable field is required.');

export const ingredientCreateSchema = z
  .object({
    name: boundedName(CATALOG_LIMITS.ingredientName),
    description: optionalDescription,
    dimension: z.enum(['mass', 'volume', 'count']),
  })
  .strict();

export const ingredientUpdateSchema = z
  .object({
    name: boundedName(CATALOG_LIMITS.ingredientName).optional(),
    description: optionalDescription,
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one editable field is required.');

export const categoryStatusSchema = z.object({ status }).strict();
export const ingredientStatusSchema = z.object({ status }).strict();
export const categoryListQuerySchema = queryBase.strict();
export const ingredientListQuerySchema = queryBase
  .extend({ sort: z.enum(['name', 'createdAt']).optional() })
  .strict();
export const resourceIdSchema = z.object({ categoryId: objectId }).strict();
export const ingredientIdSchema = z.object({ ingredientId: objectId }).strict();

export function requireIfMatch(request, _response, next) {
  const value = request.get('If-Match');
  if (value === undefined) {
    next(new AppError('If-Match is required for catalog mutations.', 428, 'PRECONDITION_REQUIRED'));
    return;
  }
  const match = /^"(0|[1-9]\d{0,15})"$/u.exec(value);
  if (!match || !Number.isSafeInteger(Number(match[1]))) {
    next(
      new AppError(
        'If-Match must be a strong quoted catalog version.',
        400,
        'INVALID_PRECONDITION',
      ),
    );
    return;
  }
  request.expectedVersion = Number(match[1]);
  next();
}

export function validateCatalog(schema, location = 'body') {
  return (request, _response, next) => {
    const source =
      location === 'params'
        ? request.params
        : location === 'query'
          ? request.query
          : (request.body ?? {});
    const result = schema.safeParse(source);
    if (!result.success) {
      const fields = [
        ...new Set(
          result.error.issues
            .map((issue) => issue.path[0])
            .filter((field) => typeof field === 'string'),
        ),
      ];
      next(
        new AppError(
          `Invalid catalog request${fields.length ? `: ${fields.join(', ')}` : ''}.`,
          400,
          'VALIDATION_ERROR',
        ),
      );
      return;
    }
    if (location === 'params') request.validatedParams = result.data;
    else if (location === 'query') request.validatedQuery = result.data;
    else request.validatedBody = result.data;
    next();
  };
}
