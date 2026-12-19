import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import Order from '../../../src/models/Order.js';
import Fulfillment from '../../../src/models/Fulfillment.js';
import { CapacityAllocation } from '../../../src/models/CapacityAllocation.js';
import { Cancellation } from '../../../src/models/Cancellation.js';
import PurchaseSnapshotBucket from '../../../src/models/PurchaseSnapshotBucket.js';
import { digestCartValue } from '../../../src/utils/cart/cartSelection.js';
import { createAdminKitchenService } from '../../../src/modules/orders/adminKitchen.service.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;
const service = createAdminKitchenService({ clock: () => new Date('2026-12-18T18:30:00.000Z') });

function cancellationRecord({
  orderId,
  customerId,
  lineId,
  quantity,
  previousVersion,
  outcome,
  occurredAt,
  weeklyDate,
}) {
  const cancellationId = randomUUID();
  return {
    cancellationId,
    operationId: randomUUID(),
    confirmationId: randomUUID(),
    orderId,
    customerId,
    actorId: customerId,
    actorRole: 'customer',
    kind: 'ordinary',
    reasonCode: 'customer_request',
    requestDigest: digestCartValue({ cancellationId, orderId, lineId, quantity }),
    previousOrderVersion: previousVersion,
    resultingOrderVersion: previousVersion + 1,
    changes: {
      lineChanges: [
        {
          lineId,
          quantity,
          ...(weeklyDate ? { weeklyDates: [{ deliveryDate: weeklyDate, quantity }] } : {}),
        },
      ],
    },
    capacityOutcome: outcome,
    occurredAt,
  };
}

