import { describe, expect, it } from 'vitest';
import {
  categoryCreateSchema,
  categoryUpdateSchema,
} from '../../../src/validations/catalog/catalogMasters.validation.js';
import {
  productCreateSchema,
  productUpdateSchema,
} from '../../../src/validations/catalog/catalogProducts.validation.js';

const rootId = '64a000000000000000000001';
const childId = '64a000000000000000000002';

describe('advanced catalog request validation', () => {
  it('accepts bounded hierarchy, visibility, presentation, and asset metadata', () => {
    expect(
      categoryCreateSchema.safeParse({
        name: 'Breakfast',
        parentId: rootId,
        presentationStyle: 'kids',
        customerVisible: true,
        orderAcceptanceEnabled: true,
        featured: true,
        image: { assetId: 'catalog/breakfast', altText: 'Breakfast', format: 'webp' },
      }).success,
    ).toBe(true);
    expect(categoryUpdateSchema.safeParse({ customerVisible: false }).success).toBe(true);
    expect(
      categoryCreateSchema.safeParse({
        name: 'Remote image',
        image: { assetId: 'https://evil.test/a' },
      }).success,
    ).toBe(false);
    expect(categoryCreateSchema.safeParse({ name: 'Injected', css: 'body{}' }).success).toBe(false);
  });

  it('requires a closure reason and rejects unsupported presentation styles', () => {
    expect(categoryUpdateSchema.safeParse({ orderAcceptanceEnabled: false }).success).toBe(false);
    expect(
      categoryUpdateSchema.safeParse({
        orderAcceptanceEnabled: false,
        orderClosureReason: 'Kitchen maintenance',
      }).success,
    ).toBe(true);
    expect(
      categoryCreateSchema.safeParse({ name: 'Custom', presentationStyle: 'script' }).success,
    ).toBe(false);
  });

  it('accepts supported product policy, slot, dietary and placement values', () => {
    expect(
      productCreateSchema.safeParse({
        name: 'Egg salad',
        categoryId: rootId,
        promotionalCategoryIds: [childId],
        type: 'ready_to_eat',
        dietaryClassification: 'egg',
        orderingPolicy: 'breakfast',
        allowedDeliverySlots: ['morning'],
        orderAcceptanceEnabled: false,
        orderClosureReason: 'Preparation paused',
        featured: true,
        merchandisingTags: ['kids-zone'],
        images: [{ assetId: 'products/egg-salad', format: 'webp' }],
      }).success,
    ).toBe(true);
  });

  it('rejects duplicate/redundant placements, incompatible slots, and invalid closure state', () => {
    const base = { name: 'Breakfast bowl', categoryId: rootId, type: 'meal' };
    expect(
      productCreateSchema.safeParse({ ...base, promotionalCategoryIds: [childId, childId] })
        .success,
    ).toBe(false);
    expect(
      productCreateSchema.safeParse({ ...base, promotionalCategoryIds: [rootId] }).success,
    ).toBe(false);
    expect(
      productCreateSchema.safeParse({
        ...base,
        orderingPolicy: 'lunch',
        allowedDeliverySlots: ['morning'],
      }).success,
    ).toBe(false);
    expect(productCreateSchema.safeParse({ ...base, orderAcceptanceEnabled: false }).success).toBe(
      false,
    );
    expect(
      productUpdateSchema.safeParse({ orderingPolicy: 'regular', allowedDeliverySlots: [] })
        .success,
    ).toBe(false);
  });
});
