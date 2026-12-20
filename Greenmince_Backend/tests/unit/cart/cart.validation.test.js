import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addDailyCartSchema,
  patchCartLineSchema,
} from '../../../src/validations/cart/cart.validation.js';
import Cart from '../../../src/models/Cart.js';
import { createCartService } from '../../../src/modules/cart/cart.service.js';

describe('cart request validation', () => {
  it('accepts explicit product, variant, slot, integer quantity and commercial revision', () => {
    expect(
      addDailyCartSchema.safeParse({
        productId: '507f1f77bcf86cd799439011',
        variantId: '26b9a913-3d18-467f-9ddc-4b94d5a950b1',
        slot: 'noon',
        quantity: 2,
        commercialRevision: 'a'.repeat(64),
      }).success,
    ).toBe(true);
  });

  it.each([0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1, '2'])(
    'rejects unsafe quantity %s',
    (quantity) => {
      expect(
        addDailyCartSchema.safeParse({
          productId: '507f1f77bcf86cd799439011',
          variantId: '26b9a913-3d18-467f-9ddc-4b94d5a950b1',
          slot: 'noon',
          quantity,
          commercialRevision: 'a'.repeat(64),
        }).success,
      ).toBe(false);
    },
  );

  it('rejects unknown client authority fields and empty quantity edits', () => {
    expect(addDailyCartSchema.safeParse({ customerId: 'forged' }).success).toBe(false);
    expect(patchCartLineSchema.safeParse({ pricePaise: 1 }).success).toBe(false);
    expect(patchCartLineSchema.safeParse({}).success).toBe(false);
  });
});

describe('cart persistence bounds and version tags', () => {
  afterEach(() => vi.restoreAllMocks());

  it('requires unique line identities and rejects more than 100 lines', async () => {
    const base = {
      customerId: '507f1f77bcf86cd799439011',
      expiresAt: new Date(Date.now() + 1000),
      lines: [],
    };
    const doc = new Cart({
      ...base,
      lines: Array.from({ length: 101 }, (_, index) => ({
        lineId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        type: 'daily',
        productId: '507f1f77bcf86cd799439011',
        variantId: '26b9a913-3d18-467f-9ddc-4b94d5a950b1',
        deliveryDate: '2026-12-15',
        slot: 'noon',
        quantity: 1,
        acknowledgedAt: new Date(),
        commercial: {
          name: 'Item',
          variantName: 'Pack',
          pricePaise: 100,
          quantityAmount: 1,
          quantityUnit: 'each',
          dietaryClassification: 'vegetarian',
          allergenStatus: 'unknown',
          revision: 'a'.repeat(64),
        },
      })),
    });
    await expect(doc.validate()).rejects.toThrow();
  });

  it('parses generation-bound ETags and rejects version-only tags', () => {
    const service = createCartService();
    expect(service.parseVersion('"absent:1797264000000"')).toEqual({
      cartId: 'absent',
      version: 0,
      issuedAt: 1797264000000,
    });
    expect(service.parseVersion('"26b9a913-3d18-467f-9ddc-4b94d5a950b1:4"')).toEqual({
      cartId: '26b9a913-3d18-467f-9ddc-4b94d5a950b1',
      version: 4,
    });
    expect(service.parseVersion('"4"')).toBeNull();
  });

  it('treats an expired cart as empty without extending or mutating its generation', async () => {
    const now = new Date('2026-12-20T10:00:00.000Z');
    const customerId = '507f1f77bcf86cd799439011';
    const expired = {
      customerId,
      cartId: '26b9a913-3d18-467f-9ddc-4b94d5a950b1',
      __v: 7,
      expiresAt: new Date(now.getTime() - 1),
      lines: [],
    };
    const findOne = vi.spyOn(Cart, 'findOne').mockResolvedValue(expired);
    const updateOne = vi.spyOn(Cart.collection, 'updateOne');
    const service = createCartService({
      clock: () => now,
      schedulingService: { getStatus: async () => ({ warnings: [] }) },
      addressesService: {
        list: async () => ({ addresses: [], defaultAddressId: null, version: 0 }),
      },
    });

    const result = await service.get(customerId, { explicitActivity: true });

    expect(result).toMatchObject({
      cartId: expired.cartId,
      version: 7,
      expired: true,
      lines: [],
      capacityReserved: false,
      purchaseAcceptanceGuaranteed: false,
    });
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(updateOne).not.toHaveBeenCalled();
  });
});