suite('persisted administrator kitchen production aggregation', () => {
  beforeAll(async () => {
    await connectTestDatabase();
    await Promise.all([
      Order.init(),
      Fulfillment.init(),
      CapacityAllocation.init(),
      Cancellation.init(),
      PurchaseSnapshotBucket.init(),
    ]);
  });
  afterEach(async () => clearTestDatabase());
  afterAll(async () => disconnectTestDatabase());

  it('uses exact source commitment after pre-commitment and post-commitment partial cancellations', async () => {
    const orderId = randomUUID();
    const fulfillmentId = randomUUID();
    const lineId = randomUUID();
    const productId = new mongoose.Types.ObjectId();
    const variantId = randomUUID();
    const customerId = new mongoose.Types.ObjectId();
    const deliveryDate = '2026-12-19';
    const ingredientId = new mongoose.Types.ObjectId();
    const product = {
      productId,
      variantId,
      productName: 'Historical greens',
      variantName: 'Old 500 g pack',
      sellingAmount: '500',
      sellingUnit: 'g',
      sellingBaseQuantity: 500_000,
      sellingBaseUnit: 'mg',
      dietaryClassification: 'vegetarian',
      allergenStatus: 'known',
      allergens: [],
      compositionRevision: 'old-revision',
      ingredients: [{ ingredientId, name: 'Spinach', baseUnit: 'mg', quantityBaseUnits: 1000 }],
    };
    const authorityId = new mongoose.Types.ObjectId();
    await Order.collection.insertOne({
      orderId,
      customerId,
      status: 'partially_completed',
      paymentMethod: 'online',
      paymentState: 'captured',
      termsSnapshot: {
        lines: [{ lineId, type: 'daily', quantity: 20, deliveryDate, slot: 'morning', product }],
      },
    });
    await Fulfillment.collection.insertOne({
      fulfillmentId,
      orderId,
      customerId,
      deliveryDate,
      slot: 'morning',
      status: 'scheduled',
      productionCommittedAt: new Date('2026-12-18T10:00:00.000Z'),
      items: [
        {
          productId,
          variantId,
          productName: product.productName,
          variantName: product.variantName,
          quantity: 20,
          sources: [{ lineId, offerType: 'daily', units: 20 }],
        },
      ],
    });
    await CapacityAllocation.collection.insertOne({
      allocationId: randomUUID(),
      orderId,
      authorityId,
      productId,
      variantId,
      deliveryDate,
      demandQuantity: 20,
      reservedQuantity: 0,
      consumedQuantity: 15,
      releasedQuantity: 5,
      committedQuantity: 15,
      fulfillmentSources: [
        {
          fulfillmentId,
          quantity: 20,
          reservedQuantity: 0,
          consumedQuantity: 15,
          releasedQuantity: 5,
          committedQuantity: 15,
        },
      ],
    });
    const firstCancellationAt = new Date('2026-12-18T09:00:00.000Z');
    const cancellations = [
      cancellationRecord({
        orderId,
        customerId,
        lineId,
        quantity: 5,
        previousVersion: 0,
        outcome: 'released',
        occurredAt: firstCancellationAt,
      }),
      cancellationRecord({
        orderId,
        customerId,
        lineId,
        quantity: 5,
        previousVersion: 1,
        outcome: 'committed_demand_preserved',
        occurredAt: new Date('2026-12-18T11:00:00.000Z'),
      }),
    ];
    await Promise.all(cancellations.map((record) => new Cancellation(record).validate()));
    await Cancellation.collection.insertMany(cancellations);

    const result = await service.production({ from: deliveryDate, to: deliveryDate, limit: 20 });
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      originalAcceptedQuantity: 20,
      remainingDeliveryObligationQuantity: 10,
      committedProductionQuantity: 15,
      remainingUncommittedProductionQuantity: 0,
      activeProductionQuantity: 10,
      dietaryClassification: 'vegetarian',
      productLabels: ['Historical greens'],
      sourceQuantities: { daily: 20, weekly: 0, combo: 0 },
    });
    const ingredients = await service.ingredients({
      from: deliveryDate,
      to: deliveryDate,
      ingredientId: String(ingredientId),
      limit: 20,
    });
    expect(ingredients.groups).toHaveLength(1);
    expect(ingredients.groups[0]).toMatchObject({
      ingredientId: String(ingredientId),
      ingredientName: 'Spinach',
      baseUnit: 'mg',
      originalAcceptedBaseUnits: 20_000,
      remainingDeliveryObligationBaseUnits: 10_000,
      committedProductionBaseUnits: 15_000,
      remainingUncommittedProductionBaseUnits: 0,
      activeProductionBaseUnits: 10_000,
      sourceQuantities: {
        daily: {
          originalAcceptedBaseUnits: 20_000,
          remainingDeliveryObligationBaseUnits: 10_000,
          activeProductionBaseUnits: 10_000,
        },
      },
      displayQuantities: {
        originalAcceptedBaseUnits: { quantity: '20', unit: 'g' },
        remainingDeliveryObligationBaseUnits: { quantity: '10', unit: 'g' },
        committedProductionBaseUnits: { quantity: '15', unit: 'g' },
      },
    });

    await Fulfillment.collection.updateOne(
      { fulfillmentId },
      { $set: { status: 'out_for_delivery' } },
    );
    const dispatched = await service.production({
      from: deliveryDate,
      to: deliveryDate,
      limit: 20,
    });
    expect(dispatched.groups[0]).toMatchObject({
      activeProductionQuantity: 0,
      completedHistoricalQuantity: 0,
      dispatchedQuantity: 10,
      deliveryExceptionQuantity: 0,
    });

    await Fulfillment.collection.updateOne({ fulfillmentId }, { $set: { status: 'delivered' } });
    const delivered = await service.production({ from: deliveryDate, to: deliveryDate, limit: 20 });
    expect(delivered.groups[0]).toMatchObject({
      completedHistoricalQuantity: 10,
      dispatchedQuantity: 0,
      deliveryExceptionQuantity: 0,
    });

    await Fulfillment.collection.updateOne(
      { fulfillmentId },
      { $set: { status: 'delivery_failed' } },
    );
    const failedDelivery = await service.ingredients({
      from: deliveryDate,
      to: deliveryDate,
      limit: 20,
    });
    expect(failedDelivery.groups[0]).toMatchObject({
      deliveryExceptionBaseUnits: 10_000,
      completedHistoricalBaseUnits: 0,
      dispatchedBaseUnits: 0,
    });

    await Fulfillment.collection.updateOne(
      { fulfillmentId },
      { $set: { status: 'closed_unfulfilled' } },
    );
    const closed = await service.production({ from: deliveryDate, to: deliveryDate, limit: 20 });
    expect(closed.groups[0]).toMatchObject({
      activeProductionQuantity: 0,
      historicalCommittedQuantity: 15,
      committedProductionQuantity: 15,
    });

    await Fulfillment.collection.updateOne(
      { fulfillmentId },
      { $set: { 'items.0.sources.0.units': 19 } },
    );
    await expect(
      service.production({ from: deliveryDate, to: deliveryDate, limit: 20 }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'KITCHEN_DEMAND_INCONSISTENT' });
  });

  it('multiplies bucket-backed historical compositions by weekly date and combo component sources', async () => {
    const orderId = randomUUID();
    const fulfillmentId = randomUUID();
    const weeklyLineId = randomUUID();
    const comboLineId = randomUUID();
    const componentId = randomUUID();
    const productId = new mongoose.Types.ObjectId();
    const variantId = randomUUID();
    const customerId = new mongoose.Types.ObjectId();
    const ingredientId = new mongoose.Types.ObjectId();
    const saltIngredientId = new mongoose.Types.ObjectId('000000000000000000000001');
    const deliveryDate = '2026-12-21';
    const selectionDates = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'];
    const product = {
      productId,
      variantId,
      productName: 'Historical meal variant',
      variantName: 'Revision B pack',
      sellingAmount: '250',
      sellingUnit: 'g',
      sellingBaseQuantity: 250_000,
      sellingBaseUnit: 'mg',
      dietaryClassification: 'egg',
      allergenStatus: 'known',
      allergens: [],
      compositionRevision: 'revision-b',
      ingredients: [
        { ingredientId, name: 'Split peas', baseUnit: 'mg', quantityBaseUnits: 125_000 },
        {
          ingredientId: saltIngredientId,
          name: 'Sea salt',
          baseUnit: 'mg',
          quantityBaseUnits: 50_000,
        },
      ],
    };
    const compositionKey = digestCartValue(product);
    const productRef = `0.${digestCartValue({ orderId, compositionKey })}`;
    const authorityId = new mongoose.Types.ObjectId();
    await PurchaseSnapshotBucket.collection.insertOne({
      orderId,
      customerId,
      bucket: 0,
      products: [product],
    });
    await Order.collection.insertOne({
      orderId,
      customerId,
      status: 'confirmed',
      paymentMethod: 'online',
      paymentState: 'captured',
      termsSnapshot: {
        compositionVersion: 2,
        lines: [
          {
            lineId: weeklyLineId,
            type: 'weekly',
            quantity: 2,
            selections: selectionDates.map((date) => ({
              deliveryDate: date,
              slot: 'noon',
              unitsPerOffer: 3,
              productRef,
            })),
          },
          {
            lineId: comboLineId,
            type: 'combo',
            quantity: 2,
            deliveryDate,
            slot: 'noon',
            components: [{ componentId, quantityPerOffer: 2, productRef }],
          },
        ],
      },
    });
    await Fulfillment.collection.insertOne({
      fulfillmentId,
      orderId,
      customerId,
      compositionVersion: 2,
      deliveryDate,
      slot: 'noon',
      status: 'scheduled',
      items: [
        {
          productId,
          variantId,
          productRef,
          compositionKey,
          quantity: 10,
          sources: [
            { lineId: weeklyLineId, offerType: 'weekly', units: 6 },
            { lineId: comboLineId, componentId, offerType: 'combo', units: 4 },
          ],
        },
      ],
    });
    await CapacityAllocation.collection.insertOne({
      allocationId: randomUUID(),
      orderId,
      authorityId,
      productId,
      variantId,
      deliveryDate,
      demandQuantity: 10,
      reservedQuantity: 0,
      consumedQuantity: 10,
      releasedQuantity: 0,
      committedQuantity: 0,
      fulfillmentSources: [
        {
          fulfillmentId,
          quantity: 10,
          reservedQuantity: 0,
          consumedQuantity: 10,
          releasedQuantity: 0,
          committedQuantity: 0,
        },
      ],
    });

    const nextDateFulfillmentId = randomUUID();
    const nextDateAuthorityId = new mongoose.Types.ObjectId();
    await Fulfillment.collection.insertOne({
      fulfillmentId: nextDateFulfillmentId,
      orderId,
      customerId,
      deliveryDate: '2026-12-22',
      slot: 'noon',
      status: 'scheduled',
      compositionVersion: 2,
      items: [
        {
          productId,
          variantId,
          productRef,
          compositionKey,
          quantity: 6,
          sources: [{ lineId: weeklyLineId, offerType: 'weekly', units: 6 }],
        },
      ],
    });
    await CapacityAllocation.collection.insertOne({
      allocationId: randomUUID(),
      orderId,
      authorityId: nextDateAuthorityId,
      productId,
      variantId,
      deliveryDate: '2026-12-22',
      demandQuantity: 6,
      reservedQuantity: 0,
      consumedQuantity: 6,
      releasedQuantity: 0,
      committedQuantity: 0,
      fulfillmentSources: [
        {
          fulfillmentId: nextDateFulfillmentId,
          quantity: 6,
          reservedQuantity: 0,
          consumedQuantity: 6,
          releasedQuantity: 0,
          committedQuantity: 0,
        },
      ],
    });

    const olderOrderId = randomUUID();
    const olderFulfillmentId = randomUUID();
    const olderLineId = randomUUID();
    const olderCustomerId = new mongoose.Types.ObjectId();
    const olderAuthorityId = new mongoose.Types.ObjectId();
    const olderProduct = {
      ...product,
      productName: 'Older historical meal variant',
      variantName: 'Revision A pack',
      dietaryClassification: 'unknown',
      compositionRevision: 'revision-a',
      ingredients: [
        {
          ingredientId,
          name: 'Aged split peas',
          baseUnit: 'mg',
          quantityBaseUnits: 1000,
        },
        {
          ingredientId: saltIngredientId,
          name: 'Old salt',
          baseUnit: 'mg',
          quantityBaseUnits: 2000,
        },
      ],
    };
    await Order.collection.insertOne({
      orderId: olderOrderId,
      customerId: olderCustomerId,
      status: 'confirmed',
      paymentMethod: 'online',
      paymentState: 'captured',
      termsSnapshot: {
        lines: [
          {
            lineId: olderLineId,
            type: 'daily',
            quantity: 2,
            deliveryDate,
            slot: 'noon',
            product: olderProduct,
          },
        ],
      },
    });
    await Fulfillment.collection.insertOne({
      fulfillmentId: olderFulfillmentId,
      orderId: olderOrderId,
      customerId: olderCustomerId,
      deliveryDate,
      slot: 'noon',
      status: 'scheduled',
      items: [
        {
          productId,
          variantId,
          quantity: 2,
          sources: [{ lineId: olderLineId, offerType: 'daily', units: 2 }],
        },
      ],
    });
    await CapacityAllocation.collection.insertOne({
      allocationId: randomUUID(),
      orderId: olderOrderId,
      authorityId: olderAuthorityId,
      productId,
      variantId,
      deliveryDate,
      demandQuantity: 2,
      reservedQuantity: 0,
      consumedQuantity: 2,
      releasedQuantity: 0,
      committedQuantity: 0,
      fulfillmentSources: [
        {
          fulfillmentId: olderFulfillmentId,
          quantity: 2,
          reservedQuantity: 0,
          consumedQuantity: 2,
          releasedQuantity: 0,
          committedQuantity: 0,
        },
      ],
    });

    const ineligibleCases = [
      { status: 'pending_payment', paymentState: 'pending', fulfillmentStatus: 'planned' },
      { status: 'expired', paymentState: 'failed', fulfillmentStatus: 'voided' },
    ];
    for (const ineligible of ineligibleCases) {
      const ineligibleOrderId = randomUUID();
      const ineligibleFulfillmentId = randomUUID();
      const ineligibleLineId = randomUUID();
      const ineligibleCustomerId = new mongoose.Types.ObjectId();
      await Order.collection.insertOne({
        orderId: ineligibleOrderId,
        customerId: ineligibleCustomerId,
        status: ineligible.status,
        paymentMethod: 'online',
        paymentState: ineligible.paymentState,
        termsSnapshot: {
          lines: [
            {
              lineId: ineligibleLineId,
              type: 'daily',
              quantity: 1,
              deliveryDate,
              slot: 'noon',
              product,
            },
          ],
        },
      });
      await Fulfillment.collection.insertOne({
        fulfillmentId: ineligibleFulfillmentId,
        orderId: ineligibleOrderId,
        customerId: ineligibleCustomerId,
        deliveryDate,
        slot: 'noon',
        status: ineligible.fulfillmentStatus,
        items: [
          {
            productId,
            variantId,
            quantity: 1,
            sources: [{ lineId: ineligibleLineId, offerType: 'daily', units: 1 }],
          },
        ],
      });
    }

    const beforeReports = await Promise.all([
      Order.countDocuments(),
      Fulfillment.countDocuments(),
      CapacityAllocation.countDocuments(),
      Cancellation.countDocuments(),
      PurchaseSnapshotBucket.countDocuments(),
    ]);

    const result = await service.ingredients({
      from: deliveryDate,
      to: deliveryDate,
      limit: 1,
    });
    expect(result.groups).toHaveLength(1);
    expect(result.pagination).toMatchObject({ hasMore: true });
    const nextPage = await service.ingredients({
      from: deliveryDate,
      to: deliveryDate,
      limit: 1,
      cursor: result.pagination.nextCursor,
    });
    expect(nextPage.groups).toHaveLength(1);
    expect(nextPage.pagination).toMatchObject({ hasMore: false, nextCursor: null });
    const allIngredientGroups = [...result.groups, ...nextPage.groups];
    expect(allIngredientGroups.map((group) => group.ingredientId).sort()).toEqual(
      [String(ingredientId), String(saltIngredientId)].sort(),
    );
    const peaGroup = allIngredientGroups.find(
      (group) => group.ingredientId === String(ingredientId),
    );
    expect(peaGroup).toMatchObject({
      ingredientId: String(ingredientId),
      ingredientName: 'Aged split peas',
      historicalNames: ['Aged split peas', 'Split peas'],
      originalAcceptedBaseUnits: 1_252_000,
      activeProductionBaseUnits: 1_252_000,
      sourceQuantities: {
        weekly: { originalAcceptedBaseUnits: 750_000 },
        combo: { originalAcceptedBaseUnits: 500_000 },
        daily: { originalAcceptedBaseUnits: 2_000 },
      },
      displayQuantities: { originalAcceptedBaseUnits: { quantity: '1.252', unit: 'kg' } },
    });
    const saltGroup = allIngredientGroups.find(
      (group) => group.ingredientId === String(saltIngredientId),
    );
    expect(saltGroup).toMatchObject({
      originalAcceptedBaseUnits: 504_000,
      ingredientName: 'Old salt',
      historicalNames: ['Old salt', 'Sea salt'],
    });
    const eggFiltered = await service.ingredients({
      from: deliveryDate,
      to: deliveryDate,
      slot: 'noon',
      dietaryClassification: 'egg',
      productId: String(productId),
      variantId,
      limit: 20,
    });
    expect(
      Object.fromEntries(
        eggFiltered.groups.map((group) => [group.ingredientId, group.originalAcceptedBaseUnits]),
      ),
    ).toEqual({
      [String(ingredientId)]: 1_250_000,
      [String(saltIngredientId)]: 500_000,
    });
    const unknownFiltered = await service.ingredients({
      from: deliveryDate,
      to: deliveryDate,
      dietaryClassification: 'unknown',
      limit: 20,
    });
    expect(
      Object.fromEntries(
        unknownFiltered.groups.map((group) => [
          group.ingredientId,
          group.originalAcceptedBaseUnits,
        ]),
      ),
    ).toEqual({
      [String(ingredientId)]: 2_000,
      [String(saltIngredientId)]: 4_000,
    });
    const afterReports = await Promise.all([
      Order.countDocuments(),
      Fulfillment.countDocuments(),
      CapacityAllocation.countDocuments(),
      Cancellation.countDocuments(),
      PurchaseSnapshotBucket.countDocuments(),
    ]);
    expect(afterReports).toEqual(beforeReports);

    let establishSnapshot;
    let continueReport;
    const snapshotEstablished = new Promise((resolve) => {
      establishSnapshot = resolve;
    });
    const allowReportToContinue = new Promise((resolve) => {
      continueReport = resolve;
    });
    let interceptFirstCount = true;
    const concurrentFulfillmentModel = {
      countDocuments(filter) {
        const query = Fulfillment.countDocuments(filter);
        const execute = query.exec.bind(query);
        query.exec = async () => {
          const count = await execute();
          if (interceptFirstCount) {
            interceptFirstCount = false;
            establishSnapshot();
            await allowReportToContinue;
          }
          return count;
        };
        return query;
      },
      find: (...args) => Fulfillment.find(...args),
    };
    const concurrentReportService = createAdminKitchenService({
      fulfillmentModel: concurrentFulfillmentModel,
    });
    const reportInProgress = concurrentReportService.ingredients({
      from: deliveryDate,
      to: deliveryDate,
      dietaryClassification: 'egg',
      limit: 20,
    });
    let snapshotTimeout;
    try {
      await Promise.race([
        snapshotEstablished,
        new Promise((_, reject) => {
          snapshotTimeout = setTimeout(
            () => reject(new Error('Kitchen report snapshot was not established in time.')),
            10_000,
          );
        }),
      ]);
      const cancellation = cancellationRecord({
        orderId,
        customerId,
        lineId: weeklyLineId,
        quantity: 1,
        weeklyDate: deliveryDate,
        previousVersion: 0,
        outcome: 'released',
        occurredAt: new Date('2026-12-18T12:00:00.000Z'),
      });
      await new Cancellation(cancellation).validate();
      await Cancellation.collection.insertOne(cancellation);
    } finally {
      clearTimeout(snapshotTimeout);
      continueReport();
    }
    const reportSnapshot = await reportInProgress;
    expect(
      reportSnapshot.groups.find((group) => group.ingredientId === String(ingredientId)),
    ).toMatchObject({
      remainingDeliveryObligationBaseUnits: 1_250_000,
      committedProductionBaseUnits: 0,
    });
    const reportAfterCancellation = await service.ingredients({
      from: deliveryDate,
      to: deliveryDate,
      dietaryClassification: 'egg',
      limit: 20,
    });
    expect(
      reportAfterCancellation.groups.find((group) => group.ingredientId === String(ingredientId)),
    ).toMatchObject({ remainingDeliveryObligationBaseUnits: 875_000 });
  });
});
