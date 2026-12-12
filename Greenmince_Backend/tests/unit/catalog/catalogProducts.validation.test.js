import { describe, expect, it } from 'vitest';
import {
  emptyQuerySchema,
  productCreateSchema,
  publicProductQuerySchema,
  variantCreateSchema,
  variantUpdateSchema,
} from '../../../src/validations/catalog/catalogProducts.validation.js';

const objectId = '64a000000000000000000001';

describe('catalog product request validation', () => {
  it('requires an allowlisted product contract and rejects lifecycle and image injection', () => {
    const input = { name: 'Fresh bowl', categoryId: objectId, type: 'meal' };
    expect(productCreateSchema.safeParse(input).success).toBe(true);
    expect(productCreateSchema.safeParse({ ...input, status: 'active' }).success).toBe(false);
    expect(productCreateSchema.safeParse({ ...input, slug: 'client-slug' }).success).toBe(false);
    expect(
      productCreateSchema.safeParse({ ...input, images: [{ url: 'https://example.test/x' }] })
        .success,
    ).toBe(false);
  });

  it('accepts partial variant edits while rejecting client IDs, lifecycle state and fractional servings at the service boundary', () => {
    expect(variantUpdateSchema.safeParse({ displayOrder: 4 }).success).toBe(true);
    expect(variantUpdateSchema.safeParse({ id: 'client-id', name: 'New name' }).success).toBe(
      false,
    );
    expect(
      variantCreateSchema.safeParse({
        name: 'Single',
        amount: '1',
        unit: 'serving',
        pricePaise: 100,
        status: 'active',
      }).success,
    ).toBe(false);
    expect(
      variantCreateSchema.safeParse({
        name: 'Single',
        amount: '1.5',
        unit: 'serving',
        pricePaise: 100,
      }).success,
    ).toBe(true);
  });

  it('rejects public query operators and unexpected category query parameters', () => {
    expect(
      publicProductQuerySchema.safeParse({ page: '1', limit: '20', search: 'fruit' }).success,
    ).toBe(true);
    expect(publicProductQuerySchema.safeParse({ $where: 'true' }).success).toBe(false);
    expect(publicProductQuerySchema.safeParse({ status: 'active' }).success).toBe(false);
    expect(emptyQuerySchema.safeParse({ page: '1' }).success).toBe(false);
  });
});
