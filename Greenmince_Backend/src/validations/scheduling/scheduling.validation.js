import { z } from 'zod';
import {
  MEAL_PERIODS,
  SCHEDULING_LIMITS,
  SCHEDULING_SLOTS,
} from '../../constants/scheduling.constants.js';
import {
  addBusinessDays,
  getBusinessWeekday,
  isBusinessDate,
} from '../../utils/scheduling/businessTime.js';
import { AppError } from '../../utils/AppError.js';

const oid = z.string().regex(/^[a-f\d]{24}$/iu);
const uuid = z.string().uuid();
const date = z.string().refine(isBusinessDate, 'Must be a valid YYYY-MM-DD date.');
const mealPeriod = z.enum(MEAL_PERIODS);
const page = z
  .string()
  .regex(/^[1-9]\d{0,5}$/u)
  .transform(Number)
  .pipe(z.number().int().max(SCHEDULING_LIMITS.page))
  .optional();
const pageSize = z
  .string()
  .regex(/^[1-9]\d{0,2}$/u)
  .transform(Number)
  .pipe(z.number().int().max(SCHEDULING_LIMITS.pageSize))
  .optional();
const offering = z
  .object({ productId: oid, variantId: uuid, displayOrder: z.number().int().min(0).max(1000) })
  .strict();
const offerings = z.array(offering).max(SCHEDULING_LIMITS.offeringsPerMenu);
const customerMessage = z
  .string()
  .trim()
  .min(1)
  .max(SCHEDULING_LIMITS.customerMessageLength)
  .nullable()
  .optional();
const reason = z.string().trim().min(3).max(SCHEDULING_LIMITS.reasonLength);

export const menuCreateSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('recurring'),
      weekday: z.number().int().min(0).max(6),
      mealPeriod,
      offerings,
      customerMessage,
    })
    .strict(),
  z
    .object({ kind: z.literal('date'), deliveryDate: date, mealPeriod, offerings, customerMessage })
    .strict(),
]);
export const menuUpdateSchema = z
  .object({ offerings: offerings.optional(), customerMessage })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required.');
export const menuWithdrawSchema = z.object({ reason }).strict();
export const menuIdParamsSchema = z.object({ menuId: oid }).strict();
export const controlIdParamsSchema = z.object({ controlId: oid }).strict();

const dateRangeFields = {
  fromDate: date.optional(),
  toDate: date.optional(),
  page,
  limit: pageSize,
};
export const menuListQuerySchema = z
  .object({
    ...dateRangeFields,
    kind: z.enum(['recurring', 'date']).optional(),
    mealPeriod: mealPeriod.optional(),
    status: z.enum(['draft', 'published', 'withdrawn', 'superseded']).optional(),
    weekday: z.enum(['0', '1', '2', '3', '4', '5', '6']).transform(Number).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (Boolean(value.fromDate) !== Boolean(value.toDate))
      context.addIssue({
        code: 'custom',
        path: ['toDate'],
        message: 'fromDate and toDate must be supplied together.',
      });
    if (value.fromDate && value.toDate) {
      if (value.toDate < value.fromDate)
        context.addIssue({
          code: 'custom',
          path: ['toDate'],
          message: 'toDate must not precede fromDate.',
        });
      if (addBusinessDays(value.fromDate, SCHEDULING_LIMITS.dateMenuRangeDays) <= value.toDate)
        context.addIssue({
          code: 'custom',
          path: ['toDate'],
          message: 'Menu list ranges may span at most 31 calendar dates.',
        });
    }
  });
export const effectiveMenuQuerySchema = z.object({ deliveryDate: date, mealPeriod }).strict();
export const operationalQuerySchema = z.object({ deliveryDate: date }).strict();
export const controlListQuerySchema = z
  .object({
    deliveryDate: date.optional(),
    scope: z
      .enum([
        'kitchen',
        'new_orders',
        'meal_period',
        'delivery_date',
        'meals_date',
        'meal_date',
        'regular_date',
        'delivery_slot',
        'date_category',
        'date_product',
        'date_variant',
        'weekend_exception',
      ])
      .optional(),
    active: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    page,
    limit: pageSize,
  })
  .strict();

const closedReasonRefine = (value, context) => {
  const closes =
    value.kitchenOperating === false ||
    value.newOrderAcceptance === false ||
    Object.values(value.mealPeriodAcceptance ?? {}).includes(false);
  if (closes && !value.reason)
    context.addIssue({
      code: 'custom',
      path: ['reason'],
      message: 'A reason is required for manual closures.',
    });
  if (!closes && value.reason)
    context.addIssue({
      code: 'custom',
      path: ['reason'],
      message: 'Reason is accepted only with a closure.',
    });
};
export const globalControlsSchema = z
  .object({
    kitchenOperating: z.boolean().optional(),
    newOrderAcceptance: z.boolean().optional(),
    mealPeriodAcceptance: z
      .object({
        breakfast: z.boolean().optional(),
        lunch: z.boolean().optional(),
        dinner: z.boolean().optional(),
      })
      .strict()
      .optional(),
    reason: reason.optional(),
    customerMessage,
  })
  .strict()
  .refine(
    (value) =>
      value.kitchenOperating !== undefined ||
      value.newOrderAcceptance !== undefined ||
      Object.keys(value.mealPeriodAcceptance ?? {}).length > 0,
    'At least one control is required.',
  )
  .superRefine(closedReasonRefine);

