import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import Order from '../../../src/models/Order.js';
import Fulfillment from '../../../src/models/Fulfillment.js';
import Payment from '../../../src/models/Payment.js';
import PaymentEvent from '../../../src/models/PaymentEvent.js';
import {
  Cancellation,
  FinancialAdjustment,
  RefundObligation,
} from '../../../src/models/Cancellation.js';
import PurchaseSnapshotBucket from '../../../src/models/PurchaseSnapshotBucket.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import User from '../../../src/models/User.js';
import { createOrderPersistenceService } from '../../../src/modules/orders/orderPersistence.service.js';
import { prepareOrderFoundation } from '../../../src/modules/orders/orderPreparation.js';
import { digestCartValue } from '../../../src/utils/cart/cartSelection.js';
import { createAdminReportsService } from '../../../src/modules/reports/adminReports.service.js';
import { createAdminReportsController } from '../../../src/controllers/reports/adminReports.controller.js';
import { adminReportExportQuerySchemas } from '../../../src/validations/reports/adminReports.validation.js';
import { createAdminReportsRoutes } from '../../../src/routes/reports/adminReports.routes.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import { signAccessToken } from '../../../src/utils/auth/authTokens.js';
import { getBusinessDateTime } from '../../../src/utils/scheduling/businessTime.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;
const reportClock = () => new Date('2026-12-13T18:30:00.000Z');
const models = [
  User,
  Order,
  Fulfillment,
  Payment,
  PaymentEvent,
  PurchaseSnapshotBucket,
  Cancellation,
  FinancialAdjustment,
  RefundObligation,
];

function productSnapshot(name) {
  return {
    productId: new mongoose.Types.ObjectId(),
    variantId: randomUUID(),
    productName: name,
    variantName: `${name} old variant`,
    sellingAmount: '250',
    sellingUnit: 'g',
    sellingBaseQuantity: 250000,
    sellingBaseUnit: 'mg',
    dietaryClassification: 'vegetarian',
    allergenStatus: 'unknown',
    allergens: [],
    compositionRevision: 'historical-revision',
    ingredients: [],
  };
}

