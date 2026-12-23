import { describe, expect, it } from 'vitest';
import {
  CATALOG_LIMITS,
  CANONICAL_UNIT_BY_DIMENSION,
  PRODUCT_TYPES,
} from '../../../src/constants/catalog.constants.js';
import Category from '../../../src/models/Category.js';
import Ingredient from '../../../src/models/Ingredient.js';
import Product from '../../../src/models/Product.js';
import {
  categoryCreateSchema,
  categoryUpdateSchema,
  ingredientCreateSchema,
  ingredientUpdateSchema,
  validateCatalog,
} from '../../../src/validations/catalog/catalogMasters.validation.js';
import {
  createCatalogSlug,
  normalizeCatalogName,
  parseExactBaseQuantity,
} from '../../../src/utils/catalog/catalogRules.js';

const objectId = '64a000000000000000000001';
const validProduct = () =>
  new Product({
    name: 'Meal',
    slug: 'meal',
    categoryId: objectId,
    type: 'meal',
    createdBy: objectId,
    updatedBy: objectId,
    variants: [
      {
        id: 'a2ddf4ef-132c-4b93-95fc-5a599d7ca710',
        name: 'Two servings',
        quantity: { amount: '2', unit: 'serving', baseQuantity: 2, baseUnit: 'serving' },
        pricePaise: 25000,
        composition: [{ ingredientId: objectId, quantityBaseUnits: 1000 }],
      },
    ],
  });

describe('catalog normalization and exact measurement rules', () => {
  it('normalizes Unicode names deterministically and creates stable slugs', () => {
    expect(normalizeCatalogName('  CAFE\u0301   Bowl ')).toBe('café bowl');
    expect(createCatalogSlug('  Café & Fruit Bowl ')).toBe('cafe-fruit-bowl');
    expect(createCatalogSlug('தமிழ்')).toBe('');
  });

  it.each([
    ['125', 'mg', 125, 'mg'],
    ['0.125', 'g', 125, 'mg'],
    ['1.25', 'kg', 1_250_000, 'mg'],
    ['0.25', 'L', 250_000, 'uL'],
    ['2', 'serving', 2, 'serving'],
  ])('converts %s %s exactly to base units', (amount, unit, baseQuantity, baseUnit) => {
    expect(parseExactBaseQuantity(amount, unit)).toMatchObject({ baseQuantity, baseUnit });
  });

  it.each(['0', '-1', '+1', '1e3', '1,2', '.5', '01', '1.0001', '1.0000'])(
    'rejects malformed or sub-base %s quantities',
    (amount) => {
      expect(parseExactBaseQuantity(amount, 'g')).toBeNull();
    },
  );

  it('rejects fractional count and serving values, unsupported units and operational overflow', () => {
    expect(parseExactBaseQuantity('1.5', 'each')).toBeNull();
    expect(parseExactBaseQuantity('1.5', 'serving')).toBeNull();
    expect(parseExactBaseQuantity('1', 'cup')).toBeNull();
    expect(parseExactBaseQuantity('100.001', 'kg')).toBeNull();
    expect(parseExactBaseQuantity('100.001', 'L')).toBeNull();
    expect(parseExactBaseQuantity('10001', 'each')).toBeNull();
    expect(parseExactBaseQuantity('101', 'serving')).toBeNull();
  });

  it('defines the approved canonical units and operational limits', () => {
    expect(CANONICAL_UNIT_BY_DIMENSION).toEqual({ mass: 'mg', volume: 'uL', count: 'each' });
    expect(PRODUCT_TYPES).toEqual([
      'meal',
      'ingredient_kit',
      'prepared_ingredient',
      'cut_fruit',
      'batter',
      'ready_to_eat',
    ]);
    expect(CATALOG_LIMITS).toMatchObject({
      variantsPerProduct: 50,
      compositionRowsPerVariant: 50,
      pricePaise: 10_000_000,
    });
  });
});

describe('catalog master request schemas', () => {
  it('allows an explicit initial status while rejecting slug, version, image and administrator mass assignment', () => {
    expect(categoryCreateSchema.safeParse({ name: 'Breakfast', status: 'active' }).success).toBe(
      true,
    );
    expect(categoryCreateSchema.safeParse({ name: 'Breakfast', slug: 'breakfast' }).success).toBe(
      false,
    );
    expect(categoryCreateSchema.safeParse({ name: 'Breakfast', createdBy: objectId }).success).toBe(
      false,
    );
    expect(
      ingredientCreateSchema.safeParse({ name: 'Onion', dimension: 'mass', baseUnit: 'kg' })
        .success,
    ).toBe(false);
    expect(categoryUpdateSchema.safeParse({ archivedAt: new Date() }).success).toBe(false);
    expect(ingredientUpdateSchema.safeParse({ dimension: 'volume' }).success).toBe(false);
  });

  it('reports strict unknown request fields instead of an unhelpful root-level validation error', () => {
    let captured;
    validateCatalog(categoryCreateSchema)(
      { body: { name: 'Cut-Fruits', status: 'active', extra: true } },
      {},
      (error) => {
        captured = error;
      },
    );
    expect(captured).toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid catalog request: extra.',
    });
  });

  it('passes the exact owner-reported category request through the route validation middleware', () => {
    const request = {
      body: {
        name: 'cut fruits',
        status: 'active',
        description: 'cut fruits',
        displayOrder: 0,
        customerVisible: true,
        featured: false,
        orderAcceptanceEnabled: true,
        parentId: null,
        presentationStyle: 'regular',
        promotionalLabel: '',
      },
    };
    let captured;
    validateCatalog(categoryCreateSchema)(request, {}, (error) => {
      captured = error;
    });
    expect(captured).toBeUndefined();
    expect(request.validatedBody).toEqual(request.body);
  });

  it('identifies an invalid status field in the safe route validation response', () => {
    let captured;
    validateCatalog(categoryCreateSchema)(
      { body: { name: 'cut fruits', status: 'enabled' } },
      {},
      (error) => {
        captured = error;
      },
    );
    expect(captured).toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid catalog request: status.',
    });
  });
});