const commonRestriction = {
  deliveryDate: date,
  open: z.boolean().optional(),
  reason: reason.optional(),
  customerMessage,
};
export const restrictionCreateSchema = z
  .discriminatedUnion('scope', [
    z.object({ scope: z.literal('delivery_date'), ...commonRestriction }).strict(),
    z.object({ scope: z.literal('meals_date'), ...commonRestriction }).strict(),
    z.object({ scope: z.literal('regular_date'), ...commonRestriction }).strict(),
    z.object({ scope: z.literal('meal_date'), ...commonRestriction, mealPeriod }).strict(),
    z
      .object({
        scope: z.literal('delivery_slot'),
        ...commonRestriction,
        slot: z.enum(SCHEDULING_SLOTS),
      })
      .strict(),
    z.object({ scope: z.literal('date_category'), ...commonRestriction, targetId: oid }).strict(),
    z.object({ scope: z.literal('date_product'), ...commonRestriction, targetId: oid }).strict(),
    z.object({ scope: z.literal('date_variant'), ...commonRestriction, targetId: uuid }).strict(),
    z
      .object({
        scope: z.literal('weekend_exception'),
        deliveryDate: date,
        mealPeriod,
        customerMessage,
      })
      .strict()
      .superRefine((value, context) => {
        if (![0, 6].includes(getBusinessWeekday(value.deliveryDate)))
          context.addIssue({
            code: 'custom',
            path: ['deliveryDate'],
            message: 'Weekend exceptions must target Saturday or Sunday.',
          });
      }),
  ])
  .superRefine((value, context) => {
    if (value.scope !== 'weekend_exception' && value.open !== true && !value.reason)
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'A reason is required for manual closures.',
      });
    if (value.scope !== 'weekend_exception' && value.open === true && value.reason)
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'Reason is accepted only with a closure.',
      });
  });
export const controlUpdateSchema = z
  .object({
    open: z.boolean().optional(),
    active: z.boolean().optional(),
    reason: reason.optional(),
    customerMessage,
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required.')
  .superRefine((value, context) => {
    if ((value.open === false || value.active === false) && !value.reason)
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'A reason is required for closures or revocation.',
      });
    if (value.reason && value.open !== false && value.active !== false)
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'Reason is accepted only for closure or revocation.',
      });
  });
export const weekendExceptionUpdateSchema = z
  .object({ active: z.boolean(), reason: reason.optional(), customerMessage })
  .strict()
  .superRefine((value, context) => {
    if (!value.active && !value.reason)
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'A reason is required to revoke an exception.',
      });
    if (value.active && value.reason)
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'Reason is accepted only when revoking an exception.',
      });
  });
export const weekendExceptionCreateSchema = z
  .object({ deliveryDate: date, mealPeriod, customerMessage })
  .strict()
  .superRefine((value, context) => {
    if (![0, 6].includes(getBusinessWeekday(value.deliveryDate)))
      context.addIssue({
        code: 'custom',
        path: ['deliveryDate'],
        message: 'Weekend exceptions must target Saturday or Sunday.',
      });
  });

export function validateScheduling(schema, location = 'body') {
  return (request, _response, next) => {
    const source =
      location === 'params'
        ? request.params
        : location === 'query'
          ? request.query
          : (request.body ?? {});
    const parsed = schema.safeParse(source);
    if (!parsed.success) {
      const fields = [
        ...new Set(
          parsed.error.issues
            .map((issue) => issue.path[0])
            .filter((item) => typeof item === 'string'),
        ),
      ];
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
    else if (location === 'query') request.validatedQuery = parsed.data;
    else request.validatedBody = parsed.data;
    next();
  };
}

export function requireSchedulingIfMatch(request, _response, next) {
  const value = request.get('If-Match');
  const match = typeof value === 'string' ? /^"(0|[1-9]\d{0,15})"$/u.exec(value) : null;
  if (!match) {
    next(
      new AppError(
        value === undefined ? 'If-Match is required.' : 'If-Match must be a strong quoted version.',
        value === undefined ? 428 : 400,
        value === undefined ? 'PRECONDITION_REQUIRED' : 'INVALID_PRECONDITION',
      ),
    );
    return;
  }
  request.expectedVersion = Number(match[1]);
  next();
}
