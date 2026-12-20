import { fulfillmentOperationView } from '../../../src/modules/orders/purchaseSnapshots.js';
import PurchaseSnapshotBucket from '../../../src/models/PurchaseSnapshotBucket.js';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import CapacityAuthority from '../../../src/models/CapacityAuthority.js';
import {
  CapacityAllocation,
  CapacityAllocationEvent,
} from '../../../src/models/CapacityAllocation.js';
import Fulfillment from '../../../src/models/Fulfillment.js';
import FulfillmentEvent from '../../../src/models/FulfillmentEvent.js';
import Cart, { CART_MAX_LINE_DATA_BYTES } from '../../../src/models/Cart.js';
import { digestCartLine } from '../../../src/utils/cart/cartSelection.js';
import {
  ORDER_BSON_MAX_BYTES,
  FULFILLMENT_BSON_MAX_BYTES,
} from '../../../src/constants/order.constants.js';
import Order, { OrderSequence } from '../../../src/models/Order.js';
import AuditLog from '../../../src/models/AuditLog.js';
import {
  Cancellation,
  FinancialAdjustment,
  RefundObligation,
} from '../../../src/models/Cancellation.js';
import Payment from '../../../src/models/Payment.js';
import PaymentEvent from '../../../src/models/PaymentEvent.js';
import PurchaseEvent from '../../../src/models/PurchaseEvent.js';
import {
  capacitySourcesForFulfillments,
  prepareOrderFoundation,
} from '../../../src/modules/orders/orderPreparation.js';
import { createCapacityAllocationService } from '../../../src/modules/orders/capacityAllocation.service.js';
import { createFulfillmentLifecycleService } from '../../../src/modules/orders/fulfillmentLifecycle.service.js';
import { createAdminOrdersService } from '../../../src/modules/orders/adminOrders.service.js';
import { createCheckoutService } from '../../../src/modules/orders/checkout.service.js';
import { createAdminFulfillmentsService } from '../../../src/modules/orders/adminFulfillments.service.js';
import {
  calculateBsonSize,
  createOrderPersistenceService,
} from '../../../src/modules/orders/orderPersistence.service.js';
import { withCatalogTransaction } from '../../../src/utils/catalog/catalogTransactions.js';
import { businessDateTimeToUtc } from '../../../src/utils/scheduling/businessTime.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;
const files = [
  PurchaseSnapshotBucket,
  Order,
  OrderSequence,
  Fulfillment,
  FulfillmentEvent,
  CapacityAuthority,
  CapacityAllocation,
  CapacityAllocationEvent,
  CapacityAuthority,
  CapacityAllocation,
  CapacityAllocationEvent,
  Payment,
  PaymentEvent,
  Cancellation,
  FinancialAdjustment,
  RefundObligation,
  AuditLog,
];
const dates = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
const clock = () => new Date('2026-12-13T18:30:00.000Z');

function productSnapshot({ index = 1, ingredientCount = 1 } = {}) {
  return {
    productId: new mongoose.Types.ObjectId(),
    variantId: randomUUID(),
    productName: `Product ${index}`,
    variantName: 'Large pack',
    sellingAmount: '500',
    sellingUnit: 'g',
    sellingBaseQuantity: 500_000,
    sellingBaseUnit: 'mg',
    dietaryClassification: 'vegetarian',
    allergenStatus: 'unknown',
    allergens: [],
    compositionRevision: 'a'.repeat(64),
    ingredients: Array.from({ length: ingredientCount }, (_, ingredientIndex) => ({
      ingredientId: new mongoose.Types.ObjectId(),
      name: `Ingredient ${String(ingredientIndex).padStart(4, '0')} ${'i'.repeat(70)}`,
      baseUnit: 'mg',
      quantityBaseUnits: 1000 + ingredientIndex,
    })),
  };
}

function preparedOrder({ index = 1, lines, paymentMethod = 'online', unitPricePaise = 2500 } = {}) {
  const selectedLines = lines ?? [
    {
      lineId: randomUUID(),
      type: 'daily',
      sourceId: randomUUID(),
      sourceRevision: 'price-revision-1',
      quantity: 2,
      unitPricePaise,
      displayName: 'Fresh product',
      deliveryDate: dates[0],
      slot: 'morning',
      product: productSnapshot({ index }),
    },
  ];
  const addressId = randomUUID();
  const address = {
    addressId,
    type: 'home',
    recipientName: 'Fresh Customer',
    recipientMobile: '+919876543210',
    houseBuilding: '10 Green Street',
    street: '',
    area: 'Central',
    landmark: '',
    city: 'Pune',
    pinCode: '411001',
    state: 'Maharashtra',
    country: 'India',
    latitude: 18.52,
    longitude: 73.85,
    deliveryInstructions: '',
  };
  const fees = Object.fromEntries(
    selectedLines.flatMap((line) => {
      const keys =
        line.type === 'weekly'
          ? line.selections.map((selection) => `${selection.deliveryDate}:${selection.slot}`)
          : [`${line.deliveryDate}:${line.slot}`];
      return keys.map((key) => [key, 0]);
    }),
  );
  return prepareOrderFoundation({
    lines: selectedLines,
    address,
    customer: {
      customerId: new mongoose.Types.ObjectId(),
      name: `Customer ${index}`,
      email: `customer-${index}@example.test`,
    },
    cartSelection: {
      operationId: randomUUID(),
      cartId: randomUUID(),
      version: 2,
      selectionDigest: 'b'.repeat(64),
    },
    paymentMethod,
    deliveryFeeStatus: 'verified',
    deliveryFees: fees,
    taxTreatment: 'configured',
    taxConfigurationVersion: 'test-config-1',
  });
}

