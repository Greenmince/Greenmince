import { describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { createAdminReportsService } from '../../../src/modules/reports/adminReports.service.js';

function emptyModel() {
  const query = (value) => ({
    select: () => query(value),
    limit: () => query(value),
    session: () => query(value),
    maxTimeMS: () => query(value),
    lean: () => query(value),
    sort: () => query(value),
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  });
  return { countDocuments: vi.fn(() => query(0)), find: vi.fn(() => query([])) };
}

function emptyService() {
  const models = Array.from({ length: 6 }, emptyModel);
  const userModel = emptyModel();
  return {
    userModel,
    service: createAdminReportsService({
      transaction: (work) => work({}),
      orderModel: models[0],
      fulfillmentModel: models[1],
      paymentModel: models[2],
      paymentEventModel: models[6] ?? emptyModel(),
      adjustmentModel: models[3],
      refundModel: models[4],
      cancellationModel: models[5],
      snapshotModel: models[5],
      userModel,
      clock: () => new Date('2026-12-18T18:30:00.000Z'),
    }),
  };
}

function modelWith(rows) {
  const query = (value) => ({
    select: () => query(value),
    limit: () => query(value),
    session: () => query(value),
    maxTimeMS: () => query(value),
    lean: () => query(value),
    sort: () => query(value),
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  });
  return { countDocuments: vi.fn(() => query(rows.length)), find: vi.fn(() => query(rows)) };
}

function queuedModel(rowSets) {
  let index = 0;
  let current = 0;
  const query = (value) => ({
    select: () => query(value),
    limit: () => query(value),
    session: () => query(value),
    maxTimeMS: () => query(value),
    lean: () => query(value),
    sort: () => query(value),
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  });
  return {
    countDocuments: vi.fn(() => {
      current = index;
      return query(rowSets[index++].length);
    }),
    find: vi.fn(() => query(rowSets[current])),
  };
}

describe('administrator reports service', () => {
  it('returns explicit empty dashboard metrics using the current IST business date', async () => {
    const { service } = emptyService();
    const report = await service.dashboard();
    expect(report).toMatchObject({
      filters: { from: '2026-12-19', to: '2026-12-19' },
      purchases: { total: 0, accepted: 0, distinctPurchasingCustomers: 0 },
      commercial: { originalAcceptedCommercialPaise: 0 },
      payments: { completedRefundPaise: null, netReceivedPaise: null },
      fulfillments: { total: 0, acceptedOperationalObligations: 0 },
    });
  });

  it('returns clipped, Monday-start sales periods including zero-activity days', async () => {
    const { service } = emptyService();
    const report = await service.sales({ from: '2026-12-16', to: '2026-12-19', groupBy: 'week' });
    expect(report.groups.map(({ from, to }) => [from, to])).toEqual([['2026-12-16', '2026-12-19']]);
    expect(report.groups[0].acceptedCommercial.acceptedPurchaseCount).toBe(0);
  });

  it('deduplicates verified captures, reports late exceptional evidence separately, and keeps missing dates unknown', async () => {
    const capturedAt = new Date('2026-12-15T01:00:00.000Z');
    const service = createAdminReportsService({
      transaction: (work) => work({}),
      orderModel: emptyModel(),
      fulfillmentModel: emptyModel(),
      paymentModel: modelWith([
        {
          orderId: 'unaccepted-one',
          paymentId: 'payment-one',
          status: 'captured',
          verifiedAmountPaise: 1200,
          capturedAt,
          verifiedAt: capturedAt,
          createdAt: capturedAt,
        },
        {
          orderId: 'unaccepted-two',
          paymentId: 'payment-two',
          status: 'reconciliation_required',
          verifiedAmountPaise: 500,
          capturedAt: null,
          verifiedAt: capturedAt,
          createdAt: capturedAt,
        },
      ]),
      paymentEventModel: modelWith([
        {
          orderId: 'unaccepted-one',
          paymentId: 'payment-one',
          eventType: 'capture_verified',
          amountPaise: 1200,
          occurredAt: capturedAt,
          verifiedAt: capturedAt,
        },
        {
          orderId: 'unaccepted-three',
          paymentId: 'payment-three',
          eventType: 'late_capture_reconciliation',
          amountPaise: 300,
          authoritativeAt: capturedAt,
          verifiedAt: capturedAt,
        },
      ]),
      adjustmentModel: emptyModel(),
      refundModel: emptyModel(),
      cancellationModel: emptyModel(),
      snapshotModel: emptyModel(),
      userModel: emptyModel(),
      clock: () => new Date('2026-12-19T18:30:00.000Z'),
    });
    const report = await service.sales({ from: '2026-12-15', to: '2026-12-15', groupBy: 'day' });
    expect(report.groups[0].acceptedCommercial.acceptedPurchaseCount).toBe(0);
    expect(report.groups[0].verifiedCaptures).toMatchObject({
      amountPaise: null,
      eventCount: 2,
      exceptionalCaptureEventCount: 1,
      missingCaptureTimestampCount: 1,
    });
  });

  it('rejects disagreement between persisted payment and verified capture event amounts', async () => {
    const capturedAt = new Date('2026-12-15T01:00:00.000Z');
    const service = createAdminReportsService({
      transaction: (work) => work({}),
      orderModel: emptyModel(),
      fulfillmentModel: emptyModel(),
      paymentModel: modelWith([
        {
          orderId: 'order-1',
          paymentId: 'payment-1',
          status: 'captured',
          verifiedAmountPaise: 1000,
          capturedAt,
          verifiedAt: capturedAt,
          createdAt: capturedAt,
        },
      ]),
      paymentEventModel: modelWith([
        {
          orderId: 'order-1',
          paymentId: 'payment-1',
          eventType: 'capture_verified',
          amountPaise: 900,
          occurredAt: capturedAt,
          verifiedAt: capturedAt,
        },
      ]),
      adjustmentModel: emptyModel(),
      refundModel: emptyModel(),
      cancellationModel: emptyModel(),
      snapshotModel: emptyModel(),
      userModel: emptyModel(),
      clock: () => new Date('2026-12-19T18:30:00.000Z'),
    });

    await expect(
      service.sales({ from: '2026-12-15', to: '2026-12-15', groupBy: 'day' }),
    ).rejects.toMatchObject({ code: 'REPORT_FINANCIAL_INCONSISTENT', statusCode: 409 });
  });

  it('rejects a purchase cohort over its report bound before loading report rows', async () => {
    const countQuery = {
      session: () => countQuery,
      maxTimeMS: async () => 5001,
    };
    const orderModel = {
      countDocuments: vi.fn(() => countQuery),
      find: vi.fn(),
    };
    const service = createAdminReportsService({
      transaction: (work) => work({}),
      orderModel,
      fulfillmentModel: emptyModel(),
      paymentModel: emptyModel(),
      paymentEventModel: emptyModel(),
      adjustmentModel: emptyModel(),
      refundModel: emptyModel(),
      cancellationModel: emptyModel(),
      snapshotModel: emptyModel(),
      userModel: emptyModel(),
      clock: () => new Date('2026-12-19T18:30:00.000Z'),
    });

    await expect(
      service.sales({ from: '2026-12-15', to: '2026-12-15', groupBy: 'day' }),
    ).rejects.toMatchObject({ code: 'REPORT_RESOURCE_LIMIT', statusCode: 503 });
    expect(orderModel.find).not.toHaveBeenCalled();
  });

  it('returns an empty bounded product page without catalog reads', async () => {
    const { service } = emptyService();
    const report = await service.products({
      from: '2026-12-19',
      to: '2026-12-19',
      groupBy: 'day',
      limit: 20,
    });
    expect(report).toMatchObject({
      categoryKnowledge: 'unavailable_historical_category_not_snapshotted',
      groups: [],
      pagination: { hasMore: false, nextCursor: null },
    });
  });

  it('returns aggregate-only customer statistics with null zero-denominator ratios', async () => {
    const { service, userModel } = emptyService();
    const report = await service.customers();
    expect(report).toMatchObject({
      filters: { from: '2026-12-19', to: '2026-12-19' },
      registrations: { registeredCustomerAccountsByPeriodEnd: 0, newCustomerRegistrations: 0 },
      purchasing: {
        acceptedPurchaseCount: 0,
        activePurchasingCustomers: 0,
        historicalRepeatPurchasingCustomers: 0,
        repeatCustomerRate: null,
        averagePurchaseFrequency: null,
        averageAdjustedCommercialOrderValuePaise: null,
      },
    });
    expect(JSON.stringify(report)).not.toMatch(/customerId|email|mobile/u);
    expect(userModel.countDocuments.mock.calls.map(([filter]) => filter.role)).toEqual([
      'customer',
      'customer',
    ]);
  });

  it('classifies period repeats against period-end history and keeps first-time overlap', async () => {
    const customerId = '000000000000000000000001';
    const order = (id, date) => ({
      orderId: id,
      customerId: new mongoose.Types.ObjectId(customerId),
      status: 'confirmed',
      paymentMethod: 'online',
      paymentState: 'captured',
      acceptedAt: new Date(`${date}T05:00:00.000Z`),
      termsSnapshot: { financial: { totalPaise: 1001 } },
    });
    const orderModel = queuedModel([
      [order('one', '2026-12-14'), order('two', '2026-12-15')],
      [order('one', '2026-12-14'), order('two', '2026-12-15')],
    ]);
    const service = createAdminReportsService({
      transaction: (work) => work({}),
      orderModel,
      fulfillmentModel: emptyModel(),
      paymentModel: emptyModel(),
      paymentEventModel: emptyModel(),
      adjustmentModel: emptyModel(),
      refundModel: emptyModel(),
      cancellationModel: emptyModel(),
      snapshotModel: emptyModel(),
      userModel: emptyModel(),
      clock: () => new Date('2026-12-18T18:30:00.000Z'),
    });
    const report = await service.customers({ from: '2026-12-14', to: '2026-12-15' });
    expect(report.purchasing).toMatchObject({
      acceptedPurchaseCount: 2,
      activePurchasingCustomers: 1,
      firstTimePurchasingCustomers: 1,
      historicalRepeatPurchasingCustomers: 1,
      repeatCustomerRate: 1,
      averagePurchaseFrequency: 2,
      averageAdjustedCommercialOrderValuePaise: 1001,
      firstTimeAndRepeatMayOverlap: true,
    });
    expect(orderModel.find.mock.calls[1][0].acceptedAt.$lt).toEqual(
      new Date('2026-12-15T18:30:00.000Z'),
    );
  });

  it('uses pre-period accepted history for repeat status and excludes future purchases', async () => {
    const customerA = '000000000000000000000001';
    const customerB = '000000000000000000000002';
    const order = (id, customerId, date) => ({
      orderId: id,
      customerId: new mongoose.Types.ObjectId(customerId),
      status: 'confirmed',
      paymentMethod: 'online',
      paymentState: 'captured',
      acceptedAt: new Date(`${date}T05:00:00.000Z`),
      termsSnapshot: { financial: { totalPaise: 1000 } },
    });
    const orderModel = queuedModel([
      [order('a-current', customerA, '2026-12-15'), order('b-current', customerB, '2026-12-15')],
      [
        order('a-prior', customerA, '2026-12-01'),
        order('a-current', customerA, '2026-12-15'),
        order('b-current', customerB, '2026-12-15'),
      ],
    ]);
    const service = createAdminReportsService({
      transaction: (work) => work({}),
      orderModel,
      fulfillmentModel: emptyModel(),
      paymentModel: emptyModel(),
      paymentEventModel: emptyModel(),
      adjustmentModel: emptyModel(),
      refundModel: emptyModel(),
      cancellationModel: emptyModel(),
      snapshotModel: emptyModel(),
      userModel: emptyModel(),
      clock: () => new Date('2026-12-18T18:30:00.000Z'),
    });
    const report = await service.customers({ from: '2026-12-15', to: '2026-12-15' });
    expect(report.purchasing).toMatchObject({
      activePurchasingCustomers: 2,
      historicalRepeatPurchasingCustomers: 1,
      firstTimePurchasingCustomers: 1,
      repeatCustomerRate: 0.5,
    });
    expect(orderModel.find.mock.calls[1][0].acceptedAt.$lt).toEqual(
      new Date('2026-12-15T18:30:00.000Z'),
    );
    expect(orderModel.find.mock.calls[1][0].customerId.$in).toHaveLength(2);
  });

  it('returns delivery status groups with an explicit unavailable filtered completion rate', async () => {
    const { service } = emptyService();
    const report = await service.deliveries({
      from: '2026-12-19',
      to: '2026-12-19',
      groupBy: 'day',
      status: 'delivered',
      limit: 20,
    });
    expect(report.groups[0]).toMatchObject({
      totalFulfillments: 0,
      completionRate: null,
      completionRateUnit: 'ratio rounded to 6 decimal places',
    });
    expect(report.completionRateSemantics).toBe('unavailable_for_status_filtered_groups');
  });

  it('rejects cursor tokens bound to a different report type or filter set', async () => {
    const { service } = emptyService();
    const cursor = Buffer.from(
      JSON.stringify({ after: '2026-12-19|morning', filters: 'wrong', reportType: 'products' }),
    ).toString('base64url');
    await expect(
      service.deliveries({
        from: '2026-12-19',
        to: '2026-12-19',
        groupBy: 'day',
        limit: 20,
        cursor,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REPORT_CURSOR' });
  });

  it('keeps the dashboard purchase cohort separate from scheduled fulfillment counts and marks unavailable finance', async () => {
    const order = {
      orderId: 'order-one',
      customerId: 'customer-one',
      status: 'cancelled',
      paymentMethod: 'online',
      paymentState: 'captured',
      acceptedAt: new Date('2026-12-14T05:00:00Z'),
      termsSnapshot: {
        financial: {
          merchandiseSubtotalPaise: 5000,
          deliveryTotalPaise: null,
          totalPaise: null,
          deliveryFeeStatus: 'unknown',
        },
        lines: [],
      },
    };
    const models = [
      modelWith([order]),
      modelWith([
        {
          orderId: order.orderId,
          fulfillmentId: 'fulfillment-one',
          deliveryDate: '2026-12-19',
          status: 'out_for_delivery',
        },
      ]),
      modelWith([
        {
          orderId: order.orderId,
          status: 'captured',
          verifiedAmountPaise: 5000,
          capturedAt: new Date(),
          verifiedAt: new Date(),
        },
      ]),
      modelWith([
        {
          orderId: order.orderId,
          payableReductionPaise: 1000,
          merchandiseReductionPaise: 1000,
          deliveryFeeReductionPaise: 0,
        },
      ]),
      modelWith([{ orderId: order.orderId, amountPaise: 1000, status: 'pending_execution' }]),
      modelWith([]),
    ];
    const service = createAdminReportsService({
      transaction: (work) => work({}),
      orderModel: models[0],
      fulfillmentModel: models[1],
      paymentModel: models[2],
      paymentEventModel: modelWith([]),
      adjustmentModel: models[3],
      refundModel: models[4],
      cancellationModel: models[5],
      snapshotModel: models[5],
      clock: () => new Date('2026-12-19T06:00:00Z'),
    });
    const report = await service.dashboard({ from: '2026-12-14', to: '2026-12-19' });
    expect(report.purchases).toMatchObject({
      total: 1,
      accepted: 1,
      lifecycleStates: { cancelled: 1 },
    });
    expect(report.commercial).toMatchObject({
      originalAcceptedMerchandisePaise: 5000,
      originalAcceptedDeliveryFeesPaise: null,
      originalAcceptedCommercialPaise: null,
      payableReductionPaise: 1000,
      adjustedCommercialPaise: null,
    });
    expect(report.payments).toMatchObject({
      verifiedCapturedPaise: 5000,
      pendingRefundObligationPaise: 1000,
      completedRefundPaise: null,
      netReceivedPaise: null,
    });
    expect(report.fulfillments).toMatchObject({
      total: 1,
      acceptedOperationalObligations: 1,
      acceptedOperationalStates: { out_for_delivery: 1 },
    });
  });

  it('groups captured payments by capture date and product quantities by fulfillment delivery date', async () => {
    const productId = '0123456789abcdef01234567';
    const variantId = '00000000-0000-4000-8000-000000000001';
    const lineId = '00000000-0000-4000-8000-000000000002';
    const order = {
      orderId: '00000000-0000-4000-8000-000000000003',
      customerId: '000000000000000000000004',
      status: 'confirmed',
      paymentMethod: 'online',
      paymentState: 'captured',
      acceptedAt: new Date('2026-12-14T04:00:00Z'),
      termsSnapshot: {
        compositionVersion: undefined,
        lines: [
          {
            lineId,
            type: 'daily',
            quantity: 2,
            deliveryDate: '2026-12-14',
            slot: 'morning',
            unitPricePaise: 2500,
            lineTotalPaise: 5000,
            product: {
              productId,
              variantId,
              productName: 'Historic',
              variantName: 'Old',
              sellingBaseUnit: 'mg',
            },
          },
        ],
        financial: {
          merchandiseSubtotalPaise: 5000,
          deliveryTotalPaise: 0,
          totalPaise: 5000,
          deliveryFeeStatus: 'verified',
        },
      },
    };
    const fulfillment = {
      orderId: order.orderId,
      customerId: order.customerId,
      fulfillmentId: '00000000-0000-4000-8000-000000000005',
      deliveryDate: '2026-12-14',
      slot: 'morning',
      status: 'delivered',
      compositionVersion: undefined,
      items: [
        {
          productId,
          variantId,
          quantity: 2,
          compositionKey: 'a'.repeat(64),
          sources: [{ lineId, offerType: 'daily', units: 2 }],
        },
      ],
    };
    const models = [
      modelWith([order]),
      modelWith([fulfillment]),
      modelWith([
        {
          orderId: order.orderId,
          paymentId: 'p1',
          status: 'captured',
          verifiedAmountPaise: 5000,
          capturedAt: new Date('2026-12-15T01:00:00Z'),
          verifiedAt: new Date('2026-12-15T01:01:00Z'),
        },
      ]),
      modelWith([]),
      modelWith([]),
      modelWith([]),
    ];
    const service = createAdminReportsService({
      transaction: (work) => work({}),
      orderModel: models[0],
      fulfillmentModel: models[1],
      paymentModel: models[2],
      paymentEventModel: modelWith([]),
      adjustmentModel: models[3],
      refundModel: models[4],
      cancellationModel: models[5],
      snapshotModel: models[5],
      clock: () => new Date('2026-12-19T06:00:00Z'),
    });
    const sales = await service.sales({ from: '2026-12-14', to: '2026-12-15', groupBy: 'day' });
    expect(sales.groups[0].acceptedCommercial.acceptedPurchaseCount).toBe(1);
    expect(sales.groups[0].verifiedCaptures.amountPaise).toBe(0);
    expect(sales.groups[1].verifiedCaptures).toMatchObject({ amountPaise: 5000, eventCount: 1 });
    const productReport = await service.products({
      from: '2026-12-14',
      to: '2026-12-14',
      groupBy: 'day',
      limit: 20,
    });
    expect(productReport.groups[0]).toMatchObject({
      originalAcceptedQuantity: 2,
      deliveredQuantity: 2,
      sourceQuantities: { daily: 2 },
      commercialAttribution: { originalAttributedPaise: 5000, state: 'complete' },
    });
  });
});
