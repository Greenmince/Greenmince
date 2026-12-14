import { describe, expect, it } from 'vitest';
import ComboOffer from '../../../src/models/ComboOffer.js';
import VariantCapacityLimit from '../../../src/models/VariantCapacityLimit.js';
import {
  comboCreateSchema,
  capacityCreateSchema,
  capacityUpdateSchema,
} from '../../../src/validations/combos/combos.validation.js';

const productA = '0123456789abcdef01234567';
const productB = '1123456789abcdef01234567';
const variantA = 'a1234567-89ab-4def-8123-456789abcdef';
const variantB = 'b1234567-89ab-4def-8123-456789abcdef';
const combo = {
  slug: 'lunch-pair',
  name: 'Lunch Pair',
  description: '',
  pricePaise: 50000,
  components: [
    { productId: productA, variantId: variantA, quantity: 2 },
    { productId: productB, variantId: variantB, quantity: 1 },
  ],
};

describe('combo and capacity configuration schemas', () => {
  it('accepts bounded independent-price combo drafts', () =>
    expect(comboCreateSchema.parse(combo)).toMatchObject({
      status: 'draft',
      available: true,
      pricePaise: 50000,
    }));
  it('rejects duplicate identities, invalid prices and aggregate component quantities above 100', () => {
    expect(
      comboCreateSchema.safeParse({
        ...combo,
        components: [combo.components[0], combo.components[0]],
      }).success,
    ).toBe(false);
    expect(comboCreateSchema.safeParse({ ...combo, pricePaise: 1.5 }).success).toBe(false);
    expect(
      comboCreateSchema.safeParse({
        ...combo,
        components: [
          { ...combo.components[0], quantity: 100 },
          { ...combo.components[1], quantity: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(comboCreateSchema.safeParse({ ...combo, unknown: true }).success).toBe(false);
  });
  it('validates positive integer date-specific limits and explicit disable state', () => {
    const input = {
      productId: productA,
      variantId: variantA,
      deliveryDate: '2026-05-11',
      maxQuantity: 100,
    };
    expect(capacityCreateSchema.safeParse(input).success).toBe(true);
    expect(capacityCreateSchema.safeParse({ ...input, maxQuantity: 1.2 }).success).toBe(false);
    expect(capacityCreateSchema.safeParse({ ...input, deliveryDate: '2026-02-30' }).success).toBe(
      false,
    );
    expect(capacityUpdateSchema.parse({ state: 'disabled' })).toEqual({ state: 'disabled' });
  });
  it('declares compound capacity identity and archived combo slug replacement indexes', () => {
    expect(VariantCapacityLimit.schema.indexes()).toContainEqual([
      { productId: 1, variantId: 1, deliveryDate: 1 },
      expect.objectContaining({ unique: true, name: 'capacity_variant_date_unique' }),
    ]);
    expect(ComboOffer.schema.indexes()).toContainEqual([
      { slug: 1 },
      expect.objectContaining({
        unique: true,
        name: 'combo_offer_live_slug_unique',
        partialFilterExpression: { archivedAt: null },
      }),
    ]);
  });
});
