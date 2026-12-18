import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import CapacityAuthority from '../../../src/models/CapacityAuthority.js';
import {
  CapacityAllocation,
  CapacityAllocationEvent,
} from '../../../src/models/CapacityAllocation.js';
import VariantCapacityLimit from '../../../src/models/VariantCapacityLimit.js';
import { createCapacityAllocationService } from '../../../src/modules/orders/capacityAllocation.service.js';
import { withCatalogTransaction } from '../../../src/utils/catalog/catalogTransactions.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;
const service = createCapacityAllocationService({
  clock: () => new Date('2026-12-13T15:00:00.000Z'),
});
const demandFor = (productId, quantity = 1, deliveryDate = '2026-12-14') => [
  {
    productId,
    variantId: '00000000-0000-4000-8000-000000000001',
    deliveryDate,
    quantity,
  },
];
const uuid = () => randomUUID();

suite('persisted capacity allocation transactions', () => {
  beforeAll(async () => {
    await connectTestDatabase();
    await Promise.all([
      CapacityAuthority.init(),
      CapacityAllocation.init(),
      CapacityAllocationEvent.init(),
      VariantCapacityLimit.init(),
    ]);
  });
  afterEach(async () => clearTestDatabase());
  afterAll(async () => disconnectTestDatabase());

  it('creates one unique sparse authority under concurrent first demand and serializes both allocations', async () => {
    const productId = new mongoose.Types.ObjectId();
    const demand = demandFor(productId);
    await Promise.all([service.prepareAuthorities(demand), service.prepareAuthorities(demand)]);
    const results = await Promise.all([
      withCatalogTransaction((session) =>
        service.reserveInTransaction({
          session,
          orderId: uuid(),
          operationId: uuid(),
          inputDemand: demand,
          ...service.reservationWindow(new Date('2026-12-13T15:00:00.000Z')),
        }),
      ),
      withCatalogTransaction((session) =>
        service.reserveInTransaction({
          session,
          orderId: uuid(),
          operationId: uuid(),
          inputDemand: demand,
          ...service.reservationWindow(new Date('2026-12-13T15:00:00.000Z')),
        }),
      ),
    ]);
    expect(results).toHaveLength(2);
    const authority = await CapacityAuthority.findOne({ productId }).lean();
    expect(authority).toMatchObject({
      limitConfigured: false,
      reservedQuantity: 2,
      consumedQuantity: 0,
    });
    expect(await CapacityAuthority.countDocuments({ productId })).toBe(1);
    expect(await CapacityAllocation.countDocuments()).toBe(2);
    expect(await CapacityAllocationEvent.countDocuments({ eventType: 'reserved' })).toBe(2);
  });

  it('allows one concurrent winner for the final enabled unit and persists no loser allocation', async () => {
    const productId = new mongoose.Types.ObjectId();
    const identity = demandFor(productId)[0];
    await VariantCapacityLimit.create({
      productId: identity.productId,
      variantId: identity.variantId,
      deliveryDate: identity.deliveryDate,
      maxQuantity: 1,
      state: 'enabled',
      createdBy: new mongoose.Types.ObjectId(),
      updatedBy: new mongoose.Types.ObjectId(),
    });
    const demand = await service.prepareAuthorities([identity]);
    const attempts = await Promise.allSettled(
      [0, 1].map(() =>
        withCatalogTransaction((session) =>
          service.reserveInTransaction({
            session,
            orderId: uuid(),
            operationId: uuid(),
            inputDemand: demand,
            ...service.reservationWindow(new Date('2026-12-13T15:00:00.000Z')),
          }),
        ),
      ),
    );
    expect(attempts.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((row) => row.status === 'rejected')).toHaveLength(1);
    const authority = await CapacityAuthority.findOne({ productId }).lean();
    expect(authority.reservedQuantity + authority.consumedQuantity).toBe(1);
    expect(await CapacityAllocation.countDocuments()).toBe(1);
    expect(await CapacityAllocationEvent.countDocuments()).toBe(1);
  });

  it('tracks unlimited demand, converts a timely capture after deadline only while protected, and reconciles counters', async () => {
    const productId = new mongoose.Types.ObjectId();
    const demand = await service.prepareAuthorities(demandFor(productId, 3));
    const orderId = uuid();
    await withCatalogTransaction((session) =>
      service.reserveInTransaction({
        session,
        orderId,
        operationId: uuid(),
        inputDemand: demand,
        ...service.reservationWindow(new Date('2026-12-13T15:00:00.000Z')),
      }),
    );
    const reservation = await CapacityAllocation.findOne({ orderId }).lean();
    const verifiedCapture = {
      verified: true,
      amountPaise: 12_000,
      currency: 'INR',
      capturedAt: new Date(reservation.reservationExpiresAt.getTime() - 1),
    };
    await withCatalogTransaction((session) =>
      service.convertReservationInTransaction({
        session,
        orderId,
        operationId: uuid(),
        capture: verifiedCapture,
        expectedAmountPaise: 12_000,
      }),
    );
    const authority = await CapacityAuthority.findOne({ productId }).lean();
    expect(authority).toMatchObject({ reservedQuantity: 0, consumedQuantity: 3 });
    expect(
      await withCatalogTransaction((session) =>
        service.reconcileInTransaction({
          session,
          identity: { ...demand[0], productId: new mongoose.Types.ObjectId(productId) },
        }),
      ),
    ).toMatchObject({ consistent: true });
  });

  it('keeps reservations protected for uncertain payment and rejects late capture conversion', async () => {
    const productId = new mongoose.Types.ObjectId();
    const demand = await service.prepareAuthorities(demandFor(productId, 2));
    const orderId = uuid();
    await withCatalogTransaction((session) =>
      service.reserveInTransaction({
        session,
        orderId,
        operationId: uuid(),
        inputDemand: demand,
        ...service.reservationWindow(new Date('2026-12-13T15:00:00.000Z')),
      }),
    );
    const allocation = await CapacityAllocation.findOne({ orderId }).lean();
    await expect(
      withCatalogTransaction((session) =>
        service.expireReservationInTransaction({
          session,
          orderId,
          operationId: uuid(),
          decisionAt: new Date(allocation.reservationExpiresAt.getTime() + 1),
          paymentOutcome: 'uncertain',
        }),
      ),
    ).rejects.toMatchObject({ code: 'PAYMENT_OUTCOME_UNRESOLVED' });
    await expect(
      withCatalogTransaction((session) =>
        service.convertReservationInTransaction({
          session,
          orderId,
          operationId: uuid(),
          expectedAmountPaise: 100,
          capture: {
            verified: true,
            amountPaise: 100,
            currency: 'INR',
            capturedAt: new Date(allocation.reservationExpiresAt.getTime() + 1),
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'PAYMENT_RESERVATION_EXPIRED' });
    expect((await CapacityAllocation.findOne({ orderId }).lean()).reservedQuantity).toBe(2);
  });

  it('uses an exclusive reservation deadline for capture eligibility', async () => {
    const productId = new mongoose.Types.ObjectId();
    const demand = await service.prepareAuthorities(demandFor(productId, 1));
    const orderId = uuid();
    await withCatalogTransaction((session) =>
      service.reserveInTransaction({
        session,
        orderId,
        operationId: uuid(),
        inputDemand: demand,
        ...service.reservationWindow(new Date('2026-12-13T15:00:00.000Z')),
      }),
    );
    const allocation = await CapacityAllocation.findOne({ orderId }).lean();
    await expect(
      withCatalogTransaction((session) =>
        service.convertReservationInTransaction({
          session,
          orderId,
          operationId: uuid(),
          expectedAmountPaise: 100,
          capture: {
            verified: true,
            amountPaise: 100,
            currency: 'INR',
            capturedAt: allocation.reservationExpiresAt,
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'PAYMENT_RESERVATION_EXPIRED' });
    expect((await CapacityAllocation.findOne({ orderId }).lean()).reservedQuantity).toBe(1);
    expect((await CapacityAuthority.findOne({ productId }).lean()).reservedQuantity).toBe(1);
  });

  it('releases only uncommitted consumption, makes transitions idempotent and diagnoses drift without repairing it', async () => {
    const productId = new mongoose.Types.ObjectId();
    const demand = await service.prepareAuthorities(demandFor(productId, 5));
    const orderId = uuid();
    await withCatalogTransaction((session) =>
      service.consumeInTransaction({
        session,
        orderId,
        operationId: uuid(),
        inputDemand: demand,
      }),
    );
    const commitOperation = uuid();
    const authority = await CapacityAuthority.findOne({ productId }).lean();
    await withCatalogTransaction((session) =>
      service.commitProductionInTransaction({
        session,
        orderId,
        operationId: commitOperation,
        quantityByAuthority: { [String(authority._id)]: 2 },
      }),
    );
    const releaseOperation = uuid();
    const release = () =>
      withCatalogTransaction((session) =>
        service.releaseConsumedInTransaction({
          session,
          orderId,
          operationId: releaseOperation,
        }),
      );
    expect((await release()).idempotent).toBe(false);
    expect((await release()).idempotent).toBe(true);
    const authorityAfter = await CapacityAuthority.findOne({ productId }).lean();
    expect(authorityAfter).toMatchObject({ consumedQuantity: 2, committedQuantity: 2 });
    expect(
      await withCatalogTransaction((session) =>
        service.reconcileInTransaction({
          session,
          identity: { ...demand[0], productId },
        }),
      ),
    ).toMatchObject({ consistent: true });
    const eventCountBeforeProtectedRelease = await CapacityAllocationEvent.countDocuments();
    await expect(
      withCatalogTransaction((session) =>
        service.releaseConsumedInTransaction({
          session,
          orderId,
          operationId: uuid(),
          quantityByAuthority: { [String(authority._id)]: 1 },
        }),
      ),
    ).rejects.toMatchObject({ code: 'CAPACITY_COMMITTED' });
    expect(await CapacityAllocationEvent.countDocuments()).toBe(eventCountBeforeProtectedRelease);
    expect((await CapacityAuthority.findById(authority._id).lean()).consumedQuantity).toBe(2);
    await CapacityAuthority.collection.updateOne(
      { _id: authorityAfter._id },
      { $inc: { consumedQuantity: 1 } },
    );
    const drift = await withCatalogTransaction((session) =>
      service.reconcileInTransaction({
        session,
        identity: { ...demand[0], productId },
      }),
    );
    expect(drift.consistent).toBe(false);
    expect((await CapacityAuthority.findById(authorityAfter._id).lean()).consumedQuantity).toBe(3);
  });

  it('commits only the exact physical fulfillment source and protects that quantity from release', async () => {
    const productId = new mongoose.Types.ObjectId();
    const demand = await service.prepareAuthorities(demandFor(productId, 5));
    const orderId = uuid();
    const firstFulfillmentId = uuid();
    const secondFulfillmentId = uuid();
    await withCatalogTransaction((session) =>
      service.consumeInTransaction({
        session,
        orderId,
        operationId: uuid(),
        inputDemand: demand,
        fulfillmentSources: [
          { ...demand[0], fulfillmentId: firstFulfillmentId, quantity: 2 },
          { ...demand[0], fulfillmentId: secondFulfillmentId, quantity: 3 },
        ],
      }),
    );
    const operationId = uuid();
    const commit = () =>
      withCatalogTransaction((session) =>
        service.commitProductionInTransaction({
          session,
          orderId,
          operationId,
          fulfillmentId: firstFulfillmentId,
        }),
      );
    expect((await commit()).idempotent).toBe(false);
    expect((await commit()).idempotent).toBe(true);
    const allocation = await CapacityAllocation.findOne({ orderId }).lean();
    expect(allocation).toMatchObject({ consumedQuantity: 5, committedQuantity: 2 });
    expect(allocation.fulfillmentSources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fulfillmentId: firstFulfillmentId,
          quantity: 2,
          committedQuantity: 2,
        }),
        expect.objectContaining({
          fulfillmentId: secondFulfillmentId,
          quantity: 3,
          committedQuantity: 0,
        }),
      ]),
    );
    expect(
      await CapacityAllocationEvent.find({ orderId, eventType: 'committed' }).lean(),
    ).toMatchObject([{ fulfillmentId: firstFulfillmentId, quantity: 2 }]);
    expect(await CapacityAuthority.findOne({ productId }).lean()).toMatchObject({
      consumedQuantity: 5,
      committedQuantity: 2,
    });
    await expect(
      withCatalogTransaction((session) =>
        service.releaseConsumedInTransaction({
          session,
          orderId,
          operationId: uuid(),
          quantityByAuthority: { [String(allocation.authorityId)]: 4 },
        }),
      ),
    ).rejects.toMatchObject({ code: 'CAPACITY_COMMITTED' });
    expect(await CapacityAuthority.findOne({ productId }).lean()).toMatchObject({
      consumedQuantity: 5,
      committedQuantity: 2,
    });
  });

  it('does not commit online demand while it remains reserved', async () => {
    const productId = new mongoose.Types.ObjectId();
    const demand = await service.prepareAuthorities(demandFor(productId, 2));
    const orderId = uuid();
    const fulfillmentId = uuid();
    const startedAt = new Date('2026-12-13T15:00:00.000Z');
    await withCatalogTransaction((session) =>
      service.reserveInTransaction({
        session,
        orderId,
        operationId: uuid(),
        inputDemand: demand,
        fulfillmentSources: [{ ...demand[0], fulfillmentId, quantity: 2 }],
        ...service.reservationWindow(startedAt),
      }),
    );
    await expect(
      withCatalogTransaction((session) =>
        service.commitProductionInTransaction({
          session,
          orderId,
          operationId: uuid(),
          fulfillmentId,
        }),
      ),
    ).rejects.toMatchObject({ code: 'CAPACITY_COMMITMENT_CONFLICT' });
    expect(await CapacityAuthority.findOne({ productId }).lean()).toMatchObject({
      reservedQuantity: 2,
      consumedQuantity: 0,
      committedQuantity: 0,
    });
  });

  it('rolls back every identity in a multi-date allocation when one date is over capacity', async () => {
    const productA = new mongoose.Types.ObjectId('000000000000000000000001');
    const productB = new mongoose.Types.ObjectId('000000000000000000000002');
    const dates = [
      { ...demandFor(productA, 1)[0], deliveryDate: '2026-12-14' },
      { ...demandFor(productB, 1)[0], deliveryDate: '2026-12-15' },
    ];
    await VariantCapacityLimit.create({
      productId: productB,
      variantId: dates[1].variantId,
      deliveryDate: dates[1].deliveryDate,
      maxQuantity: 1,
      state: 'enabled',
      createdBy: new mongoose.Types.ObjectId(),
      updatedBy: new mongoose.Types.ObjectId(),
    });
    const existingDemand = await service.prepareAuthorities([dates[1]]);
    await withCatalogTransaction((session) =>
      service.consumeInTransaction({
        session,
        orderId: uuid(),
        operationId: uuid(),
        inputDemand: existingDemand,
      }),
    );
    const demand = await service.prepareAuthorities(dates);
    const attemptedOrder = uuid();
    await expect(
      withCatalogTransaction((session) =>
        service.reserveInTransaction({
          session,
          orderId: attemptedOrder,
          operationId: uuid(),
          inputDemand: demand,
          ...service.reservationWindow(new Date('2026-12-13T15:00:00.000Z')),
        }),
      ),
    ).rejects.toMatchObject({ code: 'CAPACITY_UNAVAILABLE' });
    expect(await CapacityAllocation.countDocuments({ orderId: attemptedOrder })).toBe(0);
    const first = await CapacityAuthority.findOne({ productId: productA }).lean();
    expect(first?.reservedQuantity ?? 0).toBe(0);
  });

  it('rejects malformed and duplicate identities, resolves definitive expiry once, and validates provider evidence', async () => {
    expect(() => service.normalizeDemand([])).toThrow(/empty/u);
    expect(() => service.normalizeDemand([{ ...demandFor('not-an-object-id')[0] }])).toThrow(
      /identity/u,
    );
    expect(() =>
      service.normalizeDemand([
        ...demandFor(new mongoose.Types.ObjectId(), Number.MAX_SAFE_INTEGER),
        ...demandFor(new mongoose.Types.ObjectId(), 1),
      ]),
    ).not.toThrow();
    const sameProductId = new mongoose.Types.ObjectId();
    expect(() =>
      service.normalizeDemand([
        ...demandFor(sameProductId, Number.MAX_SAFE_INTEGER),
        ...demandFor(sameProductId, 1),
      ]),
    ).toThrow(/supported range/u);
    for (const quantity of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() =>
        service.normalizeDemand(demandFor(new mongoose.Types.ObjectId(), quantity)),
      ).toThrow();
    expect(() =>
      service.normalizeDemand([
        {
          ...demandFor(new mongoose.Types.ObjectId())[0],
          variantId: 'not-a-variant-uuid',
        },
      ]),
    ).toThrow(/identity or quantity/u);
    expect(() => service.reservationWindow('not-a-date')).toThrow(/start time/u);
    await expect(service.reserveInTransaction({})).rejects.toThrow(/transaction/u);

    const productId = new mongoose.Types.ObjectId();
    const demand = await service.prepareAuthorities(demandFor(productId, 2));
    const orderId = uuid();
    const operationId = uuid();
    const fulfillmentId = uuid();
    const fulfillmentSources = [{ ...demand[0], fulfillmentId, quantity: 2 }];
    const reservationWindow = service.reservationWindow(new Date('2026-12-13T15:00:00.000Z'));
    await withCatalogTransaction((session) =>
      service.reserveInTransaction({
        session,
        orderId,
        operationId,
        inputDemand: demand,
        fulfillmentSources,
        ...reservationWindow,
      }),
    );
    await withCatalogTransaction((session) =>
      service.reserveInTransaction({
        session,
        orderId,
        operationId,
        inputDemand: demand,
        fulfillmentSources,
        ...reservationWindow,
      }),
    ).then((result) => expect(result.idempotent).toBe(true));
    await expect(
      withCatalogTransaction((session) =>
        service.reserveInTransaction({
          session,
          orderId,
          operationId,
          inputDemand: demandFor(productId, 1),
          fulfillmentSources: [{ ...demand[0], fulfillmentId, quantity: 1 }],
          ...reservationWindow,
        }),
      ),
    ).rejects.toMatchObject({ code: 'CAPACITY_OPERATION_CONFLICT' });
    await expect(
      withCatalogTransaction((session) =>
        service.convertReservationInTransaction({
          session,
          orderId,
          operationId: uuid(),
          expectedAmountPaise: 500,
          capture: {
            verified: true,
            amountPaise: 501,
            currency: 'INR',
            capturedAt: reservationWindow.reservationStartedAt,
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'PAYMENT_CAPTURE_MISMATCH' });
    await expect(
      withCatalogTransaction((session) =>
        service.expireReservationInTransaction({
          session,
          orderId,
          operationId: uuid(),
          paymentOutcome: 'definitive_no_capture',
          decisionAt: reservationWindow.reservationStartedAt,
        }),
      ),
    ).rejects.toMatchObject({ code: 'RESERVATION_NOT_EXPIRED' });
    const expiryOperation = uuid();
    const expire = () =>
      withCatalogTransaction((session) =>
        service.expireReservationInTransaction({
          session,
          orderId,
          operationId: expiryOperation,
          paymentOutcome: 'definitive_no_capture',
          decisionAt: reservationWindow.reservationExpiresAt,
        }),
      );
    expect((await expire()).events).toHaveLength(1);
    expect((await expire()).idempotent).toBe(true);
    expect(await CapacityAuthority.findOne({ productId }).lean()).toMatchObject({
      reservedQuantity: 0,
      consumedQuantity: 0,
    });
    await expect(
      withCatalogTransaction((session) =>
        service.convertReservationInTransaction({
          session,
          orderId: uuid(),
          operationId: uuid(),
          capture: {},
          expectedAmountPaise: 1,
        }),
      ),
    ).rejects.toMatchObject({ code: 'CAPACITY_ALLOCATION_NOT_FOUND' });
  });

  it('supports sparse partial capacity release and rejects reuse of a transition key with changed quantities', async () => {
    const productA = new mongoose.Types.ObjectId();
    const productB = new mongoose.Types.ObjectId();
    const demand = await service.prepareAuthorities([
      ...demandFor(productA, 2),
      ...demandFor(productB, 2),
    ]);
    const orderId = uuid();
    await withCatalogTransaction((session) =>
      service.consumeInTransaction({
        session,
        orderId,
        operationId: uuid(),
        inputDemand: demand,
      }),
    );
    const authority = await CapacityAuthority.findOne({ productId: productA }).lean();
    await expect(
      withCatalogTransaction((session) =>
        service.releaseConsumedInTransaction({
          session,
          orderId,
          operationId: uuid(),
          quantityByAuthority: { [String(authority._id)]: 3 },
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CAPACITY_TRANSITION' });
    expect((await CapacityAuthority.findOne({ productId: productA }).lean()).consumedQuantity).toBe(
      2,
    );
    const operationId = uuid();
    const transition = (quantity) =>
      withCatalogTransaction((session) =>
        service.releaseConsumedInTransaction({
          session,
          orderId,
          operationId,
          quantityByAuthority: { [String(authority._id)]: quantity },
        }),
      );
    expect((await transition(1)).events).toHaveLength(1);
    expect((await transition(1)).idempotent).toBe(true);
    await expect(transition(2)).rejects.toMatchObject({ code: 'CAPACITY_OPERATION_CONFLICT' });
    expect(await CapacityAuthority.findOne({ productId: productA }).lean()).toMatchObject({
      consumedQuantity: 1,
      committedQuantity: 0,
    });
    expect(await CapacityAuthority.findOne({ productId: productB }).lean()).toMatchObject({
      consumedQuantity: 2,
      committedQuantity: 0,
    });
  });
});
