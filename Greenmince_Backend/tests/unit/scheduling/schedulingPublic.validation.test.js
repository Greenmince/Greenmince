import { describe, expect, it } from 'vitest';
import {
  publicAvailabilityParamsSchema,
  publicAvailabilityQuerySchema,
  publicMenuQuerySchema,
  publicStatusQuerySchema,
} from '../../../src/validations/scheduling/schedulingPublic.validation.js';

describe('public scheduling request validation', () => {
  it('accepts only strict next-day menu query shapes and valid Gregorian dates', () => {
    expect(publicStatusQuerySchema.safeParse({}).success).toBe(true);
    expect(publicStatusQuerySchema.safeParse({ now: 'customer-controlled' }).success).toBe(false);
    expect(publicMenuQuerySchema.safeParse({ deliveryDate: '2028-02-29' }).success).toBe(true);
    expect(publicMenuQuerySchema.safeParse({ deliveryDate: '2028-02-30' }).success).toBe(false);
    expect(publicMenuQuerySchema.safeParse({ page: '1' }).success).toBe(false);
  });

  it('bounds availability identity to one product and variant with an optional supported slot', () => {
    expect(
      publicAvailabilityParamsSchema.safeParse({
        productId: '507f1f77bcf86cd799439011',
        variantId: 'a2ddf4ef-132c-4b93-95fc-5a599d7ca710',
      }).success,
    ).toBe(true);
    expect(
      publicAvailabilityQuerySchema.safeParse({ deliveryDate: '2028-02-29', slot: 'morning' })
        .success,
    ).toBe(true);
    expect(publicAvailabilityQuerySchema.safeParse({ slot: 'morning,noon' }).success).toBe(false);
    expect(publicAvailabilityQuerySchema.safeParse({ quantity: 500 }).success).toBe(false);
  });
});
