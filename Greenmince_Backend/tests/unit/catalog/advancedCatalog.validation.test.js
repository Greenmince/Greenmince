import { describe, expect, it } from 'vitest';
import {
  categoryCreateSchema,
  categoryListQuerySchema,
  ingredientListQuerySchema,
  categoryUpdateSchema,
} from '../../../src/validations/catalog/catalogMasters.validation.js';
import {
  productCreateSchema,
  productPublishSchema,
  productListQuerySchema,
  productUpdateSchema,
} from '../../../src/validations/catalog/catalogProducts.validation.js';

const rootId = '64a000000000000000000001';
const childId = '64a000000000000000000002';

describe('advanced catalog request validation', () => {
  it('treats cleared category, ingredient, and product searches as omitted', () => {
    for (const schema of [
      categoryListQuerySchema,
      ingredientListQuerySchema,
      productListQuerySchema,
    ]) {
      expect(schema.safeParse({ search: '' })).toMatchObject({ success: true, data: {} });
      expect(schema.safeParse({ search: '   ', page: '1' })).toMatchObject({
        success: true,
        data: { page: 1 },
      });
      expect(schema.safeParse({ search: '  carrot  ' })).toMatchObject({
        success: true,
        data: { search: 'carrot' },
      });
      expect(schema.safeParse({ search: 'x'.repeat(81) }).success).toBe(false);
    }
  });

  it('accepts bounded hierarchy, visibility, presentation, and asset metadata', () => {
    expect(
      categoryCreateSchema.safeParse({
        name: 'Breakfast',
        status: 'active',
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

  it('accepts the exact active and visible category payload reported by the owner', () => {
    const input = {
      name: 'cut fruits',
      description: 'cut fruits',
      status: 'active',
      customerVisible: true,
      parentId: null,
      displayOrder: 0,
      presentationStyle: 'regular',
      promotionalLabel: '',
      featured: false,
      orderAcceptanceEnabled: true,
    };
    expect(categoryCreateSchema.safeParse(input).success).toBe(true);
    expect(categoryCreateSchema.safeParse({ name: 'cut fruits' }).success).toBe(true);
    expect(
      categoryCreateSchema.safeParse({ name: 'cut fruits', description: 'cut fruits' }).success,
    ).toBe(true);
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

  it('requires explicit dietary and allergen assessments plus composed variants for publication', () => {
    const base = {
      name: 'Cut carrot',
      categoryId: rootId,
      type: 'prepared_ingredient',
      dietaryClassification: 'vegan',
      allergenInformation: { status: 'declared', items: [] },
      variants: [
        {
          name: '250 g',
          amount: '250',
          unit: 'g',
          pricePaise: 3500,
          composition: [{ ingredientId: childId, amount: '250', unit: 'g' }],
        },
      ],
    };
    expect(productPublishSchema.safeParse(base).success).toBe(true);
    expect(
      productPublishSchema.safeParse({
        ...base,
        dietaryClassification: 'unknown',
        allergenInformation: { status: 'unknown', items: [] },
      }).success,
    ).toBe(false);
    expect(
      productPublishSchema.safeParse({
        ...base,
        variants: [{ ...base.variants[0], composition: [] }],
      }).success,
    ).toBe(false);
  });

  it('accepts an incomplete product draft without optional image or variant data, while rejecting it for publication', () => {
    const draft = {
      name: 'Cut Carrot',
      categoryId: rootId,
      type: 'prepared_ingredient',
      dietaryClassification: 'unknown',
      allergenInformation: { status: 'unknown', items: [] },
    };
    expect(productCreateSchema.safeParse(draft).success).toBe(true);
    expect(productPublishSchema.safeParse(draft).success).toBe(false);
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