function preparedPurchase() {
  const productId = new mongoose.Types.ObjectId();
  const variantId = randomUUID();
  const deliveryDate = '2026-12-14';
  const address = {
    addressId: randomUUID(),
    type: 'home',
    recipientName: 'Fixture Recipient',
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
  return prepareOrderFoundation({
    lines: [
      {
        lineId: randomUUID(),
        type: 'daily',
        sourceId: randomUUID(),
        sourceRevision: 'fixture-price-1',
        quantity: 2,
        unitPricePaise: 2500,
        displayName: 'Historical Greens',
        deliveryDate,
        slot: 'morning',
        product: {
          productId,
          variantId,
          productName: 'Historical Greens',
          variantName: 'Old 500 g',
          sellingAmount: '500',
          sellingUnit: 'g',
          sellingBaseQuantity: 500000,
          sellingBaseUnit: 'mg',
          dietaryClassification: 'vegetarian',
          allergenStatus: 'unknown',
          allergens: [],
          compositionRevision: 'old-composition',
          ingredients: [],
        },
      },
    ],
    address,
    customer: {
      customerId: new mongoose.Types.ObjectId(),
      name: 'Fixture Customer',
      email: 'report-fixture@example.test',
    },
    cartSelection: {
      operationId: randomUUID(),
      cartId: randomUUID(),
      version: 1,
      selectionDigest: 'a'.repeat(64),
    },
    paymentMethod: 'online',
    deliveryFeeStatus: 'verified',
    deliveryFees: { [`${deliveryDate}:morning`]: 500 },
    taxTreatment: 'configured',
    taxConfigurationVersion: 'synthetic-test-config',
  });
}

async function exercisePersistedHttpRoutes(service) {
  const configuration = createEnabledAuthConfiguration();
  const now = new Date();
  const userId = new mongoose.Types.ObjectId();
  const session = {
    sessionId: randomBytes(32).toString('base64url'),
    context: 'admin',
    state: 'active',
    credentialVersion: 0,
    userId,
    absoluteExpiresAt: new Date(now.getTime() + 60 * 60_000),
  };
  const user = { _id: userId, role: 'admin', status: 'active', credentialVersion: 0 };
  const access = signAccessToken({ user, session, configuration: configuration.auth, now });
  const findSession = vi.spyOn(AuthSession, 'findOne').mockResolvedValue(session);
  const findUser = vi
    .spyOn(User, 'findById')
    .mockReturnValue({ select: () => Promise.resolve(user) });
  const app = express();
  app.use('/api/v1/admin/reports', createAdminReportsRoutes({ configuration, service }));
  const paths = [
    '/dashboard?from=2026-12-14&to=2026-12-14',
    '/sales?from=2026-12-14&to=2026-12-14',
    '/products?from=2026-12-14&to=2026-12-14',
    '/customers?from=2026-12-14&to=2026-12-14',
    '/deliveries?from=2026-12-14&to=2026-12-14',
    '/exports/dashboard.csv?from=2026-12-14&to=2026-12-14',
    '/exports/sales.csv?from=2026-12-14&to=2026-12-14',
    '/exports/products.csv?from=2026-12-14&to=2026-12-14',
    '/exports/customers.csv?from=2026-12-14&to=2026-12-14',
    '/exports/deliveries.csv?from=2026-12-14&to=2026-12-14',
  ];
  try {
    const before = await Promise.all(models.map((model) => model.countDocuments({})));
    const anonymous = await request(app).get('/api/v1/admin/reports/customers');
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers['cache-control']).toBe('private, no-store');
    const wrongContext = await request(app)
      .get('/api/v1/admin/reports/exports/customers.csv?from=2026-12-14&to=2026-12-14')
      .set('Cookie', `gm_customer_access=${access}`);
    expect(wrongContext.status).toBe(401);
    for (const path of paths) {
      const response = await request(app)
        .get(`/api/v1/admin/reports${path}`)
        .set('Cookie', `gm_admin_access=${access}`);
      expect(response.status, path).toBe(200);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.headers.pragma).toBe('no-cache');
      if (path.includes('.csv')) {
        expect(response.headers['content-type']).toContain('text/csv');
        expect(response.headers['content-disposition']).toMatch(
          /^attachment; filename="greenmince-/u,
        );
        expect(response.text).not.toContain('Fixture Recipient');
        expect(response.text).not.toContain('report-fixture@example.test');
        expect(response.text).not.toContain('+919876543210');
        expect(response.text).not.toContain('10 Green Street');
        if (path.startsWith('/exports/sales')) {
          expect(response.text).toContain('acceptedCommercial.acceptedPurchaseCount,1');
          expect(response.text).toContain('verifiedCaptures.amountPaise,5500');
        }
        if (path.startsWith('/exports/dashboard'))
          expect(response.text).toContain('purchases.accepted,1');
        if (path.startsWith('/exports/products'))
          expect(response.text).toContain('sourceQuantities.daily,2');
        if (path.startsWith('/exports/customers'))
          expect(response.text).toContain('activePurchasingCustomers,1');
        if (path.startsWith('/exports/deliveries'))
          expect(response.text).toContain('acceptedObligations,1');
      } else {
        const serialized = JSON.stringify(response.body);
        expect(serialized).not.toContain('Fixture Recipient');
        expect(serialized).not.toContain('report-fixture@example.test');
        expect(serialized).not.toContain('+919876543210');
        expect(serialized).not.toContain('10 Green Street');
      }
    }
    const after = await Promise.all(models.map((model) => model.countDocuments({})));
    expect(after).toEqual(before);
  } finally {
    findSession.mockRestore();
    findUser.mockRestore();
  }
}

