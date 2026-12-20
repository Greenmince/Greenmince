import { describe, expect, it, vi } from 'vitest';
import { createCapacityAllocationService } from '../../../src/modules/orders/capacityAllocation.service.js';

const identity = {
  productId: '507f1f77bcf86cd799439011',
  variantId: '00000000-0000-4000-8000-000000000001',
  deliveryDate: '2026-12-21',
};

describe('capacity demand validation before persistence', () => {
  it('coalesces duplicate product, variant and business-date demand before authority lookup', async () => {
    const exists = vi.fn().mockResolvedValue(true);
    const service = createCapacityAllocationService({
      authorityModel: { exists },
      limitModel: {},
    });

    const result = await service.prepareAuthorities([
      { ...identity, quantity: 3 },
      { ...identity, quantity: 4 },
    ]);

    expect(result).toEqual([{ ...identity, quantity: 7 }]);
    expect(exists).toHaveBeenCalledTimes(1);
    expect(String(exists.mock.calls[0][0].productId)).toBe(identity.productId);
    expect(exists.mock.calls[0][0]).toMatchObject({
      variantId: identity.variantId,
      deliveryDate: identity.deliveryDate,
    });
  });

  it('rejects malformed identities and aggregate integer overflow before database access', async () => {
    const exists = vi.fn();
    const service = createCapacityAllocationService({ authorityModel: { exists }, limitModel: {} });

    await expect(
      service.prepareAuthorities([{ ...identity, variantId: 'bad', quantity: 1 }]),
    ).rejects.toMatchObject({
      code: 'INVALID_CAPACITY_DEMAND',
      statusCode: 400,
    });
    await expect(
      service.prepareAuthorities([
        { ...identity, quantity: Number.MAX_SAFE_INTEGER },
        { ...identity, quantity: 1 },
      ]),
    ).rejects.toMatchObject({ code: 'CAPACITY_DEMAND_OVERFLOW', statusCode: 400 });
    expect(exists).not.toHaveBeenCalled();
  });
});