suite('persisted order and fulfillment foundation', () => {
  beforeAll(async () => {
    await connectTestDatabase(undefined, { monitorCommands: true });
    await Promise.all(files.map((model) => model.init()));
    await Promise.all(files.map((model) => model.createIndexes()));
  });
  afterEach(async () => clearTestDatabase({ preserveIndexes: true }));
  afterAll(async () => disconnectTestDatabase());

  it('serves bounded administrator purchase pages and equivalent snapshot-backed detail reads', async () => {
    const persistence = createOrderPersistenceService({ clock });
    const first = await persistence.persistPreparedOrder(preparedOrder({ index: 21 }));
    const second = await persistence.persistPreparedOrder(preparedOrder({ index: 22 }));
    const multiFulfillment = await persistence.persistPreparedOrder(
      preparedOrder({
        index: 23,
        lines: ['morning', 'evening'].map((slot) => ({
          lineId: randomUUID(),
          type: 'daily',
          sourceId: randomUUID(),
          sourceRevision: 'price-revision-1',
          quantity: 2,
          unitPricePaise: 2500,
          displayName: 'Fresh product',
          deliveryDate: dates[0],
          slot,
          product: productSnapshot({ index: 23 }),
        })),
      }),
    );
    const service = createAdminOrdersService({ clock });
    const page = await service.list({ limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toEqual(expect.any(String));
    const next = await service.list({ limit: 1, cursor: page.nextCursor });
    expect(next.items).toHaveLength(1);
    expect(next.items[0].orderId).not.toBe(page.items[0].orderId);

    const byId = await service.detail(first.order.orderId);
    const byNumber = await service.byNumber(first.order.orderNumber);
    expect(byId).toEqual(byNumber);
    expect(byId.commercial.lines[0]).toMatchObject({
      product: expect.objectContaining({ productName: 'Product 21' }),
      originalQuantity: 2,
      remainingQuantity: 2,
    });
    expect(byId.fulfillments[0]).toMatchObject({
      fulfillmentNumber: `${first.order.orderNumber}-F01`,
      items: [expect.objectContaining({ productName: 'Product 21', quantity: 2 })],
    });
    const exactCustomer = await service.list({ limit: 20, email: 'customer-21@example.test' });
    expect(exactCustomer.items.map((item) => item.orderId)).toEqual([first.order.orderId]);
    const emailPlan = await Order.find({
      'termsSnapshot.customer.email': 'customer-21@example.test',
    })
      .sort({ createdAt: -1, orderId: -1 })
      .limit(21)
      .explain('executionStats');
    expect(JSON.stringify(emailPlan.queryPlanner.winningPlan)).toMatch(/IXSCAN/u);
    const slotFiltered = await service.list({
      limit: 20,
      deliveryFrom: dates[0],
      deliveryTo: dates[0],
      slot: 'evening',
      fulfillmentStatus: 'planned',
    });
    expect(slotFiltered.items.map((item) => item.orderId)).toEqual([
      multiFulfillment.order.orderId,
    ]);
    const sameFulfillmentPlan = await Fulfillment.find({
      orderId: multiFulfillment.order.orderId,
      deliveryDate: dates[0],
      slot: 'evening',
      status: 'planned',
    }).explain('executionStats');
    expect(JSON.stringify(sameFulfillmentPlan.queryPlanner.winningPlan)).toMatch(/IXSCAN/u);
    expect(
      (await service.list({ limit: 20, status: 'pending_payment', paymentStatus: 'pending' }))
        .items,
    ).toHaveLength(3);
    await expect(
      service.list({ limit: 20, cursor: page.nextCursor, email: 'customer-22@example.test' }),
    ).rejects.toMatchObject({ code: 'INVALID_PURCHASE_CURSOR' });
    const summary = await service.summary({ from: '2026-12-14', to: '2026-12-14' });
    expect(summary).toMatchObject({
      purchaseCount: 3,
      originalCommercialPaise: 20_000,
      verifiedCapturedPaise: null,
      completedRefundPaise: null,
      netReceivedPaise: null,
      unknownCapturedPurchaseCount: 3,
    });
    expect(await Order.findOne({ orderId: first.order.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
    });
    const explain = await Order.aggregate([
      { $match: { createdAt: { $gte: businessDateTimeToUtc('2026-12-14', '00:00:00') } } },
      { $sort: { createdAt: -1, orderId: -1 } },
      { $limit: 21 },
    ]).explain('executionStats');
    expect(JSON.stringify(explain.queryPlanner.winningPlan)).toMatch(/IXSCAN/u);
    expect(second.order.orderId).not.toBe(first.order.orderId);
  });

  it('serves bounded fulfillment operations and applies audited, replay-safe delivery corrections', async () => {
    const persisted = await createOrderPersistenceService({ clock }).persistPreparedOrder(
      preparedOrder({ index: 31 }),
    );
    const evening = await createOrderPersistenceService({ clock }).persistPreparedOrder(
      preparedOrder({
        index: 32,
        lines: [
          {
            lineId: randomUUID(),
            type: 'daily',
            sourceId: randomUUID(),
            sourceRevision: 'price-revision-1',
            quantity: 1,
            unitPricePaise: 2500,
            displayName: 'Evening product',
            deliveryDate: dates[0],
            slot: 'evening',
            product: productSnapshot({ index: 32 }),
          },
        ],
      }),
    );
    const fulfillment = persisted.fulfillments[0];
    const service = createAdminFulfillmentsService({ clock });
    const listed = await service.list({ limit: 1 });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      fulfillmentNumber: `${persisted.order.orderNumber}-F01`,
      deliveryDate: dates[0],
      slot: 'morning',
      status: 'planned',
      acceptedOperationalWork: false,
      deliveryDetails: { recipientName: 'Fresh Customer', landmark: '' },
    });
    const nextPage = await service.list({ limit: 1, cursor: listed.nextCursor });
    expect(nextPage.items[0]).toMatchObject({
      fulfillmentId: evening.fulfillments[0].fulfillmentId,
      slot: 'evening',
    });
    const detail = await service.detailByNumber(`${persisted.order.orderNumber}-F01`);
    expect(detail).toMatchObject({
      fulfillmentId: fulfillment.fulfillmentId,
      originalDeliveryDetails: { recipientName: 'Fresh Customer' },
      effectiveDeliveryDetails: { recipientName: 'Fresh Customer' },
      items: [expect.objectContaining({ productName: 'Product 31' })],
    });
    expect(await service.summary({ from: dates[0], to: dates[0] })).toMatchObject({
      total: 2,
      statusCounts: { planned: 2, scheduled: 0, delivered: 0 },
      plannedUnpaidCount: 2,
      acceptedOperationalCount: 0,
    });
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillment.fulfillmentId }).lean(),
    ).toMatchObject({ status: 'planned', __v: 0 });
    const queuePlan = await Fulfillment.aggregate([
      { $match: { deliveryDate: { $gte: dates[0], $lte: dates[0] }, slot: 'morning' } },
      { $sort: { deliveryDate: 1, slot: 1, status: 1, _id: 1 } },
      { $limit: 21 },
    ]).explain('executionStats');
    expect(JSON.stringify(queuePlan.queryPlanner.winningPlan)).toMatch(/IXSCAN/u);

    await Order.collection.updateOne(
      { orderId: persisted.order.orderId },
      { $set: { status: 'confirmed', paymentState: 'captured' } },
    );
    await Fulfillment.collection.updateOne(
      { fulfillmentId: fulfillment.fulfillmentId },
      { $set: { status: 'scheduled' } },
    );
    const actorId = new mongoose.Types.ObjectId();
    const operationId = randomUUID();
    const correction = {
      fulfillmentId: fulfillment.fulfillmentId,
      operationId,
      expectedVersion: 0,
      reasonCode: 'customer_contact_update',
      note: 'Customer requested updated contact details',
      recipientName: 'Fresh Recipient',
      recipientMobile: '+919999999999',
      landmark: '',
      deliveryInstructions: 'Call on arrival',
    };
    const corrected = await service.correctDeliveryDetails(correction, actorId);
    expect(corrected).toMatchObject({
      resultingVersion: 1,
      idempotent: false,
      effectiveDeliveryDetails: {
        recipientName: 'Fresh Recipient',
        landmark: '',
        deliveryInstructions: 'Call on arrival',
      },
    });
    const replay = await service.correctDeliveryDetails(correction, actorId);
    expect(replay).toMatchObject({ resultingVersion: 1, idempotent: true });
    await expect(
      service.correctDeliveryDetails({ ...correction, recipientName: 'Different' }, actorId),
    ).rejects.toMatchObject({ code: 'FULFILLMENT_OPERATION_CONFLICT' });
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillment.fulfillmentId }).lean(),
    ).toMatchObject({
      __v: 1,
      address: { recipientName: 'Fresh Customer', recipientMobile: '+919876543210' },
      effectiveDeliveryDetails: {
        recipientName: 'Fresh Recipient',
        recipientMobile: '+919999999999',
        landmark: '',
        deliveryInstructions: 'Call on arrival',
      },
    });
    expect(await FulfillmentEvent.countDocuments({ operationId })).toBe(1);
    expect(await AuditLog.countDocuments({ targetId: fulfillment.fulfillmentId })).toBe(1);
    await expect(
      Fulfillment.updateOne(
        { fulfillmentId: fulfillment.fulfillmentId },
        { $set: { effectiveDeliveryDetails: { recipientName: 'Bypass' } } },
      ),
    ).rejects.toThrow(/validated versioned lifecycle/u);
    const rollbackService = createAdminFulfillmentsService({
      clock,
      failureInjector: async (stage) => {
        if (stage === 'after_delivery_details_event')
          throw new Error('synthetic audit-path failure');
      },
    });
    const rolledBackOperation = randomUUID();
    await expect(
      rollbackService.correctDeliveryDetails(
        {
          ...correction,
          operationId: rolledBackOperation,
          expectedVersion: 1,
          note: 'Correct contact after customer confirmation',
          recipientName: 'Rolled back recipient',
        },
        actorId,
      ),
    ).rejects.toThrow('synthetic audit-path failure');
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillment.fulfillmentId }).lean(),
    ).toMatchObject({ __v: 1, effectiveDeliveryDetails: { recipientName: 'Fresh Recipient' } });
    expect(await FulfillmentEvent.countDocuments({ operationId: rolledBackOperation })).toBe(0);
    const concurrent = await Promise.allSettled([
      service.correctDeliveryDetails(
        {
          ...correction,
          operationId: randomUUID(),
          expectedVersion: 1,
          note: 'Concurrent landmark correction one',
          landmark: 'Corner shop',
        },
        actorId,
      ),
      service.correctDeliveryDetails(
        {
          ...correction,
          operationId: randomUUID(),
          expectedVersion: 1,
          note: 'Concurrent landmark correction two',
          landmark: 'Bus stop',
        },
        actorId,
      ),
    ]);
    expect(concurrent.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(concurrent.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillment.fulfillmentId }).lean(),
    ).toMatchObject({
      __v: 2,
    });
    await Order.collection.updateOne(
      { orderId: evening.order.orderId },
      { $set: { status: 'confirmed', paymentState: 'captured' } },
    );
    await Fulfillment.collection.updateOne(
      { fulfillmentId: evening.fulfillments[0].fulfillmentId },
      {
        $set: {
          status: 'preparing',
          productionCommittedAt: clock(),
          productionCommitment: {
            operationId: randomUUID(),
            actorId,
            reasonCode: 'batch_preparation_started',
            note: 'Production started',
          },
        },
      },
    );
    const lifecycle = createFulfillmentLifecycleService({ clock });
    const againstLifecycle = await Promise.allSettled([
      lifecycle.transition(
        {
          fulfillmentId: evening.fulfillments[0].fulfillmentId,
          operationId: randomUUID(),
          expectedVersion: 0,
          status: 'prepared',
        },
        actorId,
      ),
      service.correctDeliveryDetails(
        {
          ...correction,
          fulfillmentId: evening.fulfillments[0].fulfillmentId,
          operationId: randomUUID(),
          expectedVersion: 0,
          note: 'Correct recipient during preparation',
          recipientName: 'Evening Recipient',
        },
        actorId,
      ),
    ]);
    expect(againstLifecycle.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(againstLifecycle.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(
      await Fulfillment.findOne({ fulfillmentId: evening.fulfillments[0].fulfillmentId }).lean(),
    ).toMatchObject({ __v: 1 });
  });

  it('requires operation authority to append purchase outcomes and trusted payment evidence', async () => {
    const orderId = randomUUID();
    const payment = {
      orderId,
      paymentId: randomUUID(),
      operationId: randomUUID(),
      eventType: 'failure_observed',
      providerAttemptId: 'synthetic-attempt',
      source: 'trusted_provider_adapter',
      occurredAt: clock(),
    };
    const purchase = {
      orderId,
      customerId: new mongoose.Types.ObjectId(),
      eventKey: 'f'.repeat(64),
      eventType: 'purchase_expired',
      occurredAt: clock(),
      details: { status: 'expired' },
    };
    for (const [Model, values] of [
      [PaymentEvent, payment],
      [PurchaseEvent, purchase],
    ]) {
      await withCatalogTransaction(async (session) => {
        await expect(new Model(values).save({ session })).rejects.toThrow(/authorized domain/u);
        await expect(Model.insertMany([values], { session })).rejects.toThrow(/authorized domain/u);
      });
      expect(await Model.countDocuments({ orderId })).toBe(0);
    }
  });

  it('persists immutable snapshots, deterministic groups, unique indexes and complete BSON bounds', async () => {
    const service = createOrderPersistenceService({ clock });
    const prepared = preparedOrder({});
    const result = await service.persistPreparedOrder(prepared);
    expect(result.order.orderNumber).toBe('GM-20261214-000001');
    expect(result.order.status).toBe('pending_payment');
    expect(result.fulfillments).toHaveLength(1);
    expect(result.fulfillments[0]).toMatchObject({
      suffix: 'F01',
      status: 'planned',
      deliveryDate: dates[0],
      slot: 'morning',
    });
    expect(
      calculateBsonSize(result.order.toObject({ depopulate: true, transform: false })),
    ).toBeLessThan(8 * 1024 * 1024);
    expect(
      calculateBsonSize(result.fulfillments[0].toObject({ depopulate: true, transform: false })),
    ).toBeLessThan(2 * 1024 * 1024);

    const persistedOrder = await Order.findById(result.order._id);
    persistedOrder.termsSnapshot.lines[0].unitPricePaise = 99;
    await expect(persistedOrder.save()).rejects.toThrow(/immutable/u);
    const persistedFulfillment = await Fulfillment.findById(result.fulfillments[0]._id);
    persistedFulfillment.items[0].quantity = 99;
    await expect(persistedFulfillment.save()).rejects.toThrow(/immutable/u);
    await expect(
      Order.updateOne(
        { _id: result.order._id },
        { $set: { 'termsSnapshot.lines.0.unitPricePaise': 1 } },
      ),
    ).rejects.toThrow(/versioned/u);

    const orderIndexes = await Order.collection.indexes();
    const fulfillmentIndexes = await Fulfillment.collection.indexes();
    expect(orderIndexes.find((index) => index.name === 'orders_number_unique')).toBeUndefined();
    expect(orderIndexes.find((index) => index.key.orderNumber === 1)?.unique).toBe(true);
    expect(
      orderIndexes.find((index) => index.name === 'orders_one_active_purchase_per_customer'),
    ).toMatchObject({
      unique: true,
      partialFilterExpression: { activeCustomerId: { $type: 'objectId' } },
    });
    expect(
      fulfillmentIndexes.find((index) => index.name === 'fulfillment_order_physical_group_unique')
        ?.unique,
    ).toBe(true);
  });

  it('rejects direct persisted order, fulfillment, and payment lifecycle changes', async () => {
    const prepared = preparedOrder({ paymentMethod: 'online' });
    const persisted = await createOrderPersistenceService({ clock }).persistPreparedOrder(prepared);
    const orderId = persisted.order.orderId;
    const fulfillmentId = persisted.fulfillments[0].fulfillmentId;
    const paymentId = randomUUID();
    await Payment.collection.insertOne({
      paymentId,
      orderId,
      customerId: persisted.order.customerId,
      method: 'online',
      status: 'pending',
      currency: 'INR',
      amountPaise: 5000,
      attempt: 1,
      operationId: randomUUID(),
      createdAt: clock(),
      updatedAt: clock(),
    });

    const fulfillment = await Fulfillment.findOne({ fulfillmentId });
    fulfillment.status = 'preparing';
    await expect(fulfillment.save()).rejects.toThrow(/authorized domain transaction/u);
    const scheduled = await Fulfillment.findOne({ fulfillmentId }).lean();
    expect(scheduled).toMatchObject({ status: 'planned', __v: 0 });
    expect(scheduled.productionCommittedAt).toBeNull();

    const commitmentForgery = await Fulfillment.findOne({ fulfillmentId });
    commitmentForgery.productionCommittedAt = clock();
    commitmentForgery.productionCommitment = {
      operationId: randomUUID(),
      actorId: new mongoose.Types.ObjectId(),
      reasonCode: 'batch_preparation_started',
      note: 'Unauthorized direct update',
    };
    commitmentForgery.timestamps.push({ status: 'preparing', at: clock() });
    await expect(commitmentForgery.save()).rejects.toThrow(/authorized domain transaction/u);
    expect(await Fulfillment.findOne({ fulfillmentId }).lean()).toMatchObject({
      status: 'planned',
      productionCommittedAt: null,
      productionCommitment: { operationId: null, actorId: null },
    });

    const order = await Order.findOne({ orderId });
    order.status = 'confirmed';
    await expect(order.save()).rejects.toThrow(/authorized domain transaction/u);
    expect(await Order.findOne({ orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'pending',
    });
    const acceptanceForgery = await Order.findOne({ orderId });
    acceptanceForgery.acceptedAt = clock();
    await expect(acceptanceForgery.save()).rejects.toThrow(/authorized domain transaction/u);
    const expiryQueueForgery = await Order.findOne({ orderId });
    expiryQueueForgery.expiryQueueState = 'deferred';
    expiryQueueForgery.expiryQueueNextAttemptAt = clock();
    expiryQueueForgery.expiryQueueAttemptCount = 7;
    expiryQueueForgery.expiryQueueDeferralClass = 'capacity_drift';
    expiryQueueForgery.expiryQueueReasonCode = 'CAPACITY_SOURCE_DRIFT';
    await expect(expiryQueueForgery.save()).rejects.toThrow(/authorized domain transaction/u);
    expect(await Order.findOne({ orderId }).lean()).toMatchObject({
      expiryQueueState: 'pending',
      expiryQueueNextAttemptAt: null,
      expiryQueueAttemptCount: 0,
      expiryQueueDeferralClass: null,
      expiryQueueReasonCode: null,
    });
    const methodForgery = await Order.findOne({ orderId });
    methodForgery.paymentMethod = 'cod';
    await expect(methodForgery.save()).rejects.toThrow();
    expect((await Order.findOne({ orderId }).lean()).paymentMethod).toBe('online');

    const payment = await Payment.findOne({ paymentId });
    payment.verifiedAmountPaise = 5000;
    payment.verifiedCurrency = 'INR';
    payment.verificationEvidenceDigest = 'a'.repeat(64);
    await expect(payment.save()).rejects.toThrow(/authorized domain transaction/u);
    expect(await Payment.findOne({ paymentId }).lean()).toMatchObject({ status: 'pending' });
    const statusForgery = await Payment.findOne({ paymentId });
    statusForgery.status = 'captured';
    await expect(statusForgery.save()).rejects.toThrow(/authorized domain transaction/u);
    expect(await Payment.findOne({ paymentId }).lean()).toMatchObject({ status: 'pending' });
    const attemptForgery = await Payment.findOne({ paymentId });
    attemptForgery.attempt = 2;
    await expect(attemptForgery.save()).rejects.toThrow();
    expect((await Payment.findOne({ paymentId }).lean()).attempt).toBe(1);
  });

  it('rejects direct document updates, replacements, bulk writes, and deletion of purchase records', async () => {
    const persisted = await createOrderPersistenceService({ clock }).persistPreparedOrder(
      preparedOrder({}),
    );
    const fulfillment = persisted.fulfillments[0];
    const paymentId = randomUUID();
    await Payment.collection.insertOne({
      paymentId,
      orderId: persisted.order.orderId,
      customerId: persisted.order.customerId,
      method: 'online',
      status: 'pending',
      currency: 'INR',
      amountPaise: 5000,
      attempt: 1,
      operationId: randomUUID(),
      createdAt: clock(),
      updatedAt: clock(),
    });

    const currentFulfillment = await Fulfillment.findById(fulfillment._id);
    await expect(currentFulfillment.updateOne({ $set: { status: 'delivered' } })).rejects.toThrow();
    await expect(
      withCatalogTransaction((session) =>
        Fulfillment.updateOne(
          { _id: fulfillment._id, status: 'planned', __v: fulfillment.__v },
          {
            $set: { status: 'scheduled', updatedAt: clock() },
            $push: { timestamps: { status: 'scheduled', at: clock() } },
            $inc: { __v: 1 },
          },
          { session, runValidators: true, timestamps: false },
        ),
      ),
    ).rejects.toThrow(/authorized domain transaction/u);
    await expect(
      Fulfillment.replaceOne({ _id: fulfillment._id }, currentFulfillment.toObject()),
    ).rejects.toThrow(/versioned lifecycle/u);
    await expect(
      Order.bulkWrite([{ deleteOne: { filter: { orderId: persisted.order.orderId } } }]),
    ).rejects.toThrow(/versioned document/u);
    await expect(
      Order.insertMany([{ ...persisted.order.toObject(), _id: new mongoose.Types.ObjectId() }]),
    ).rejects.toThrow(/insertMany/u);

    await expect(persisted.order.deleteOne()).rejects.toThrow();
    await expect(persisted.order.updateOne({ $set: { status: 'confirmed' } })).rejects.toThrow();
    await expect(Order.deleteOne({ orderId: persisted.order.orderId })).rejects.toThrow(
      /cannot be deleted/u,
    );
    await expect(currentFulfillment.deleteOne()).rejects.toThrow();
    await expect(Fulfillment.deleteMany({ orderId: persisted.order.orderId })).rejects.toThrow(
      /cannot be deleted/u,
    );
    const payment = await Payment.findOne({ paymentId });
    await expect(payment.deleteOne()).rejects.toThrow();
    payment.status = 'captured';
    await expect(payment.save()).rejects.toThrow(/authorized domain transaction/u);
    expect(await Payment.findOne({ paymentId }).lean()).toMatchObject({ status: 'pending' });
    await expect(Payment.findOneAndDelete({ paymentId })).rejects.toThrow(
      /trusted validated document workflow/u,
    );
    expect(await Order.countDocuments({ orderId: persisted.order.orderId })).toBe(1);
    expect(await Fulfillment.countDocuments({ orderId: persisted.order.orderId })).toBe(1);
    expect(await Payment.countDocuments({ paymentId })).toBe(1);
  });

  it('keeps operational events append-only across document and query APIs', async () => {
    const eventId = randomUUID();
    const paymentId = randomUUID();
    const orderId = randomUUID();
    await PaymentEvent.collection.insertOne({
      eventId,
      paymentId,
      orderId,
      operationId: randomUUID(),
      eventType: 'attempt_created',
      amountPaise: 100,
      currency: 'INR',
      occurredAt: clock(),
      source: 'backend',
    });
    const event = await PaymentEvent.findOne({ eventId });
    event.reasonCode = 'tampered';
    await expect(event.save()).rejects.toThrow(/append-only/u);
    await expect(event.deleteOne()).rejects.toThrow(/cannot be deleted/u);
    await expect(PaymentEvent.deleteOne({ eventId })).rejects.toThrow(/append-only/u);
    expect(await PaymentEvent.countDocuments({ eventId })).toBe(1);
    expect((await PaymentEvent.findOne({ eventId }).lean()).reasonCode).toBeUndefined();
  });

  it('commits earlier production demand to one exact fulfillment and records an idempotent audit', async () => {
    const sharedProduct = productSnapshot({ index: 44 });
    const lines = ['morning', 'evening'].map((slot) => ({
      lineId: randomUUID(),
      type: 'daily',
      sourceId: randomUUID(),
      sourceRevision: 'price-revision-1',
      quantity: 1,
      unitPricePaise: 2500,
      displayName: 'Same product, distinct slot',
      deliveryDate: dates[0],
      slot,
      product: sharedProduct,
    }));
    const prepared = preparedOrder({ lines, paymentMethod: 'online' });
    const persisted = await createOrderPersistenceService({ clock }).persistPreparedOrder(prepared);
    await Order.collection.updateOne(
      { orderId: persisted.order.orderId },
      { $set: { status: 'confirmed', paymentState: 'captured', acceptedAt: clock() } },
    );
    const order = await Order.findOne({ orderId: persisted.order.orderId }).lean();
    for (const fulfillment of persisted.fulfillments) {
      await Fulfillment.collection.updateOne(
        { _id: fulfillment._id },
        {
          $set: { status: 'scheduled' },
          $push: { timestamps: { status: 'scheduled', at: clock() } },
          $inc: { __v: 1 },
        },
      );
    }
    const capacityService = createCapacityAllocationService({ clock });
    const demand = prepared.demand.variantDemand;
    await capacityService.prepareAuthorities(demand);
    await withCatalogTransaction((session) =>
      capacityService.consumeInTransaction({
        session,
        orderId: order.orderId,
        operationId: randomUUID(),
        inputDemand: demand,
        fulfillmentSources: capacitySourcesForFulfillments(persisted.fulfillments),
      }),
    );

    const lifecycle = createFulfillmentLifecycleService({ clock });
    const actorId = new mongoose.Types.ObjectId();
    const first = persisted.fulfillments.find((item) => item.slot === 'morning');
    const second = persisted.fulfillments.find((item) => item.slot === 'evening');
    const operationId = randomUUID();
    const commitFirst = () =>
      lifecycle.commitProduction(
        {
          fulfillmentId: first.fulfillmentId,
          operationId,
          expectedVersion: first.__v + 1,
          reasonCode: 'procurement_committed',
          note: 'Ingredients allocated to the morning production batch.',
        },
        actorId,
      );
    expect((await commitFirst()).idempotent).toBe(false);
    expect((await commitFirst()).idempotent).toBe(true);
    await expect(
      lifecycle.commitProduction(
        {
          fulfillmentId: first.fulfillmentId,
          operationId,
          expectedVersion: first.__v + 1,
          reasonCode: 'procurement_committed',
          note: 'A different request cannot reuse the commitment identity.',
        },
        actorId,
      ),
    ).rejects.toMatchObject({ code: 'FULFILLMENT_OPERATION_CONFLICT' });

    let allocation = await CapacityAllocation.findOne({ orderId: order.orderId }).lean();
    expect(allocation).toMatchObject({
      demandQuantity: 2,
      consumedQuantity: 2,
      committedQuantity: 1,
    });
    expect(allocation.fulfillmentSources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fulfillmentId: first.fulfillmentId,
          consumedQuantity: 1,
          committedQuantity: 1,
        }),
        expect.objectContaining({
          fulfillmentId: second.fulfillmentId,
          consumedQuantity: 1,
          committedQuantity: 0,
        }),
      ]),
    );
    expect(
      await CapacityAuthority.findOne({ productId: sharedProduct.productId }).lean(),
    ).toMatchObject({
      consumedQuantity: 2,
      committedQuantity: 1,
    });
    expect(
      await CapacityAllocationEvent.find({ orderId: order.orderId, eventType: 'committed' }).lean(),
    ).toEqual([expect.objectContaining({ fulfillmentId: first.fulfillmentId, quantity: 1 })]);
    expect(await FulfillmentEvent.findOne({ operationId }).lean()).toMatchObject({
      fulfillmentId: first.fulfillmentId,
      eventType: 'production_commitment',
      reasonCode: 'procurement_committed',
      actorId,
      resultingVersion: 2,
    });
    expect(await Fulfillment.findOne({ fulfillmentId: first.fulfillmentId }).lean()).toMatchObject({
      status: 'scheduled',
      productionCommittedAt: clock(),
      productionCommitment: { actorId, reasonCode: 'procurement_committed' },
    });
    expect(await Fulfillment.findOne({ fulfillmentId: second.fulfillmentId }).lean()).toMatchObject(
      {
        status: 'scheduled',
        productionCommittedAt: null,
      },
    );

    const client = mongoose.connection.getClient();
    let releasePromise;
    let releaseRaceStarted = false;
    const racingLifecycle = createFulfillmentLifecycleService({
      failureInjector: async (stage) => {
        if (stage !== 'after_capacity_commit' || releaseRaceStarted) return;
        releaseRaceStarted = true;
        let onCommand;
        const writeStarted = new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            client.off('commandStarted', onCommand);
            reject(new Error('Timed out waiting for the concurrent capacity release write.'));
          }, 10_000);
          onCommand = (event) => {
            if (
              event.databaseName === 'greenmince_auth_test' &&
              event.commandName === 'update' &&
              event.command.update === 'capacityAuthorities' &&
              event.command.lsid
            ) {
              clearTimeout(timeout);
              client.off('commandStarted', onCommand);
              resolve();
            }
          };
          client.on('commandStarted', onCommand);
        });
        releasePromise = withCatalogTransaction((session) =>
          capacityService.releaseConsumedInTransaction({
            session,
            orderId: order.orderId,
            operationId: randomUUID(),
          }),
        ).then(
          (result) => ({ status: 'fulfilled', result }),
          (error) => ({ status: 'rejected', error }),
        );
        await writeStarted;
      },
    });
    const commitRace = await Promise.allSettled([
      racingLifecycle.transition(
        {
          fulfillmentId: second.fulfillmentId,
          operationId: randomUUID(),
          expectedVersion: second.__v + 1,
          status: 'preparing',
        },
        actorId,
      ),
    ]);
    const releaseRace = await releasePromise;
    expect(
      releaseRaceStarted,
      JSON.stringify(
        commitRace.map((result) => ({
          status: result.status,
          code: result.reason?.code,
          message: result.reason?.message,
        })),
      ),
    ).toBe(true);
    expect(
      releaseRace.status === 'fulfilled' || releaseRace.error?.code === 'CAPACITY_TRANSITION_EMPTY',
    ).toBe(true);
    allocation = await CapacityAllocation.findOne({ orderId: order.orderId }).lean();
    const finalAuthority = await CapacityAuthority.findOne({
      productId: sharedProduct.productId,
    }).lean();
    const finalSecondFulfillment = await Fulfillment.findOne({
      fulfillmentId: second.fulfillmentId,
    }).lean();
    if (commitRace[0].status === 'fulfilled') {
      expect(finalSecondFulfillment).toMatchObject({
        status: 'preparing',
        productionCommittedAt: expect.any(Date),
      });
      expect(finalAuthority).toMatchObject({ consumedQuantity: 2, committedQuantity: 2 });
      expect(allocation).toMatchObject({ releasedQuantity: 0, committedQuantity: 2 });
      expect(await FulfillmentEvent.countDocuments({ orderId: order.orderId })).toBe(2);
    } else {
      expect(commitRace[0].reason).toMatchObject({ code: 'CAPACITY_COMMITMENT_CONFLICT' });
      expect(finalSecondFulfillment).toMatchObject({
        status: 'scheduled',
        productionCommittedAt: null,
      });
      expect(finalAuthority).toMatchObject({ consumedQuantity: 1, committedQuantity: 1 });
      expect(allocation).toMatchObject({ releasedQuantity: 1, committedQuantity: 1 });
      expect(await FulfillmentEvent.countDocuments({ orderId: order.orderId })).toBe(1);
    }
    const reconciliation = await withCatalogTransaction((session) =>
      capacityService.reconcileInTransaction({
        session,
        identity: { ...demand[0], productId: sharedProduct.productId },
      }),
    );
    expect(reconciliation.consistent).toBe(true);
  });

  it('rolls back order, fulfillment and daily sequence together on a failed transaction', async () => {
    const service = createOrderPersistenceService({ clock });
    await expect(
      service.persistPreparedOrder(preparedOrder({ index: 2 }), {
        afterPersist: async () => {
          throw new Error('injected transaction failure');
        },
      }),
    ).rejects.toThrow('injected transaction failure');
    expect(await Order.countDocuments()).toBe(0);
    expect(await Fulfillment.countDocuments()).toBe(0);
    expect((await OrderSequence.findById('2026-12-14').lean()).nextSequence).toBe(0);
    expect(await PurchaseSnapshotBucket.countDocuments()).toBe(0);
    const committed = await service.persistPreparedOrder(preparedOrder({ index: 3 }));
    expect(await PurchaseSnapshotBucket.countDocuments()).toBe(1);
    expect(committed.order.orderNumber).toBe('GM-20261214-000001');
  });

  it('allocates unique daily order numbers under concurrent creation and uses IST creation date', async () => {
    const service = createOrderPersistenceService({
      clock: () => new Date('2026-12-13T18:30:00.000Z'),
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        service.persistPreparedOrder(preparedOrder({ index: index + 10 })),
      ),
    );
    const numbers = results.map((result) => result.order.orderNumber).sort();
    expect(numbers).toEqual([
      'GM-20261214-000001',
      'GM-20261214-000002',
      'GM-20261214-000003',
      'GM-20261214-000004',
      'GM-20261214-000005',
    ]);
    expect(await Order.countDocuments()).toBe(5);
    expect((await OrderSequence.findById('2026-12-14').lean()).nextSequence).toBe(5);
  });

  it('uses the prior IST date immediately before midnight and refuses sequence reuse after exhaustion', async () => {
    const priorDay = createOrderPersistenceService({
      clock: () => new Date('2026-12-13T18:29:59.999Z'),
    });
    const result = await priorDay.persistPreparedOrder(preparedOrder({ index: 30 }));
    expect(result.order.orderNumber).toBe('GM-20261213-000001');
    await OrderSequence.updateOne({ _id: '2026-12-13' }, { $set: { nextSequence: 999_999 } });
    const nextAttempt = createOrderPersistenceService({
      clock: () => new Date('2026-12-13T18:29:59.999Z'),
    });
    await expect(
      nextAttempt.persistPreparedOrder(preparedOrder({ index: 31 })),
    ).rejects.toMatchObject({
      code: 'ORDER_SEQUENCE_EXHAUSTED',
    });
    expect(await Order.countDocuments()).toBe(1);
    expect((await OrderSequence.findById('2026-12-13').lean()).nextSequence).toBe(999_999);
  });

  it('recovers the durable order after an unknown transaction commit result', async () => {
    const transaction = async (work) => {
      const committed = await withCatalogTransaction(work);
      const unknown = new Error('commit result was not received');
      unknown.hasErrorLabel = (label) => label === 'UnknownTransactionCommitResult';
      unknown.committedResult = committed;
      throw unknown;
    };
    const service = createOrderPersistenceService({ transaction, clock });
    const prepared = preparedOrder({ index: 44 });
    const result = await service.persistPreparedOrder(prepared);
    expect(result).toMatchObject({ recoveredUnknownCommit: true });
    expect(await PurchaseSnapshotBucket.countDocuments({ orderId: result.order.orderId })).toBe(1);
    expect(result.order.operationId).toBe(prepared.order.operationId);
    expect(result.fulfillments).toHaveLength(1);
    expect(await Order.countDocuments()).toBe(1);
  });

  it('requires guarded immutable snapshot creation and rejects foreign, missing and corrupt references', async () => {
    const service = createOrderPersistenceService({ clock });
    const first = await service.persistPreparedOrder(preparedOrder());
    const second = await service.persistPreparedOrder(preparedOrder({ index: 2 }));
    const { customerId, orderId } = first.order;
    const stored = await PurchaseSnapshotBucket.findOne({ orderId }).lean();
    expect(await PurchaseSnapshotBucket.collection.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'purchase_snapshot_bucket_unique', unique: true }),
      ]),
    );
    const entry = await PurchaseSnapshotBucket.findById(stored._id);
    for (const mutation of [
      () => entry.save(),
      () => entry.updateOne({ $set: { bucket: 1 } }),
      () => entry.deleteOne(),
      () => PurchaseSnapshotBucket.updateOne({ _id: entry._id }, { $set: { bucket: 1 } }),
      () => PurchaseSnapshotBucket.replaceOne({ _id: entry._id }, stored),
      () => PurchaseSnapshotBucket.bulkWrite([{ deleteOne: { filter: { _id: entry._id } } }]),
      () => PurchaseSnapshotBucket.deleteMany({ orderId }),
      () =>
        PurchaseSnapshotBucket.insertMany([
          { ...stored, _id: new mongoose.Types.ObjectId(), orderId: randomUUID() },
        ]),
    ])
      await expect(mutation()).rejects.toThrow(/protected|append-only/u);
    await withCatalogTransaction(async (session) => {
      const candidate = new PurchaseSnapshotBucket({
        customerId,
        orderId: randomUUID(),
        bucket: 0,
        products: stored.products,
      });
      await expect(candidate.save({ session })).rejects.toThrow(/authorized domain transaction/u);
    });
    expect(await PurchaseSnapshotBucket.findById(entry._id).lean()).toEqual(stored);
    const linePath = 'termsSnapshot.lines.0.productRef';
    // Synthetic out-of-band corruption exercises fail-closed reads beyond the ordinary model boundary.
    await Order.collection.updateOne(
      { orderId },
      { $set: { [linePath]: second.order.termsSnapshot.lines[0].productRef } },
    );
    await expect(service.readPurchaseComposition(customerId, orderId)).rejects.toMatchObject({
      code: 'PURCHASE_SNAPSHOT_INCONSISTENT',
    });
    await Order.collection.updateOne(
      { orderId },
      { $set: { [linePath]: first.order.termsSnapshot.lines[0].productRef } },
    );
    await PurchaseSnapshotBucket.collection.updateOne(
      { _id: stored._id },
      { $set: { 'products.0.ingredients.0.name': 'Changed after acceptance' } },
    );
    await expect(service.readPurchaseComposition(customerId, orderId)).rejects.toMatchObject({
      code: 'PURCHASE_SNAPSHOT_INCONSISTENT',
    });
    await PurchaseSnapshotBucket.collection.deleteOne({ _id: stored._id });
    await expect(service.readPurchaseComposition(customerId, orderId)).rejects.toMatchObject({
      code: 'PURCHASE_SNAPSHOT_INCONSISTENT',
    });
    expect(await service.readPurchaseComposition(customerId, second.order.orderId)).toBeNull();
  });

  it('reads historical embedded snapshots and preserves distinct revisions of one variant', async () => {
    const service = createOrderPersistenceService({ clock });
    const legacy = preparedOrder();
    const parent = new Order({
      ...legacy.order,
      orderNumber: 'GM-20261214-000099',
      createdBusinessDate: dates[0],
    });
    const group = new Fulfillment(legacy.fulfillments[0]);
    await parent.validate();
    await group.validate();
    // Fixture representing the earlier embedded layout. An authoritative new purchase always writes version two.
    await Order.collection.insertOne(parent.toObject());
    await Fulfillment.collection.insertOne(group.toObject());
    const embedded = await service.readPurchaseComposition(parent.customerId, parent.orderId);
    expect(embedded.lines[0].product.ingredients).toEqual(
      parent.termsSnapshot.lines[0].product.toObject().ingredients,
    );
    expect(embedded.fulfillments[0].items[0].ingredients).toEqual(
      group.items[0].toObject().ingredients,
    );
    expect(await PurchaseSnapshotBucket.countDocuments({ orderId: parent.orderId })).toBe(0);
    const customerDetail = await createCheckoutService({
      cartService: {},
      deliveryService: {},
      clock,
    }).getOwned(parent.customerId, parent.orderId);
    expect(customerDetail.items[0]).toMatchObject({
      type: 'daily',
      displayName: legacy.order.termsSnapshot.lines[0].displayName,
      product: { productName: legacy.order.termsSnapshot.lines[0].product.productName },
    });
    expect(JSON.stringify(customerDetail.items)).not.toMatch(/ingredients|productRef|productId/u);
    const daily = legacy.order.termsSnapshot.lines[0];
    const revised = {
      ...daily.product,
      compositionRevision: 'new-revision',
      ingredients: daily.product.ingredients.map((row) => ({
        ...row,
        name: 'Changed original display',
      })),
    };
    const different = { ...daily, lineId: randomUUID(), unitPricePaise: 3999, product: revised };
    const renamed = {
      ...different,
      lineId: randomUUID(),
      product: { ...revised, variantName: 'Different label' },
    };
    const purchase = await service.persistPreparedOrder(
      preparedOrder({ lines: [daily, different, renamed] }),
    );
    const recovered = await service.readPurchaseComposition(
      purchase.order.customerId,
      purchase.order.orderId,
    );
    expect(recovered.lines.map((row) => row.product.variantName)).toEqual([
      daily.product.variantName,
      revised.variantName,
      'Different label',
    ]);
    expect(recovered.fulfillments).toHaveLength(1);
    expect(recovered.fulfillments[0].items).toHaveLength(3);
    expect(recovered.lines[0].product.ingredients[0].name).toBe(daily.product.ingredients[0].name);
    expect(recovered.lines[1].product.ingredients[0].name).toBe('Changed original display');
  });

  it('persists expanded weekly and Combo Offer snapshots with exact original allocations', async () => {
    const weekly = {
      lineId: randomUUID(),
      type: 'weekly',
      sourceId: randomUUID(),
      sourceRevision: 'weekly-revision-1',
      quantity: 2,
      unitPricePaise: 35_003,
      displayName: 'Five day pack',
      deliveryWeek: dates[0],
      mealPeriod: 'breakfast',
      selections: dates.map((deliveryDate, index) => ({
        deliveryDate,
        slot: 'morning',
        unitsPerOffer: index + 1,
        product: productSnapshot({ index: 60 + index, ingredientCount: 8 }),
      })),
    };
    const combo = {
      lineId: randomUUID(),
      type: 'combo',
      sourceId: randomUUID(),
      sourceRevision: 'combo-revision-1',
      quantity: 2,
      unitPricePaise: 12_345,
      displayName: 'Seasonal combo',
      deliveryDate: dates[4],
      slot: 'evening',
      components: Array.from({ length: 20 }, (_, index) => ({
        componentId: randomUUID(),
        quantityPerOffer: index + 1,
        product: productSnapshot({ index: 80 + index, ingredientCount: 4 }),
      })),
    };
    const prepared = preparedOrder({ lines: [weekly, combo], index: 50 });
    const result = await createOrderPersistenceService({ clock }).persistPreparedOrder(prepared);
    const persisted = result.order.termsSnapshot.lines;
    expect(persisted[0].weeklyDailyAllocations).toMatchObject([
      { deliveryDate: dates[0], unitMerchandisePaise: 7001, merchandisePaise: 14_002 },
      { deliveryDate: dates[1], unitMerchandisePaise: 7001, merchandisePaise: 14_002 },
      { deliveryDate: dates[2], unitMerchandisePaise: 7001, merchandisePaise: 14_002 },
      { deliveryDate: dates[3], unitMerchandisePaise: 7000, merchandisePaise: 14_000 },
      { deliveryDate: dates[4], unitMerchandisePaise: 7000, merchandisePaise: 14_000 },
    ]);
    expect(persisted[1].components).toHaveLength(20);
    expect(result.fulfillments).toHaveLength(6);
    expect(result.fulfillments.at(-1).items).toHaveLength(20);
    expect(result.fulfillments.at(-1).financialAllocation.merchandisePaise).toBe(12_345 * 2);
    expect(result.fulfillments.at(-2).financialAllocation.merchandisePaise).toBe(14_000);
    const adminDetail = await createAdminOrdersService({ clock }).detail(result.order.orderId);
    const customerService = createCheckoutService({ cartService: {}, deliveryService: {}, clock });
    const customerById = await customerService.getOwned(
      result.order.customerId,
      result.order.orderId,
    );
    const customerByNumber = await customerService.getOwnedByOrderNumber(
      result.order.customerId,
      result.order.orderNumber,
    );
    expect(customerByNumber.items).toEqual(customerById.items);
    expect(customerById.items).toMatchObject([
      {
        type: 'weekly',
        unitPricePaise: 35_003,
        lineTotalPaise: 70_006,
        dailyAllocations: expect.arrayContaining([
          { deliveryDate: dates[0], unitMerchandisePaise: 7001, merchandisePaise: 14_002 },
        ]),
      },
      { type: 'combo', unitPricePaise: 12_345, lineTotalPaise: 24_690 },
    ]);
    expect(JSON.stringify(customerById.items)).not.toMatch(
      /ingredients|productRef|productId|sourceId/u,
    );
    expect((await customerService.getHistory(result.order.customerId)).items[0]).not.toHaveProperty(
      'items',
    );
    expect((await Order.findOne({ orderId: result.order.orderId }).lean()).status).toBe(
      result.order.status,
    );
    expect(adminDetail.commercial.lines[0]).toMatchObject({
      type: 'weekly',
      quantity: 2,
      originalQuantity: 2,
      remainingQuantity: 2,
      selections: expect.arrayContaining([
        expect.objectContaining({
          product: expect.objectContaining({ productName: 'Product 60' }),
        }),
      ]),
    });
    expect(adminDetail.commercial.lines[1]).toMatchObject({
      type: 'combo',
      quantity: 2,
      unitPricePaise: 12_345,
      components: expect.arrayContaining([
        expect.objectContaining({
          product: expect.objectContaining({ productName: 'Product 80' }),
        }),
      ]),
    });
    expect(
      adminDetail.fulfillments.find((fulfillment) => fulfillment.slot === 'evening').items,
    ).toHaveLength(20);
  });

  it.each(['repeated products', 'distinct products'])(
    'persists a bounded maximum-composition checkout expansion with %s',
    async (shape) => {
      const repeated = shape === 'repeated products';
      const ingredients = productSnapshot({ ingredientCount: 50 }).ingredients.map((row, i) => ({
        ...row,
        name: '米'.repeat(repeated ? 10 : 98) + String(i).padStart(2, '0'),
      }));
      const products = Array.from({ length: repeated ? 20 : 120 }, (_, i) => ({
        ...productSnapshot({ index: i }),
        ingredients,
      }));
      const productsPerOffer = 20;
      const lines = Array.from({ length: repeated ? 98 : 6 }, (_, index) => ({
        lineId: randomUUID(),
        type: 'combo',
        sourceId: randomUUID(),
        sourceRevision: 'c'.repeat(64),
        quantity: 10,
        unitPricePaise: 5000,
        displayName: `Combo ${index}`,
        deliveryDate: dates[0],
        slot: 'noon',
        components: Array.from({ length: productsPerOffer }, (_, i) => ({
          product: products[(index * productsPerOffer + i) % products.length],
          componentId: randomUUID(),
          quantityPerOffer: 1,
        })),
      }));
      if (repeated) {
        const common = { quantity: 10, unitPricePaise: 2500, sourceRevision: 'a'.repeat(64) };
        lines.push(
          {
            ...common,
            lineId: randomUUID(),
            type: 'daily',
            sourceId: String(products[0].productId),
            quantity: 100,
            displayName: products[0].productName,
            product: products[0],
            deliveryDate: dates[0],
            slot: 'noon',
          },
          {
            ...common,
            lineId: randomUUID(),
            type: 'weekly',
            sourceId: randomUUID(),
            displayName: 'Lunch pack',
            deliveryWeek: dates[0],
            mealPeriod: 'lunch',
            selections: dates.map((deliveryDate) => ({
              deliveryDate,
              slot: 'noon',
              unitsPerOffer: 1,
              product: products[0],
            })),
          },
        );
      }
      const commercial = (name, variantName, pricePaise, quantityUnit, product) => ({
        name,
        variantName,
        pricePaise,
        quantityAmount: product ? 500 : 1,
        quantityUnit,
        dietaryClassification: product ? 'vegetarian' : 'unspecified',
        allergenStatus: 'unknown',
        ingredients: product?.ingredients.map((row) => row.name) ?? [],
        revision: 'a'.repeat(64),
      });
      const component = (product) => ({
        productId: product.productId,
        variantId: product.variantId,
        commercial: commercial(product.productName, product.variantName, 2500, 'g', product),
      });
      const prepared = preparedOrder({ lines });
      const cart = new Cart({
        customerId: prepared.order.customerId,
        cartId: prepared.order.cartSelection.cartId,
        expiresAt: clock(),
        lines: lines.map((line) => {
          const common = {
            lineId: line.lineId,
            type: line.type,
            quantity: line.quantity,
            acknowledgedAt: clock(),
          };
          if (line.type === 'daily')
            return {
              ...common,
              ...component(line.product),
              deliveryDate: line.deliveryDate,
              slot: line.slot,
            };
          if (line.type === 'weekly')
            return {
              ...common,
              packageId: line.sourceId,
              deliveryWeek: line.deliveryWeek,
              mealPeriod: line.mealPeriod,
              commercial: commercial(line.displayName, 'Package', line.unitPricePaise, 'package'),
              selections: line.selections.map((row) => ({
                ...component(row.product),
                deliveryDate: row.deliveryDate,
              })),
            };
          return {
            ...common,
            comboId: line.sourceId,
            deliveryDate: line.deliveryDate,
            slot: line.slot,
            commercial: commercial(line.displayName, 'Combo', line.unitPricePaise, 'combo'),
            components: line.components.map(({ product, quantityPerOffer }) => ({
              ...component(product),
              name: product.productName,
              variantName: product.variantName,
              quantity: quantityPerOffer,
            })),
          };
        }),
      });
      await cart.validate();
      const lineBytes = Buffer.byteLength(JSON.stringify(cart.lines));
      expect(lineBytes).toBeLessThan(CART_MAX_LINE_DATA_BYTES);
      const wireBytes = (value) => mongoose.mongo.BSON.serialize(value).byteLength;
      const cartBytes = wireBytes(cart.toObject());
      cart.purchaseProtection = {
        orderId: prepared.order.orderId,
        cartId: cart.cartId,
        originalVersion: 0,
        protectedAt: clock(),
        lines: cart.lines.map((line) => ({
          lineId: line.lineId,
          quantity: line.quantity,
          digest: digestCartLine(line),
        })),
      };
      await cart.validate();
      const protectedCartBytes = wireBytes(cart.toObject());
      const order = new Order({
        ...prepared.order,
        orderNumber: 'GM-20261214-000001',
        createdBusinessDate: dates[0],
      });
      const orderBytes = wireBytes(order.toObject());
      const groupBytes = Math.max(
        ...prepared.fulfillments.map((row) => wireBytes(new Fulfillment(row).toObject())),
      );
      console.info('STEP26_6B_BSON', {
        shape,
        lines: lines.length,
        lineBytes,
        cartBytes,
        protectedCartBytes,
        orderBytes,
        groupBytes,
      });
      if (repeated) expect(orderBytes).toBeGreaterThan(ORDER_BSON_MAX_BYTES);
      else {
        expect(orderBytes).toBeLessThan(ORDER_BSON_MAX_BYTES);
        expect(groupBytes).toBeGreaterThan(FULFILLMENT_BSON_MAX_BYTES);
      }
      const service = createOrderPersistenceService({ clock });
      const { order: pending } = await service.persistPreparedOrder(prepared);
      const { orderId, customerId } = pending;
      const sizes = async (Model) =>
        (
          await Model.aggregate([
            { $match: { orderId } },
            { $project: { _id: 0, bytes: { $bsonSize: '$$ROOT' } } },
          ])
        ).map((row) => row.bytes);
      const parentSizes = await sizes(Order);
      const groupSizes = await sizes(Fulfillment);
      const bucketSizes = await sizes(PurchaseSnapshotBucket);
      console.info('STEP26_6C_PERSISTED_BSON', {
        shape,
        order: parentSizes[0],
        largestFulfillment: Math.max(...groupSizes),
        buckets: bucketSizes.length,
        largestBucket: Math.max(...bucketSizes),
        totalBucketBytes: bucketSizes.reduce((a, b) => a + b, 0),
      });
      const persistedGroup = await Fulfillment.findOne({ orderId, deliveryDate: dates[0] }).lean();
      const administratorView = await fulfillmentOperationView(persistedGroup);
      expect(JSON.stringify(administratorView)).not.toContain('productRef');
      if (repeated) expect(administratorView.items[0].ingredients).toHaveLength(50);
      else {
        expect(administratorView.itemDetails).toBe('summary');
        expect(administratorView.items).toHaveLength(120);
        expect(wireBytes(administratorView)).toBeLessThan(FULFILLMENT_BSON_MAX_BYTES);
      }
      expect(parentSizes).toHaveLength(1);
      expect(parentSizes[0]).toBeLessThan(ORDER_BSON_MAX_BYTES);
      expect(Math.max(...groupSizes)).toBeLessThan(FULFILLMENT_BSON_MAX_BYTES);
      expect(Math.max(...bucketSizes)).toBeLessThan(1024 * 1024);
      expect(bucketSizes).toHaveLength(Math.ceil(products.length / 16));
      const buckets = await PurchaseSnapshotBucket.find({ orderId, customerId }).lean();
      expect(buckets.flatMap((row) => row.products)).toHaveLength(products.length);
      const recovered = await service.readPurchaseComposition(customerId, orderId);
      expect(
        await service.readPurchaseComposition(new mongoose.Types.ObjectId(), orderId),
      ).toBeNull();
      expect(pending.termsSnapshot.financial.totalPaise).toBe(prepared.financial.totalPaise);
      expect(
        recovered.lines.map((line) => [line.lineId, line.unitPricePaise, line.quantity]),
      ).toEqual(lines.map((line) => [line.lineId, line.unitPricePaise, line.quantity]));
      expect(recovered.lines[0].components[0].product.ingredients).toEqual(
        prepared.order.termsSnapshot.lines[0].components[0].product.ingredients,
      );
      expect(capacitySourcesForFulfillments(recovered.fulfillments)).toEqual(
        capacitySourcesForFulfillments(prepared.fulfillments),
      );
      for (const group of recovered.fulfillments) {
        const original = prepared.fulfillments.find(
          (item) => item.fulfillmentId === group.fulfillmentId,
        );
        expect(group.financialAllocation).toEqual(original.financialAllocation);
        expect(group.items[0].ingredients).toEqual(original.items[0].ingredients);
      }
      expect((await OrderSequence.findById(dates[0])).nextSequence).toBe(1);
    },
    60_000,
  );

  it('measures a representative maximum-line and high-composition order below configured document limits', async () => {
    const lines = Array.from({ length: 100 }, (_, index) => {
      const product = productSnapshot({ index, ingredientCount: 50 });
      return {
        lineId: randomUUID(),
        type: 'daily',
        sourceId: String(product.productId),
        sourceRevision: 'c'.repeat(64),
        quantity: 100,
        unitPricePaise: 10_000_000,
        displayName: `Fresh product ${index}`,
        deliveryDate: dates[0],
        slot: 'morning',
        product,
      };
    });
    const prepared = preparedOrder({ lines, index: 99 });
    const order = new Order({
      ...prepared.order,
      orderNumber: 'GM-20261214-000001',
      createdBusinessDate: '2026-12-14',
    });
    const fulfillment = new Fulfillment(prepared.fulfillments[0]);
    await order.validate();
    await fulfillment.validate();
    const orderBytes = calculateBsonSize(
      order.toObject({ depopulate: true, versionKey: true, transform: false }),
    );
    const fulfillmentBytes = calculateBsonSize(
      fulfillment.toObject({ depopulate: true, versionKey: true, transform: false }),
    );
    console.info(
      `STEP26_3F_MAX_ORDER_BSON_BYTES ${JSON.stringify({
        order: orderBytes,
        fulfillment: fulfillmentBytes,
      })}`,
    );
    expect(orderBytes).toBeGreaterThan(100_000);
    expect(orderBytes).toBeLessThan(8 * 1024 * 1024);
    expect(fulfillmentBytes).toBeGreaterThan(100_000);
    expect(fulfillmentBytes).toBeLessThan(2 * 1024 * 1024);
  }, 30_000);
});