suite('persisted administrator financial and product reports', () => {
  beforeAll(async () => {
    await connectTestDatabase();
    await Promise.all(models.map((model) => model.init()));
  });
  afterEach(async () => clearTestDatabase({ preserveIndexes: true }));
  afterAll(async () => disconnectTestDatabase());

  it('reports a valid persisted accepted purchase, verified capture and snapshot-backed demand', async () => {
    const prepared = preparedPurchase();
    const persistence = createOrderPersistenceService({ clock: reportClock });
    const persisted = await persistence.persistPreparedOrder(prepared);
    expect(
      await PurchaseSnapshotBucket.countDocuments({ orderId: persisted.order.orderId }),
    ).toBeGreaterThan(0);
    const acceptedAt = new Date('2026-12-14T05:00:00.000Z');
    await Order.collection.updateOne(
      { orderId: persisted.order.orderId },
      { $set: { status: 'confirmed', paymentState: 'captured', acceptedAt } },
    );
    await Fulfillment.collection.updateMany(
      { orderId: persisted.order.orderId },
      { $set: { status: 'scheduled' } },
    );
    const payment = new Payment({
      orderId: persisted.order.orderId,
      customerId: persisted.order.customerId,
      method: 'online',
      status: 'pending',
      currency: 'INR',
      amountPaise: 5500,
      attempt: 1,
      operationId: randomUUID(),
    });
    await payment.validate();
    const paymentRecord = payment.toObject();
    paymentRecord.status = 'captured';
    paymentRecord.capturedAt = acceptedAt;
    paymentRecord.verifiedAt = acceptedAt;
    paymentRecord.verifiedAmountPaise = 5500;
    paymentRecord.verifiedCurrency = 'INR';
    paymentRecord.verificationEvidenceDigest = 'b'.repeat(64);
    paymentRecord.createdAt = acceptedAt;
    paymentRecord.updatedAt = acceptedAt;
    await Payment.hydrate(paymentRecord).validate();
    await Payment.collection.insertOne(paymentRecord);

    const service = createAdminReportsService({ clock: reportClock });
    const purchaseDate = getBusinessDateTime(persisted.order.createdAt).businessDate;
    const dashboard = await service.dashboard({ from: purchaseDate, to: purchaseDate });
    expect(dashboard.purchases).toMatchObject({
      total: 1,
      accepted: 1,
      distinctPurchasingCustomers: 1,
    });
    expect(dashboard.commercial).toMatchObject({
      originalAcceptedMerchandisePaise: 5000,
      originalAcceptedDeliveryFeesPaise: 500,
      originalAcceptedCommercialPaise: 5500,
    });
    expect(dashboard.payments.verifiedCapturedPaise).toBe(5500);

    const sales = await service.sales({ from: '2026-12-14', to: '2026-12-14', groupBy: 'day' });
    expect(sales.groups[0]).toMatchObject({
      acceptedCommercial: {
        acceptedPurchaseCount: 1,
        merchandisePaise: 5000,
        deliveryFeesPaise: 500,
        byOfferingType: { dailyPaise: 5000 },
      },
      verifiedCaptures: { amountPaise: 5500, eventCount: 1 },
    });
    const products = await service.products({
      from: '2026-12-14',
      to: '2026-12-14',
      groupBy: 'day',
      limit: 20,
    });
    expect(products.groups).toHaveLength(1);
    expect(products.groups[0]).toMatchObject({
      productLabel: 'Historical Greens',
      variantLabel: 'Old 500 g',
      sellingBaseUnit: 'mg',
      originalAcceptedQuantity: 2,
      remainingObligationQuantity: 2,
      sourceQuantities: { daily: 2 },
      commercialAttribution: {
        originalAttributedPaise: 5000,
        adjustedAttributedPaise: 5000,
        state: 'complete',
      },
    });
    expect(JSON.stringify(products)).not.toContain('report-fixture@example.test');

    const customers = await service.customers({ from: '2026-12-14', to: '2026-12-14' });
    expect(customers.purchasing).toMatchObject({
      acceptedPurchaseCount: 1,
      activePurchasingCustomers: 1,
      firstTimePurchasingCustomers: 1,
      historicalRepeatPurchasingCustomers: 0,
      repeatCustomerRate: 0,
      averagePurchaseFrequency: 1,
    });
    expect(JSON.stringify(customers)).not.toContain(persisted.order.customerId.toString());

    const deliveries = await service.deliveries({
      from: '2026-12-14',
      to: '2026-12-14',
      groupBy: 'day',
      limit: 100,
    });
    expect(deliveries.groups).toContainEqual(
      expect.objectContaining({
        slot: 'morning',
        totalFulfillments: 1,
        acceptedObligations: 1,
        deliveredAcceptedObligations: 0,
        completionRate: 0,
      }),
    );

    const controller = createAdminReportsController({
      service,
      schemas: { exports: adminReportExportQuerySchemas },
    });
    const csvResponse = {
      status(_status) {
        return this;
      },
      set() {
        return this;
      },
      send(body) {
        this.body = body;
        return this;
      },
    };
    await controller.exportCsv(
      {
        params: { reportType: 'customers' },
        query: { from: '2026-12-14', to: '2026-12-14' },
      },
      csvResponse,
      (error) => {
        throw error;
      },
    );
    expect(csvResponse.body.toString('utf8')).toContain('activePurchasingCustomers,1');
    await exercisePersistedHttpRoutes(service);
  });

  it('preserves partial weekly source scope and exact daily/weekly cancellation quantities while keeping Combo revenue unavailable', async () => {
    const week = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
    const selectedDate = week[2];
    const dailyProduct = productSnapshot('Daily Historic');
    const weeklyProducts = week.map(() => productSnapshot('Weekly Historic'));
    const comboProduct = productSnapshot('Combo Historic');
    const dailyLineId = randomUUID();
    const weeklyLineId = randomUUID();
    const comboLineId = randomUUID();
    const comboComponentId = randomUUID();
    const prepared = prepareOrderFoundation({
      lines: [
        {
          lineId: dailyLineId,
          type: 'daily',
          sourceId: randomUUID(),
          sourceRevision: 'daily-r1',
          quantity: 3,
          unitPricePaise: 1000,
          displayName: 'Daily sale',
          deliveryDate: selectedDate,
          slot: 'morning',
          product: dailyProduct,
        },
        {
          lineId: weeklyLineId,
          type: 'weekly',
          sourceId: randomUUID(),
          sourceRevision: 'weekly-r1',
          quantity: 1,
          unitPricePaise: 5000,
          displayName: 'Weekly package',
          deliveryWeek: week[0],
          mealPeriod: 'breakfast',
          selections: week.map((deliveryDate, index) => ({
            deliveryDate,
            slot: 'morning',
            unitsPerOffer: 2,
            product: weeklyProducts[index],
          })),
        },
        {
          lineId: comboLineId,
          type: 'combo',
          sourceId: randomUUID(),
          sourceRevision: 'combo-r1',
          quantity: 1,
          unitPricePaise: 4000,
          displayName: 'Combo offer',
          deliveryDate: selectedDate,
          slot: 'morning',
          components: [
            { componentId: comboComponentId, quantityPerOffer: 2, product: comboProduct },
          ],
        },
      ],
      address: {
        addressId: randomUUID(),
        type: 'home',
        recipientName: 'Historical Recipient',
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
      },
      customer: {
        customerId: new mongoose.Types.ObjectId(),
        name: 'Historical Customer',
        email: 'mixed-report-fixture@example.test',
      },
      cartSelection: {
        operationId: randomUUID(),
        cartId: randomUUID(),
        version: 1,
        selectionDigest: 'c'.repeat(64),
      },
      paymentMethod: 'online',
      deliveryFeeStatus: 'verified',
      deliveryFees: Object.fromEntries(week.map((date) => [`${date}:morning`, 0])),
      taxTreatment: 'configured',
      taxConfigurationVersion: 'synthetic-test-config',
    });
    const persisted = await createOrderPersistenceService({
      clock: reportClock,
    }).persistPreparedOrder(prepared);
    const acceptedAt = new Date('2026-12-14T05:00:00.000Z');
    await Order.collection.updateOne(
      { orderId: persisted.order.orderId },
      { $set: { status: 'partially_completed', paymentState: 'captured', acceptedAt } },
    );
    await Fulfillment.collection.updateMany(
      { orderId: persisted.order.orderId },
      { $set: { status: 'scheduled' } },
    );

    const payment = new Payment({
      orderId: persisted.order.orderId,
      customerId: persisted.order.customerId,
      method: 'online',
      status: 'pending',
      currency: 'INR',
      amountPaise: 12000,
      attempt: 1,
      operationId: randomUUID(),
    });
    await payment.validate();
    const paymentRecord = payment.toObject();
    Object.assign(paymentRecord, {
      status: 'captured',
      capturedAt: acceptedAt,
      verifiedAt: acceptedAt,
      verifiedAmountPaise: 12000,
      verifiedCurrency: 'INR',
      verificationEvidenceDigest: 'd'.repeat(64),
      createdAt: acceptedAt,
      updatedAt: acceptedAt,
    });
    await Payment.hydrate(paymentRecord).validate();
    const cancellationId = randomUUID();
    const cancellationOperationId = randomUUID();
    const cancellation = new Cancellation({
      cancellationId,
      operationId: cancellationOperationId,
      confirmationId: randomUUID(),
      orderId: persisted.order.orderId,
      customerId: persisted.order.customerId,
      actorId: persisted.order.customerId,
      actorRole: 'customer',
      kind: 'ordinary',
      reasonCode: 'customer_request',
      requestDigest: digestCartValue({ cancellationId, orderId: persisted.order.orderId }),
      previousOrderVersion: 0,
      resultingOrderVersion: 1,
      changes: {
        lineChanges: [
          {
            lineId: dailyLineId,
            type: 'daily',
            quantity: 1,
            weeklyDates: [],
            merchandiseReductionPaise: 1000,
          },
          {
            lineId: weeklyLineId,
            type: 'weekly',
            quantity: 0,
            weeklyDates: [{ deliveryDate: selectedDate, quantity: 1 }],
            merchandiseReductionPaise: 1000,
          },
        ],
      },
      capacityOutcome: 'released',
      occurredAt: acceptedAt,
    });
    await cancellation.validate();
    const adjustment = new FinancialAdjustment({
      cancellationId,
      operationId: cancellationOperationId,
      orderId: persisted.order.orderId,
      paymentId: payment.paymentId,
      currency: 'INR',
      merchandiseReductionPaise: 2000,
      deliveryFeeReductionPaise: 0,
      taxAdjustmentPaise: 0,
      payableReductionPaise: 2000,
      codObligationReductionPaise: 0,
      refundObligationPaise: 2000,
      remainingPayablePaise: 10000,
      allocations: [],
      occurredAt: acceptedAt,
    });
    await adjustment.validate();
    const refund = new RefundObligation({
      operationId: randomUUID(),
      cancellationId,
      orderId: persisted.order.orderId,
      paymentId: payment.paymentId,
      source: 'online_capture',
      amountPaise: 2000,
      currency: 'INR',
      status: 'pending_execution',
      createdAt: acceptedAt,
    });
    await refund.validate();
    await Promise.all([
      Payment.collection.insertOne(paymentRecord),
      Cancellation.collection.insertOne(cancellation.toObject()),
      FinancialAdjustment.collection.insertOne(adjustment.toObject()),
      RefundObligation.collection.insertOne(refund.toObject()),
    ]);

    const report = await createAdminReportsService({ clock: reportClock }).products({
      from: selectedDate,
      to: selectedDate,
      groupBy: 'day',
      limit: 20,
    });
    const byName = new Map(report.groups.map((group) => [group.productLabel, group]));
    expect(byName.get('Daily Historic')).toMatchObject({
      originalAcceptedQuantity: 3,
      cancelledQuantity: 1,
      remainingObligationQuantity: 2,
      commercialAttribution: {
        originalAttributedPaise: 3000,
        adjustedAttributedPaise: 2000,
        state: 'complete',
      },
    });
    expect(byName.get('Weekly Historic')).toMatchObject({
      originalAcceptedQuantity: 2,
      cancelledQuantity: 2,
      remainingObligationQuantity: 0,
      commercialAttribution: {
        originalAttributedPaise: 1000,
        adjustedAttributedPaise: 0,
        state: 'complete',
      },
    });
    expect(byName.get('Combo Historic')).toMatchObject({
      originalAcceptedQuantity: 2,
      sourceQuantities: { combo: 2 },
      commercialAttribution: { state: 'unavailable', originalAttributedPaise: 0 },
    });
    expect(report.groups).toHaveLength(3);

    const financialEventDate = getBusinessDateTime(acceptedAt).businessDate;
    const sales = await createAdminReportsService({ clock: reportClock }).sales({
      from: financialEventDate,
      to: financialEventDate,
      groupBy: 'day',
    });
    const financialEventGroup = sales.groups.find(
      (group) => group.from === financialEventDate && group.to === financialEventDate,
    );
    expect(financialEventGroup).toBeDefined();
    expect(financialEventGroup).toMatchObject({
      acceptedCommercial: {
        acceptedPurchaseCount: 1,
        merchandisePaise: 12000,
        byOfferingType: { dailyPaise: 3000, weeklyPackagePaise: 5000, comboPaise: 4000 },
      },
      verifiedCaptures: { amountPaise: 12000, eventCount: 1 },
      financialAdjustments: { payableReductionPaise: 2000, eventCount: 1 },
      pendingRefundObligations: { amountPaise: 2000, obligationCount: 1 },
    });
    expect(sales.completedRefundPaise).toBeNull();
    expect(sales.netReceivedPaise).toBeNull();
  });
});
