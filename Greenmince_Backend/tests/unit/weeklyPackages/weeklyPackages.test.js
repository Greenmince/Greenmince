import { describe, expect, it } from 'vitest';
import WeeklyMealPackage from '../../../src/models/WeeklyMealPackage.js';
import {
  packageCreateSchema,
  packageEligibilitySchema,
  packageUpdateSchema,
} from '../../../src/validations/weeklyPackages/weeklyPackages.validation.js';

describe('weekly meal package persistence and request contracts', () => {
  it('declares one stable definition per period and starts safely in draft', () => {
    expect(WeeklyMealPackage.collection.collectionName).toBe('weeklyMealPackages');
    const indexes = WeeklyMealPackage.schema.indexes();
    expect(indexes.some(([keys, options]) => keys.mealPeriod === 1 && options.unique)).toBe(true);
    const doc = new WeeklyMealPackage({
      mealPeriod: 'breakfast',
      name: 'Breakfast plan',
      pricePaise: 35000,
      createdBy: '000000000000000000000001',
      updatedBy: '000000000000000000000001',
    });
    expect(doc.status).toBe('draft');
    expect(doc.packageId).toMatch(/^[0-9a-f-]{36}$/iu);
  });

  it('validates independent integer paise and rejects unknown package fields', () => {
    expect(
      packageCreateSchema.safeParse({ mealPeriod: 'lunch', name: 'Lunch plan', pricePaise: 35000 })
        .success,
    ).toBe(true);
    expect(
      packageCreateSchema.safeParse({
        mealPeriod: 'lunch',
        name: 'Lunch plan',
        pricePaise: 35000,
        dailyPrice: 1,
      }).success,
    ).toBe(false);
    expect(
      packageCreateSchema.safeParse({ mealPeriod: 'lunch', name: 'Lunch plan', pricePaise: 1.5 })
        .success,
    ).toBe(false);
    expect(packageUpdateSchema.safeParse({ pricePaise: 100 }).success).toBe(true);
  });

  it('requires five unique date-specific product and variant selections', () => {
    const rows = ['11', '12', '13', '14', '15'].map((day) => ({
      deliveryDate: `2026-05-${day}`,
      productId: '507f1f77bcf86cd799439011',
      variantId: 'c0a8012e-8f4b-4ca4-8a01-2a509a3d1166',
    }));
    expect(
      packageEligibilitySchema.safeParse({ bookingSunday: '2026-05-10', selections: rows }).success,
    ).toBe(true);
    expect(
      packageEligibilitySchema.safeParse({
        bookingSunday: '2026-05-10',
        selections: [...rows.slice(0, 4), rows[0]],
      }).success,
    ).toBe(false);
    expect(
      packageEligibilitySchema.safeParse({
        bookingSunday: '2026-05-10',
        pricePaise: 1,
        selections: rows,
      }).success,
    ).toBe(false);
  });
});