describe('capacity allocation service decisions', () => {
  it('rejects a reservation that exceeds enabled capacity without mutating counters or writing events', async () => {
    class Allocation {
      save = vi.fn();

      constructor(values) {
        Object.assign(this, values);
      }
    }
    const authority = {
      _id: 'authority-1',
      limitConfigured: true,
      limitEnabled: true,
      maxQuantity: 5,
      reservedQuantity: 3,
      consumedQuantity: 1,
      save: vi.fn(),
    };
    const authorityFindOne = vi.fn(() => ({ session: vi.fn().mockResolvedValue(authority) }));
    const eventCreate = vi.fn();
    const service = createCapacityAllocationService({
      authorityModel: { findOne: authorityFindOne },
      allocationModel: Object.assign(Allocation, {
        findOne: vi.fn(() => ({ session: vi.fn().mockResolvedValue(null) })),
      }),
      eventModel: {
        find: vi.fn(() => ({ session: () => ({ lean: async () => [] }) })),
        create: eventCreate,
      },
    });
    const reservationStartedAt = new Date('2026-12-20T10:00:00.000Z');

    await expect(
      service.reserveInTransaction({
        session: { inTransaction: () => true },
        orderId: '10000000-0000-4000-8000-000000000001',
        operationId: '20000000-0000-4000-8000-000000000001',
        inputDemand: [{ ...identity, quantity: 2 }],
        reservationStartedAt,
        reservationExpiresAt: new Date(reservationStartedAt.getTime() + 10 * 60 * 1000),
      }),
    ).rejects.toMatchObject({ code: 'CAPACITY_UNAVAILABLE', statusCode: 409 });

    expect(authority.reservedQuantity).toBe(3);
    expect(authority.consumedQuantity).toBe(1);
    expect(authority.save).not.toHaveBeenCalled();
    expect(eventCreate).not.toHaveBeenCalled();
  });

  it('does not treat disabled capacity limits as a zero-capacity rejection', async () => {
    class Allocation {
      save = vi.fn().mockResolvedValue(undefined);

      constructor(values) {
        Object.assign(this, values);
      }
    }
    const authority = {
      _id: 'authority-1',
      limitConfigured: true,
      limitEnabled: false,
      maxQuantity: 0,
      reservedQuantity: 0,
      consumedQuantity: 0,
      save: vi.fn().mockResolvedValue(undefined),
    };
    const eventCreate = vi.fn().mockResolvedValue(undefined);
    const service = createCapacityAllocationService({
      authorityModel: {
        findOne: vi.fn(() => ({ session: vi.fn().mockResolvedValue(authority) })),
      },
      allocationModel: Object.assign(Allocation, {
        findOne: vi.fn(() => ({ session: vi.fn().mockResolvedValue(null) })),
      }),
      eventModel: {
        find: vi.fn(() => ({ session: () => ({ lean: async () => [] }) })),
        create: eventCreate,
      },
    });
    const reservationStartedAt = new Date('2026-12-20T10:00:00.000Z');

    const result = await service.reserveInTransaction({
      session: { inTransaction: () => true },
      orderId: '10000000-0000-4000-8000-000000000001',
      operationId: '20000000-0000-4000-8000-000000000001',
      inputDemand: [{ ...identity, quantity: 2 }],
      reservationStartedAt,
      reservationExpiresAt: new Date(reservationStartedAt.getTime() + 10 * 60 * 1000),
    });

    expect(result.idempotent).toBe(false);
    expect(authority.reservedQuantity).toBe(2);
    expect(result.allocations[0]).toMatchObject({ demandQuantity: 2, reservedQuantity: 2 });
    expect(result.allocations[0].save).toHaveBeenCalledOnce();
    expect(eventCreate).toHaveBeenCalledOnce();
  });

  it('rejects releasing consumed capacity already committed to production', async () => {
    const authorityId = '507f1f77bcf86cd799439011';
    const authority = {
      _id: authorityId,
      reservedQuantity: 0,
      consumedQuantity: 3,
      committedQuantity: 2,
      save: vi.fn(),
    };
    const allocation = {
      authorityId,
      allocationId: '30000000-0000-4000-8000-000000000001',
      demandQuantity: 3,
      reservedQuantity: 0,
      consumedQuantity: 3,
      releasedQuantity: 0,
      committedQuantity: 2,
      fulfillmentSources: [
        {
          fulfillmentId: '40000000-0000-4000-8000-000000000001',
          quantity: 3,
          reservedQuantity: 0,
          consumedQuantity: 3,
          releasedQuantity: 0,
          committedQuantity: 2,
        },
      ],
      save: vi.fn(),
    };
    const eventCreate = vi.fn();
    const service = createCapacityAllocationService({
      authorityModel: {
        find: vi.fn(() => ({ session: () => ({ lean: async () => [authority] }) })),
        findById: vi.fn(() => ({ session: async () => authority })),
      },
      allocationModel: {
        find: vi.fn(() => ({ sort: () => ({ session: async () => [allocation] }) })),
        aggregate: vi.fn(() => ({
          session: async () => [
            {
              _id: authorityId,
              reservedQuantity: 0,
              consumedQuantity: 3,
              committedQuantity: 2,
            },
          ],
        })),
      },
      eventModel: {
        find: vi.fn(() => ({ session: () => ({ lean: async () => [] }) })),
        create: eventCreate,
      },
    });

    await expect(
      service.releaseConsumedInTransaction({
        session: { inTransaction: () => true },
        orderId: '10000000-0000-4000-8000-000000000001',
        operationId: '20000000-0000-4000-8000-000000000001',
        quantityByAuthority: { [authorityId]: 2 },
      }),
    ).rejects.toMatchObject({ code: 'CAPACITY_COMMITTED', statusCode: 409 });

    expect(authority.save).not.toHaveBeenCalled();
    expect(allocation.save).not.toHaveBeenCalled();
    expect(eventCreate).not.toHaveBeenCalled();
  });
});
