import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  createAdminKitchenService,
  formatIngredientQuantity,
  itemCommitmentMap,
} from '../../../src/modules/orders/adminKitchen.service.js';
import { checkedMultiply } from '../../../src/modules/orders/orderCalculations.js';

describe('capacity source reconciliation', () => {
  it('accepts persisted allocation totals when they match fulfillment sources', () => {
    const fulfillment = {
      fulfillmentId: '00000000-0000-4000-8000-000000000001',
      orderId: '00000000-0000-4000-8000-000000000002',
      deliveryDate: '2026-12-21',
      items: [{ productId: 'p1', variantId: 'v1', quantity: 10 }],
    };
    const source = {
      fulfillmentId: fulfillment.fulfillmentId,
      quantity: 10,
      reservedQuantity: 0,
      consumedQuantity: 10,
      releasedQuantity: 0,
      committedQuantity: 0,
    };
    const allocation = {
      orderId: fulfillment.orderId,
      productId: 'p1',
      variantId: 'v1',
      deliveryDate: fulfillment.deliveryDate,
      demandQuantity: 10,
      reservedQuantity: 0,
      consumedQuantity: 10,
      releasedQuantity: 0,
      committedQuantity: 0,
      fulfillmentSources: [source],
    };
    expect(itemCommitmentMap([fulfillment], [allocation])).toBeInstanceOf(Map);
    expect(() =>
      itemCommitmentMap([fulfillment], [{ ...allocation, demandQuantity: undefined }]),
    ).toThrowError(expect.objectContaining({ code: 'KITCHEN_CAPACITY_INCONSISTENT' }));
  });

  it('rejects committed kitchen demand that exceeds its consumed source quantity', () => {
    const fulfillment = {
      fulfillmentId: '00000000-0000-4000-8000-000000000001',
      orderId: '00000000-0000-4000-8000-000000000002',
      deliveryDate: '2026-12-21',
      items: [{ productId: 'p1', variantId: 'v1', quantity: 2 }],
    };
    const allocation = {
      orderId: fulfillment.orderId,
      productId: 'p1',
      variantId: 'v1',
      deliveryDate: fulfillment.deliveryDate,
      demandQuantity: 2,
      reservedQuantity: 0,
      consumedQuantity: 2,
      releasedQuantity: 0,
      committedQuantity: 2,
      fulfillmentSources: [
        {
          fulfillmentId: fulfillment.fulfillmentId,
          quantity: 2,
          reservedQuantity: 0,
          consumedQuantity: 1,
          releasedQuantity: 1,
          committedQuantity: 2,
        },
      ],
    };

    expect(() => itemCommitmentMap([fulfillment], [allocation])).toThrowError(
      expect.objectContaining({ code: 'KITCHEN_CAPACITY_INCONSISTENT', statusCode: 409 }),
    );
  });
});

function serviceWithCandidateCount(count) {
  const query = {
    session: () => query,
    maxTimeMS: () => query,
    then: (resolve) => resolve(count),
  };
  const fulfillmentModel = {
    countDocuments: vi.fn(() => query),
    find: vi.fn(() => ({
      sort: () => ({
        session: () => ({
          maxTimeMS: () => ({
            lean: () => ({
              cursor: () => ({ [Symbol.asyncIterator]: async function* () {} }),
            }),
          }),
        }),
      }),
    })),
  };
  return createAdminKitchenService({
    transaction: (work) => work({}),
    fulfillmentModel,
    clock: () => new Date('2026-12-18T18:30:00.000Z'),
  });
}

describe('administrator kitchen production service bounds', () => {
  it('returns an empty, IST-dated report when no fulfillment candidates exist', async () => {
    const result = await serviceWithCandidateCount(0).production({ limit: 20 });
    expect(result).toMatchObject({
      deliveryFrom: '2026-12-19',
      deliveryTo: '2026-12-19',
      dateBasis: 'Asia/Kolkata business delivery date',
      groups: [],
      pagination: { limit: 20, hasMore: false, nextCursor: null },
    });
  });

  it('fails explicitly instead of returning a truncated report over the candidate bound', async () => {
    await expect(serviceWithCandidateCount(2001).production({ limit: 20 })).rejects.toMatchObject({
      statusCode: 503,
      code: 'KITCHEN_RESOURCE_LIMIT',
    });
  });

  it('rejects malformed cursors before opening a report transaction', async () => {
    const transaction = vi.fn((work) => work({}));
    const service = createAdminKitchenService({
      transaction,
      clock: () => new Date('2026-12-18T18:30:00.000Z'),
    });
    await expect(
      service.production({ limit: 20, cursor: 'not-a-valid-cursor' }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_KITCHEN_CURSOR' });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('binds cursors to their report type', async () => {
    const transaction = vi.fn((work) => work({}));
    const service = createAdminKitchenService({
      transaction,
      clock: () => new Date('2026-12-18T18:30:00.000Z'),
    });
    const filters = {
      from: '2026-12-19',
      to: '2026-12-19',
      slot: null,
      dietaryClassification: null,
      productId: null,
      variantId: null,
      ingredientId: null,
      reportType: 'production',
      limit: 20,
    };
    const cursor = Buffer.from(
      JSON.stringify({
        after: '2026-12-19|morning|product|variant|vegetarian',
        filterDigest: createHash('sha256').update(JSON.stringify(filters)).digest('hex'),
      }),
    ).toString('base64url');
    await expect(service.ingredients({ limit: 20, cursor })).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_KITCHEN_CURSOR',
    });
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('canonical ingredient quantity formatting', () => {
  it.each([
    [1_000_000, 'mg', { quantity: '1', unit: 'kg' }],
    [125_000, 'mg', { quantity: '125', unit: 'g' }],
    [1_000_001, 'mg', { quantity: '1.000001', unit: 'kg' }],
    [1_000_000, 'uL', { quantity: '1', unit: 'L' }],
    [250_000, 'uL', { quantity: '250', unit: 'mL' }],
    [3, 'each', { quantity: '3', unit: 'each' }],
  ])('formats %i %s exactly', (quantity, unit, expected) => {
    expect(formatIngredientQuantity(quantity, unit)).toEqual(expected);
  });

  it('uses checked integer multiplication and rejects unsafe totals', () => {
    expect(checkedMultiply(125_000, 8)).toBe(1_000_000);
    expect(() => checkedMultiply(Number.MAX_SAFE_INTEGER, 2)).toThrow();
  });
});
