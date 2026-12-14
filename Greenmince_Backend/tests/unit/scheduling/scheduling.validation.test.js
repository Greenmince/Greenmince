import { describe, expect, it } from 'vitest';
import {
  globalControlsSchema,
  menuCreateSchema,
  menuListQuerySchema,
  restrictionCreateSchema,
  weekendExceptionCreateSchema,
} from '../../../src/validations/scheduling/scheduling.validation.js';

const selection = {
  productId: '507f1f77bcf86cd799439011',
  variantId: 'a2ddf4ef-132c-4b93-95fc-5a599d7ca710',
  displayOrder: 0,
};

describe('strict scheduling administration request validation', () => {
  it('accepts recurring and date-specific draft shapes and rejects unsupported fields', () => {
    expect(
      menuCreateSchema.safeParse({
        kind: 'recurring',
        weekday: 1,
        mealPeriod: 'breakfast',
        offerings: [selection],
      }).success,
    ).toBe(true);
    expect(
      menuCreateSchema.safeParse({
        kind: 'date',
        deliveryDate: '2028-02-29',
        mealPeriod: 'lunch',
        offerings: [selection],
      }).success,
    ).toBe(true);
    expect(
      menuCreateSchema.safeParse({
        kind: 'date',
        deliveryDate: '2028-02-30',
        mealPeriod: 'lunch',
        offerings: [selection],
      }).success,
    ).toBe(false);
    expect(
      menuCreateSchema.safeParse({
        kind: 'date',
        deliveryDate: '2028-02-29',
        mealPeriod: 'lunch',
        offerings: [selection],
        pricePaise: 100,
      }).success,
    ).toBe(false);
  });

  it('requires closure reasons and rejects invalid scope combinations', () => {
    expect(globalControlsSchema.safeParse({ newOrderAcceptance: false }).success).toBe(false);
    expect(
      globalControlsSchema.safeParse({ newOrderAcceptance: false, reason: 'Planned closure' })
        .success,
    ).toBe(true);
    expect(
      restrictionCreateSchema.safeParse({
        scope: 'delivery_slot',
        deliveryDate: '2028-02-29',
        slot: 'noon',
        reason: 'Driver coverage',
      }).success,
    ).toBe(true);
    expect(
      restrictionCreateSchema.safeParse({
        scope: 'delivery_slot',
        deliveryDate: '2028-02-29',
        slot: 'overnight',
        reason: 'Driver coverage',
      }).success,
    ).toBe(false);
    expect(
      restrictionCreateSchema.safeParse({
        scope: 'date_product',
        deliveryDate: '2028-02-29',
        targetId: '507f1f77bcf86cd799439011',
        reason: 'Product closure',
      }).success,
    ).toBe(true);
  });

  it('isolates weekend exceptions to valid Saturday or Sunday dates and bounds menu list ranges', () => {
    expect(
      weekendExceptionCreateSchema.safeParse({ deliveryDate: '2028-01-01', mealPeriod: 'lunch' })
        .success,
    ).toBe(true);
    expect(
      weekendExceptionCreateSchema.safeParse({ deliveryDate: '2028-01-03', mealPeriod: 'lunch' })
        .success,
    ).toBe(false);
    expect(
      menuListQuerySchema.safeParse({ fromDate: '2028-01-01', toDate: '2028-01-31' }).success,
    ).toBe(true);
    expect(
      menuListQuerySchema.safeParse({ fromDate: '2028-01-01', toDate: '2028-02-02' }).success,
    ).toBe(false);
    expect(menuListQuerySchema.safeParse({ fromDate: '2028-01-01' }).success).toBe(false);
  });
});