describe('catalog mongoose model invariants', () => {
  it('normalizes category and ingredient names and derives no client-controlled status', async () => {
    const category = new Category({
      name: '  CAFE\u0301 Bowl ',
      slug: 'cafe-bowl',
      createdBy: objectId,
      updatedBy: objectId,
    });
    await category.validate();
    expect(category.normalizedName).toBe('café bowl');
    expect(category.status).toBe('inactive');

    const ingredient = new Ingredient({
      name: '  Red Onion ',
      dimension: 'mass',
      baseUnit: 'mg',
      createdBy: objectId,
      updatedBy: objectId,
    });
    await ingredient.validate();
    expect(ingredient.normalizedName).toBe('red onion');
    expect(ingredient.status).toBe('inactive');
  });

  it('rejects incompatible ingredient dimensions and base units', async () => {
    const ingredient = new Ingredient({
      name: 'Onion',
      dimension: 'volume',
      baseUnit: 'mg',
      createdBy: objectId,
      updatedBy: objectId,
    });
    await expect(ingredient.validate()).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('supports integer-paise prices and serving quantities without converting servings', async () => {
    const product = validProduct();
    await expect(product.validate()).resolves.toBeUndefined();
    expect(product.variants[0].quantity.baseUnit).toBe('serving');
    expect(product.variants[0].quantity.baseQuantity).toBe(2);
    product.variants[0].pricePaise = 0.5;
    await expect(product.validate()).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('rejects duplicate embedded variant IDs, SKUs and composition ingredient references', async () => {
    const product = validProduct();
    product.variants.push({ ...product.variants[0].toObject(), name: 'Duplicate' });
    await expect(product.validate()).rejects.toMatchObject({ name: 'ValidationError' });

    const skuProduct = validProduct();
    skuProduct.variants[0].sku = 'SKU-1';
    skuProduct.variants.push({
      ...skuProduct.variants[0].toObject(),
      id: 'a2ddf4ef-132c-4b93-95fc-5a599d7ca711',
    });
    await expect(skuProduct.validate()).rejects.toMatchObject({ name: 'ValidationError' });

    const duplicateIngredient = validProduct();
    duplicateIngredient.variants[0].composition.push({
      ingredientId: objectId,
      quantityBaseUnits: 2000,
    });
    await expect(duplicateIngredient.validate()).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('requires composition on active variants and at least one active variant on active products', async () => {
    const product = validProduct();
    product.variants[0].status = 'active';
    product.variants[0].composition = [];
    await expect(product.validate()).rejects.toMatchObject({ name: 'ValidationError' });

    const noVariants = validProduct();
    noVariants.status = 'active';
    noVariants.variants = [];
    await expect(noVariants.validate()).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('bounds embedded arrays and validates customer food information', async () => {
    const product = validProduct();
    product.images = Array.from({ length: 9 }, () => ({ assetId: 'asset-1' }));
    await expect(product.validate()).rejects.toMatchObject({ name: 'ValidationError' });

    const allergenProduct = validProduct();
    allergenProduct.allergenInformation = { status: 'not_declared', items: [] };
    await expect(allergenProduct.validate()).rejects.toMatchObject({ name: 'ValidationError' });
    expect(validProduct().allergenInformation.status).toBe('unknown');
    const contradictoryAllergens = validProduct();
    contradictoryAllergens.allergenInformation = { status: 'unknown', items: ['peanuts'] };
    await expect(contradictoryAllergens.validate()).rejects.toMatchObject({
      name: 'ValidationError',
    });

    const remoteImage = validProduct();
    remoteImage.images = [{ url: 'https://example.test/image.png' }];
    await expect(remoteImage.validate()).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('rejects excessive variant and composition arrays and protects immutable slugs', async () => {
    const tooManyVariants = validProduct();
    const baseVariant = tooManyVariants.variants[0].toObject();
    tooManyVariants.variants = Array.from(
      { length: CATALOG_LIMITS.variantsPerProduct + 1 },
      (_, index) => ({
        ...baseVariant,
        id: `a2ddf4ef-132c-4b93-95fc-5a599d7ca7${index.toString(16).padStart(2, '0')}`,
      }),
    );
    await expect(tooManyVariants.validate()).rejects.toMatchObject({ name: 'ValidationError' });

    const tooManyRows = validProduct();
    tooManyRows.variants[0].composition = Array.from(
      { length: CATALOG_LIMITS.compositionRowsPerVariant + 1 },
      (_, index) => ({
        ingredientId: `${String(index + 1).padStart(24, '0')}`,
        quantityBaseUnits: 1,
      }),
    );
    await expect(tooManyRows.validate()).rejects.toMatchObject({ name: 'ValidationError' });

    await expect(
      Category.findOneAndUpdate({ _id: objectId }, { $rename: { oldSlug: 'slug' } }),
    ).rejects.toThrow(/slug is immutable/u);
    await expect(
      Product.findOneAndUpdate({ _id: objectId }, { $set: { status: 'active' } }),
    ).rejects.toThrow(/validated document saves/u);
  });
});
