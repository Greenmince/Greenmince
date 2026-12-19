import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { AppError } from '../../utils/AppError.js';
import {
  getBusinessDateTime,
  businessDateTimeToUtc,
  addBusinessDays,
  getBusinessWeekday,
} from '../../utils/scheduling/businessTime.js';
import { PARENT_ORDER_STATUSES } from '../../constants/order.constants.js';
import Order from '../../models/Order.js';
import Fulfillment from '../../models/Fulfillment.js';
import Payment from '../../models/Payment.js';
import PaymentEvent from '../../models/PaymentEvent.js';
import { Cancellation, FinancialAdjustment, RefundObligation } from '../../models/Cancellation.js';
import PurchaseSnapshotBucket from '../../models/PurchaseSnapshotBucket.js';
import User from '../../models/User.js';
import { FULFILLMENT_STATUSES, ORDER_SLOTS } from '../../constants/order.constants.js';
import { expandPurchaseSnapshots } from '../orders/purchaseSnapshots.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import {
  checkedAdd as addSafePaise,
  checkedMultiply as multiplySafePaise,
  checkedSubtract as subtractSafePaise,
} from '../orders/orderCalculations.js';

const fail = (message, status, code) => new AppError(message, status, code);
const DAY = 86_400_000;
const MAX_PURCHASES = 5_000;
const MAX_FULFILLMENTS = 2_000;
const MAX_SUPPORTING = 20_000;
const MAX_ITEMS = 100_000;
const MAX_GROUPS = 25_000;
const MAX_BSON_BYTES = 64 * 1024 * 1024;
const ACCEPTED = new Set([
  'confirmed',
  'in_progress',
  'completed',
  'partially_completed',
  'cancelled',
  'closed_unfulfilled',
]);
const PURCHASE_STATES = PARENT_ORDER_STATUSES;
const PAYMENT_STATES = [
  'pending',
  'captured',
  'failed',
  'reconciliation_required',
  'cod_due',
  'cod_collected',
];
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const safe = (value) => Number.isSafeInteger(value) && value >= 0;
const accepted = (order) =>
  order.paymentMethod === 'online' &&
  order.paymentState === 'captured' &&
  ACCEPTED.has(order.status);
const arithmetic = (operation) => {
  try {
    return operation();
  } catch {
    throw fail(
      'Report arithmetic exceeded a safe integer or reconciliation bound.',
      409,
      'REPORT_FINANCIAL_INCONSISTENT',
    );
  }
};
const checkedAdd = (a, b) => arithmetic(() => addSafePaise(a, b));
const checkedMultiply = (a, b) => arithmetic(() => multiplySafePaise(a, b));
const checkedSubtract = (a, b) => arithmetic(() => subtractSafePaise(a, b));

function dateBounds(from, to) {
  const bounds = { $gte: businessDateTimeToUtc(from, '00:00:00') };
  const next = addBusinessDays(to, 1);
  bounds.$lt = businessDateTimeToUtc(next, '00:00:00');
  return bounds;
}

function normalizeRange(from, to, clock, optional = false) {
  const today = getBusinessDateTime(clock()).businessDate;
  from ??= optional ? (to ?? today) : undefined;
  to ??= optional ? from : undefined;
  if (!from || !to) throw fail('Both date bounds are required.', 400, 'REPORT_DATE_RANGE_INVALID');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY + 1;
  if (days < 1 || days > 31)
    throw fail(
      'Report range must be 1 to 31 inclusive calendar days.',
      400,
      'REPORT_DATE_RANGE_INVALID',
    );
  return { from, to, days };
}

function periods(from, to, groupBy) {
  const result = [];
  let cursor = from;
  while (cursor <= to) {
    let end = cursor;
    if (groupBy === 'week') {
      const weekday = getBusinessWeekday(cursor);
      end = addBusinessDays(cursor, 6 - ((weekday + 6) % 7));
      if (end > to) end = to;
    }
    result.push({ from: cursor, to: end, key: cursor });
    cursor = addBusinessDays(end, 1);
  }
  return result;
}

function dateOf(value) {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? getBusinessDateTime(value).businessDate
    : null;
}

async function load(Model, filter, fields, session, maximum, sort) {
  const count = await Model.countDocuments(filter).session(session).maxTimeMS(10_000);
  if (count > maximum)
    throw fail(
      'Report resource bound exceeded; narrow the date range.',
      503,
      'REPORT_RESOURCE_LIMIT',
    );
  const query = Model.find(filter)
    .select(fields)
    .limit(maximum + 1)
    .session(session)
    .maxTimeMS(10_000)
    .lean();
  if (sort) query.sort(sort);
  const rows = [];
  let bytes = 0;
  if (typeof query.cursor === 'function') {
    for await (const row of query.cursor({ batchSize: 10 })) {
      if (rows.length >= maximum)
        throw fail(
          'Report resource bound exceeded; narrow the date range.',
          503,
          'REPORT_RESOURCE_LIMIT',
        );
      bytes = checkedAdd(bytes, mongoose.mongo.BSON.calculateObjectSize(row));
      if (bytes > MAX_BSON_BYTES)
        throw fail('Report supporting data bound exceeded.', 503, 'REPORT_RESOURCE_LIMIT');
      rows.push(row);
    }
  } else {
    rows.push(...(await query));
    if (rows.length > maximum)
      throw fail(
        'Report resource bound exceeded; narrow the date range.',
        503,
        'REPORT_RESOURCE_LIMIT',
      );
    bytes = rows.reduce(
      (total, row) => checkedAdd(total, mongoose.mongo.BSON.calculateObjectSize(row)),
      0,
    );
    if (bytes > MAX_BSON_BYTES)
      throw fail('Report supporting data bound exceeded.', 503, 'REPORT_RESOURCE_LIMIT');
  }
  return rows;
}

function cursorDecode(cursor, filters, reportType) {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !value ||
      value.reportType !== reportType ||
      value.ordering !== cursorOrdering(reportType) ||
      value.filters !== fingerprint(filters) ||
      typeof value.after !== 'string' ||
      Buffer.from(JSON.stringify(value)).toString('base64url') !== cursor
    )
      throw new Error();
    return value.after;
  } catch {
    throw fail(
      'Report cursor is invalid or belongs to a different report or filter set.',
      400,
      'INVALID_REPORT_CURSOR',
    );
  }
}

function cursorEncode(after, filters, reportType) {
  return Buffer.from(
    JSON.stringify({
      after,
      filters: fingerprint(filters),
      reportType,
      ordering: cursorOrdering(reportType),
    }),
  ).toString('base64url');
}

function cursorOrdering(reportType) {
  return reportType === 'products'
    ? 'periodKey-productId-variantId-ascending'
    : 'periodKey-canonicalSlot-ascending';
}

function groupStart(date, groupBy) {
  if (groupBy === 'day') return date;
  return addBusinessDays(date, -((getBusinessWeekday(date) + 6) % 7));
}

function checkBytes(rows) {
  const bytes = rows.reduce(
    (sum, row) => checkedAdd(sum, mongoose.mongo.BSON.calculateObjectSize(row)),
    0,
  );
  if (bytes > MAX_BSON_BYTES)
    throw fail('Report supporting data bound exceeded.', 503, 'REPORT_RESOURCE_LIMIT');
}

export function createAdminReportsService({
  transaction = withCatalogTransaction,
  orderModel = Order,
  fulfillmentModel = Fulfillment,
  paymentModel = Payment,
  paymentEventModel = PaymentEvent,
  adjustmentModel = FinancialAdjustment,
  refundModel = RefundObligation,
  cancellationModel = Cancellation,
  snapshotModel = PurchaseSnapshotBucket,
  userModel = User,
  clock = () => new Date(),
} = {}) {
  async function dashboard(input = {}) {
    const range = normalizeRange(input.from, input.to, clock, true);
    const asOf = clock().toISOString();
    return transaction(async (session) => {
      const orders = await load(
        orderModel,
        { createdAt: dateBounds(range.from, range.to) },
        'orderId customerId status paymentMethod paymentState acceptedAt termsSnapshot',
        session,
        MAX_PURCHASES,
      );
      const ids = orders.map((row) => row.orderId);
      const orderIds = { $in: ids };
      const payments = ids.length
        ? await load(
            paymentModel,
            { orderId: orderIds, status: { $in: ['captured', 'reconciliation_required'] } },
            'orderId paymentId status verifiedAmountPaise capturedAt verifiedAt',
            session,
            MAX_SUPPORTING,
          )
        : [];
      const paymentEvents = ids.length
        ? await load(
            paymentEventModel,
            {
              orderId: orderIds,
              eventType: { $in: ['capture_verified', 'late_capture_reconciliation'] },
            },
            'orderId paymentId eventType amountPaise verifiedAt occurredAt authoritativeAt',
            session,
            MAX_SUPPORTING,
          )
        : [];
      const adjustments = ids.length
        ? await load(
            adjustmentModel,
            { orderId: orderIds },
            'orderId payableReductionPaise merchandiseReductionPaise deliveryFeeReductionPaise occurredAt',
            session,
            MAX_SUPPORTING,
          )
        : [];
      const refunds = ids.length
        ? await load(
            refundModel,
            { orderId: orderIds },
            'orderId amountPaise status createdAt',
            session,
            MAX_SUPPORTING,
          )
        : [];
      const fulfillments = await load(
        fulfillmentModel,
        { deliveryDate: { $gte: range.from, $lte: range.to } },
        'orderId fulfillmentId deliveryDate status',
        session,
        MAX_FULFILLMENTS,
      );
      checkBytes([
        ...orders,
        ...payments,
        ...paymentEvents,
        ...adjustments,
        ...refunds,
        ...fulfillments,
      ]);
      const purchaseStates = Object.fromEntries(PURCHASE_STATES.map((state) => [state, 0]));
      const paymentStates = Object.fromEntries(PAYMENT_STATES.map((state) => [state, 0]));
      const fulfillmentStates = Object.fromEntries(
        [
          'planned',
          'scheduled',
          'preparing',
          'prepared',
          'packed',
          'out_for_delivery',
          'delivered',
          'delivery_failed',
          'cancelled',
          'closed_unfulfilled',
          'voided',
        ].map((state) => [state, 0]),
      );
      const acceptedOrders = orders.filter(accepted);
      for (const order of orders) {
        purchaseStates[order.status] += 1;
        paymentStates[order.paymentState] += 1;
      }
      for (const fulfillment of fulfillments) fulfillmentStates[fulfillment.status] += 1;
      const byOrder = (rows, field) =>
        rows.reduce(
          (map, row) => map.set(row.orderId, checkedAdd(map.get(row.orderId) ?? 0, row[field])),
          new Map(),
        );
      const payable = byOrder(adjustments, 'payableReductionPaise');
      const merchReduction = byOrder(adjustments, 'merchandiseReductionPaise');
      const deliveryReduction = byOrder(adjustments, 'deliveryFeeReductionPaise');
      const pending = byOrder(
        refunds.filter((row) => row.status === 'pending_execution'),
        'amountPaise',
      );
      const captureByOrder = new Map();
      const captureEventKeys = new Set(
        paymentEvents.map((row) => `${row.orderId}|${row.paymentId}`),
      );
      for (const payment of payments) {
        const prior = captureByOrder.get(payment.orderId) ?? { amount: 0, unknown: false };
        if (!safe(payment.verifiedAmountPaise)) prior.unknown = true;
        else prior.amount = checkedAdd(prior.amount, payment.verifiedAmountPaise);
        if (
          (!payment.capturedAt &&
            !captureEventKeys.has(`${payment.orderId}|${payment.paymentId}`)) ||
          !(payment.verifiedAt instanceof Date)
        )
          prior.unknown = true;
        captureByOrder.set(payment.orderId, prior);
      }
      const paymentsByKey = new Map(
        payments.map((row) => [`${row.orderId}|${row.paymentId}`, row]),
      );
      for (const event of paymentEvents) {
        const prior = captureByOrder.get(event.orderId) ?? { amount: 0, unknown: false };
        const captureTime =
          event.eventType === 'late_capture_reconciliation'
            ? event.authoritativeAt
            : event.occurredAt;
        const payment = paymentsByKey.get(`${event.orderId}|${event.paymentId}`);
        if (
          payment &&
          ((payment.capturedAt && payment.capturedAt.getTime() !== captureTime?.getTime()) ||
            (safe(payment.verifiedAmountPaise) &&
              payment.verifiedAmountPaise !== event.amountPaise))
        )
          throw fail(
            'Payment and verified capture event evidence disagree.',
            409,
            'REPORT_FINANCIAL_INCONSISTENT',
          );
        if (payment) continue;
        if (
          !safe(event.amountPaise) ||
          !(event.verifiedAt instanceof Date) ||
          !(captureTime instanceof Date)
        )
          prior.unknown = true;
        else prior.amount = checkedAdd(prior.amount, event.amountPaise);
        captureByOrder.set(event.orderId, prior);
      }
      const sumFinance = (selector) => {
        let total = 0;
        let unknownCount = 0;
        for (const order of acceptedOrders) {
          const value = selector(order);
          if (value === null) unknownCount += 1;
          else total = checkedAdd(total, value);
        }
        return { amountPaise: unknownCount ? null : total, unknownCount };
      };
      const originalMerchandise = sumFinance((order) =>
        safe(order.termsSnapshot?.financial?.merchandiseSubtotalPaise)
          ? order.termsSnapshot.financial.merchandiseSubtotalPaise
          : null,
      );
      const originalDelivery = sumFinance((order) =>
        order.termsSnapshot?.financial?.deliveryFeeStatus === 'unknown' ||
        !safe(order.termsSnapshot?.financial?.deliveryTotalPaise)
          ? null
          : order.termsSnapshot.financial.deliveryTotalPaise,
      );
      const originalCommercial = sumFinance((order) =>
        safe(order.termsSnapshot?.financial?.totalPaise)
          ? order.termsSnapshot.financial.totalPaise
          : null,
      );
      const adjustmentTotal = sumFinance((order) =>
        safe(payable.get(order.orderId) ?? 0) ? (payable.get(order.orderId) ?? 0) : null,
      );
      const adjusted = sumFinance((order) => {
        const original = order.termsSnapshot?.financial?.totalPaise;
        const reduction = payable.get(order.orderId) ?? 0;
        if (safe(original) && safe(reduction) && reduction > original)
          throw fail(
            'Purchase adjustments exceed original commercial value.',
            409,
            'REPORT_FINANCIAL_INCONSISTENT',
          );
        return safe(original) && safe(reduction) && reduction <= original
          ? checkedSubtract(original, reduction)
          : null;
      });
      let captureTotal = 0;
      let unknownCaptureCount = 0;
      for (const order of orders) {
        const value = captureByOrder.get(order.orderId);
        if (value?.unknown || (accepted(order) && !value)) unknownCaptureCount += 1;
        else if (value) captureTotal = checkedAdd(captureTotal, value.amount);
      }
      const captures = {
        amountPaise: unknownCaptureCount ? null : captureTotal,
        unknownCount: unknownCaptureCount,
      };
      const pendingRefund = sumFinance((order) => pending.get(order.orderId) ?? 0);
      let acceptedMerchandiseReductions = 0;
      let acceptedDeliveryReductions = 0;
      for (const order of acceptedOrders) {
        acceptedMerchandiseReductions = checkedAdd(
          acceptedMerchandiseReductions,
          merchReduction.get(order.orderId) ?? 0,
        );
        acceptedDeliveryReductions = checkedAdd(
          acceptedDeliveryReductions,
          deliveryReduction.get(order.orderId) ?? 0,
        );
      }
      const acceptedIds = new Set(acceptedOrders.map((order) => order.orderId));
      const operational = fulfillments.filter(
        (row) => acceptedIds.has(row.orderId) && !['planned', 'voided'].includes(row.status),
      );
      const acceptedPlanned = fulfillments.filter(
        (row) => acceptedIds.has(row.orderId) && row.status === 'planned',
      ).length;
      const unpaidPlanned = fulfillments.filter(
        (row) => row.status === 'planned' && !acceptedIds.has(row.orderId),
      ).length;
      const voided = fulfillments.filter((row) => row.status === 'voided').length;
      return {
        filters: { from: range.from, to: range.to },
        asOf,
        dateBases: {
          purchaseMetrics: 'Order.createdAt interpreted in Asia/Kolkata',
          fulfillmentMetrics: 'Fulfillment.deliveryDate (scheduled delivery business date)',
          stateSemantics:
            'current state observed at asOf; not historical end-of-day reconstruction',
        },
        purchases: {
          total: orders.length,
          accepted: acceptedOrders.length,
          pendingPayment: orders.filter((row) => row.status === 'pending_payment').length,
          failed: orders.filter((row) => row.status === 'failed').length,
          expired: orders.filter((row) => row.status === 'expired').length,
          lifecycleStates: purchaseStates,
          paymentStates,
          distinctPurchasingCustomers: new Set(acceptedOrders.map((row) => String(row.customerId)))
            .size,
        },
        commercial: {
          originalAcceptedMerchandisePaise: originalMerchandise.amountPaise,
          originalAcceptedDeliveryFeesPaise: originalDelivery.amountPaise,
          originalAcceptedCommercialPaise: originalCommercial.amountPaise,
          merchandiseReductionPaise: acceptedMerchandiseReductions,
          deliveryFeeReductionPaise: acceptedDeliveryReductions,
          payableReductionPaise: adjustmentTotal.amountPaise,
          adjustedCommercialPaise: adjusted.amountPaise,
          unknownMerchandisePurchases: originalMerchandise.unknownCount,
          unknownDeliveryFeePurchases: originalDelivery.unknownCount,
          unknownCommercialPurchases: originalCommercial.unknownCount,
        },
        payments: {
          verifiedCapturedPaise: captures.amountPaise,
          unknownCapturedPurchases: captures.unknownCount,
          pendingRefundObligationPaise: pendingRefund.amountPaise,
          completedRefundPaise: null,
          completedRefundKnowledge: 'unavailable_external_execution_deferred',
          netReceivedPaise: null,
          netReceivedKnowledge: 'unavailable_until_completed_refund_execution_is_available',
        },
        fulfillments: {
          total: fulfillments.length,
          acceptedOperationalObligations: operational.length,
          acceptedOperationalStates: Object.fromEntries(
            Object.keys(fulfillmentStates).map((state) => [
              state,
              operational.filter((row) => row.status === state).length,
            ]),
          ),
          allCurrentStates: fulfillmentStates,
          unpaidPlanned,
          acceptedPlanned,
          voided,
          dateBasis: 'scheduled delivery date; fulfillment counts are not purchase counts',
        },
      };
    });
  }

  async function sales(input) {
    const range = normalizeRange(input.from, input.to, clock);
    const buckets = periods(range.from, range.to, input.groupBy);
    const asOf = clock().toISOString();
    return transaction(async (session) => {
      const orders = await load(
        orderModel,
        {
          acceptedAt: {
            $gte: businessDateTimeToUtc(range.from, '00:00:00'),
            $lt: businessDateTimeToUtc(addBusinessDays(range.to, 1), '00:00:00'),
          },
        },
        'orderId status paymentMethod paymentState acceptedAt termsSnapshot',
        session,
        MAX_PURCHASES,
      );
      const payments = await load(
        paymentModel,
        {
          status: { $in: ['captured', 'reconciliation_required'] },
          $or: [
            {
              capturedAt: {
                $gte: businessDateTimeToUtc(range.from, '00:00:00'),
                $lt: businessDateTimeToUtc(addBusinessDays(range.to, 1), '00:00:00'),
              },
            },
            {
              capturedAt: null,
              createdAt: {
                $gte: businessDateTimeToUtc(range.from, '00:00:00'),
                $lt: businessDateTimeToUtc(addBusinessDays(range.to, 1), '00:00:00'),
              },
            },
          ],
        },
        'orderId paymentId verifiedAmountPaise capturedAt verifiedAt status createdAt',
        session,
        MAX_SUPPORTING,
      );
      const paymentEvents = await load(
        paymentEventModel,
        {
          $or: [
            {
              eventType: 'capture_verified',
              occurredAt: {
                $gte: businessDateTimeToUtc(range.from, '00:00:00'),
                $lt: businessDateTimeToUtc(addBusinessDays(range.to, 1), '00:00:00'),
              },
            },
            {
              eventType: 'late_capture_reconciliation',
              authoritativeAt: {
                $gte: businessDateTimeToUtc(range.from, '00:00:00'),
                $lt: businessDateTimeToUtc(addBusinessDays(range.to, 1), '00:00:00'),
              },
            },
          ],
        },
        'orderId paymentId eventType amountPaise verifiedAt occurredAt authoritativeAt',
        session,
        MAX_SUPPORTING,
      );
      const adjustments = await load(
        adjustmentModel,
        {
          occurredAt: {
            $gte: businessDateTimeToUtc(range.from, '00:00:00'),
            $lt: businessDateTimeToUtc(addBusinessDays(range.to, 1), '00:00:00'),
          },
        },
        'orderId adjustmentId payableReductionPaise merchandiseReductionPaise deliveryFeeReductionPaise occurredAt',
        session,
        MAX_SUPPORTING,
      );
      const refunds = await load(
        refundModel,
        {
          createdAt: {
            $gte: businessDateTimeToUtc(range.from, '00:00:00'),
            $lt: businessDateTimeToUtc(addBusinessDays(range.to, 1), '00:00:00'),
          },
        },
        'orderId obligationId amountPaise status createdAt',
        session,
        MAX_SUPPORTING,
      );
      checkBytes([...orders, ...payments, ...paymentEvents, ...adjustments, ...refunds]);
      const out = buckets.map((period) => ({
        ...period,
        acceptedCommercial: {
          acceptedPurchaseCount: 0,
          merchandisePaise: 0,
          deliveryFeesPaise: 0,
          commercialPaise: 0,
          byOfferingType: { dailyPaise: 0, weeklyPackagePaise: 0, comboPaise: 0 },
          unknownPurchaseCount: 0,
        },
        verifiedCaptures: {
          amountPaise: 0,
          eventCount: 0,
          unknownAmountCount: 0,
          missingCaptureTimestampCount: 0,
          exceptionalCaptureEventCount: 0,
        },
        financialAdjustments: {
          payableReductionPaise: 0,
          merchandiseReductionPaise: 0,
          deliveryFeeReductionPaise: 0,
          eventCount: 0,
          unknownAmountCount: 0,
        },
        pendingRefundObligations: { amountPaise: 0, obligationCount: 0, unknownAmountCount: 0 },
      }));
      const periodFor = (date) => out.find((row) => date >= row.from && date <= row.to);
      for (const order of orders.filter(accepted)) {
        const period = periodFor(dateOf(order.acceptedAt));
        if (!period) continue;
        const commercial = period.acceptedCommercial;
        commercial.acceptedPurchaseCount += 1;
        const financial = order.termsSnapshot?.financial;
        if (!safe(financial?.merchandiseSubtotalPaise)) commercial.merchandisePaise = null;
        else if (commercial.merchandisePaise !== null)
          commercial.merchandisePaise = checkedAdd(
            commercial.merchandisePaise,
            financial.merchandiseSubtotalPaise,
          );
        if (!safe(financial?.totalPaise)) commercial.commercialPaise = null;
        else if (commercial.commercialPaise !== null)
          commercial.commercialPaise = checkedAdd(commercial.commercialPaise, financial.totalPaise);
        if (!safe(financial?.merchandiseSubtotalPaise) || !safe(financial?.totalPaise))
          commercial.unknownPurchaseCount += 1;
        if (financial?.deliveryFeeStatus !== 'verified' || !safe(financial.deliveryTotalPaise))
          commercial.deliveryFeesPaise = null;
        else if (commercial.deliveryFeesPaise !== null)
          commercial.deliveryFeesPaise = checkedAdd(
            commercial.deliveryFeesPaise,
            financial.deliveryTotalPaise,
          );
        for (const line of financial ? order.termsSnapshot.lines : []) {
          const key =
            line.type === 'daily'
              ? 'dailyPaise'
              : line.type === 'weekly'
                ? 'weeklyPackagePaise'
                : 'comboPaise';
          commercial.byOfferingType[key] = checkedAdd(
            commercial.byOfferingType[key],
            line.lineTotalPaise,
          );
        }
      }
      for (const payment of payments) {
        if (!payment.capturedAt) {
          const paymentKey = `${payment.orderId}|${payment.paymentId}`;
          if (paymentEvents.some((event) => `${event.orderId}|${event.paymentId}` === paymentKey))
            continue;
          const createdPeriod = periodFor(dateOf(payment.createdAt));
          if (createdPeriod) {
            createdPeriod.verifiedCaptures.missingCaptureTimestampCount += 1;
            createdPeriod.verifiedCaptures.amountPaise = null;
          }
          continue;
        }
        const period = periodFor(dateOf(payment.capturedAt));
        if (!period) continue;
        const target = period.verifiedCaptures;
        target.eventCount += 1;
        if (!(payment.verifiedAt instanceof Date) || !safe(payment.verifiedAmountPaise)) {
          target.unknownAmountCount += 1;
          target.amountPaise = null;
        } else if (target.amountPaise !== null)
          target.amountPaise = checkedAdd(target.amountPaise, payment.verifiedAmountPaise);
      }
      const paymentsByKey = new Map(
        payments.map((row) => [`${row.orderId}|${row.paymentId}`, row]),
      );
      for (const event of paymentEvents) {
        const captureTime =
          event.eventType === 'late_capture_reconciliation'
            ? event.authoritativeAt
            : event.occurredAt;
        const payment = paymentsByKey.get(`${event.orderId}|${event.paymentId}`);
        if (
          payment &&
          ((payment.capturedAt && payment.capturedAt.getTime() !== captureTime?.getTime()) ||
            (safe(payment.verifiedAmountPaise) &&
              payment.verifiedAmountPaise !== event.amountPaise))
        )
          throw fail(
            'Payment and verified capture event evidence disagree.',
            409,
            'REPORT_FINANCIAL_INCONSISTENT',
          );
        if (payment?.capturedAt) continue;
        const period = periodFor(dateOf(captureTime));
        if (!period) continue;
        const target = period.verifiedCaptures;
        target.eventCount += 1;
        target.exceptionalCaptureEventCount += 1;
        if (!(event.verifiedAt instanceof Date) || !safe(event.amountPaise)) {
          target.unknownAmountCount += 1;
          target.amountPaise = null;
        } else if (target.amountPaise !== null)
          target.amountPaise = checkedAdd(target.amountPaise, event.amountPaise);
      }
      for (const adjustment of adjustments) {
        const period = periodFor(dateOf(adjustment.occurredAt));
        if (!period) continue;
        const target = period.financialAdjustments;
        target.eventCount += 1;
        for (const field of [
          'payableReductionPaise',
          'merchandiseReductionPaise',
          'deliveryFeeReductionPaise',
        ]) {
          const key = `${field}`;
          const value = adjustment[field];
          if (!safe(value)) {
            target.unknownAmountCount += 1;
            target[key] = null;
          } else if (target[key] !== null) target[key] = checkedAdd(target[key], value);
        }
      }
      for (const refund of refunds.filter((row) => row.status === 'pending_execution')) {
        const period = periodFor(dateOf(refund.createdAt));
        if (!period) continue;
        period.pendingRefundObligations.obligationCount += 1;
        if (!safe(refund.amountPaise)) {
          period.pendingRefundObligations.unknownAmountCount += 1;
          period.pendingRefundObligations.amountPaise = null;
        } else if (period.pendingRefundObligations.amountPaise !== null)
          period.pendingRefundObligations.amountPaise = checkedAdd(
            period.pendingRefundObligations.amountPaise,
            refund.amountPaise,
          );
      }
      return {
        filters: { from: range.from, to: range.to, groupBy: input.groupBy },
        asOf,
        currency: 'INR',
        dateBases: {
          acceptedCommercial: 'Order.acceptedAt',
          verifiedCaptures: 'Payment.capturedAt with verified capture evidence',
          adjustments: 'FinancialAdjustment.occurredAt',
          pendingRefundObligations:
            'RefundObligation.createdAt; current pending obligations created in period, not historical balance',
        },
        accountingNotice:
          'Operational sales and financial activity report; not a statutory ledger, settlement report, or profit-and-loss statement.',
        completedRefundPaise: null,
        completedRefundKnowledge: 'unavailable_external_execution_deferred',
        netReceivedPaise: null,
        netReceivedKnowledge: 'unavailable_until_completed_refund_execution_is_available',
        groups: out,
      };
    });
  }

  async function products(input, { allRows = false } = {}) {
    const range = normalizeRange(input.from, input.to, clock);
    const filters = {
      from: range.from,
      to: range.to,
      groupBy: input.groupBy,
      slot: input.slot ?? null,
      productId: input.productId ?? null,
      variantId: input.variantId ?? null,
      offeringType: input.offeringType ?? null,
      limit: input.limit,
    };
    const after = cursorDecode(input.cursor, filters, 'products');
    const asOf = clock().toISOString();
    const result = await transaction(async (session) => {
      const fulfillments = await load(
        fulfillmentModel,
        {
          deliveryDate: { $gte: range.from, $lte: range.to },
          ...(input.slot ? { slot: input.slot } : {}),
        },
        'orderId customerId fulfillmentId deliveryDate slot status compositionVersion items commercialLineIds',
        session,
        MAX_FULFILLMENTS,
        { deliveryDate: 1, slot: 1, fulfillmentId: 1 },
      );
      const orderIds = [...new Set(fulfillments.map((row) => row.orderId))];
      if (!orderIds.length) return { sorted: [], page: [], hasMore: false };
      const orders = await load(
        orderModel,
        { orderId: { $in: orderIds } },
        'orderId customerId status paymentMethod paymentState termsSnapshot',
        session,
        MAX_PURCHASES,
      );
      const byOrder = new Map(orders.map((row) => [row.orderId, row]));
      if (orders.length !== orderIds.length)
        throw fail('Fulfillment parent purchase is missing.', 409, 'REPORT_SOURCE_INCONSISTENT');
      const eligible = fulfillments.filter(
        (row) =>
          accepted(byOrder.get(row.orderId)) && row.status !== 'planned' && row.status !== 'voided',
      );
      const acceptedIds = [...new Set(eligible.map((row) => row.orderId))];
      const cancellations = acceptedIds.length
        ? await load(
            cancellationModel,
            { orderId: { $in: acceptedIds } },
            'orderId cancellationId changes occurredAt',
            session,
            MAX_SUPPORTING,
          )
        : [];
      const adjustments = acceptedIds.length
        ? await load(
            adjustmentModel,
            { orderId: { $in: acceptedIds } },
            'orderId cancellationId deliveryEventId allocations merchandiseReductionPaise occurredAt',
            session,
            MAX_SUPPORTING,
          )
        : [];
      const buckets = acceptedIds.length
        ? await load(
            snapshotModel,
            { orderId: { $in: acceptedIds } },
            'orderId customerId bucket products',
            session,
            MAX_SUPPORTING,
            { orderId: 1, bucket: 1 },
          )
        : [];
      checkBytes([...eligible, ...orders, ...cancellations, ...adjustments, ...buckets]);
      const fulfillmentIdsWithUnallocatedAdjustment = new Set(
        adjustments
          .filter((row) => row.deliveryEventId)
          .flatMap((row) => row.allocations ?? [])
          .map((allocation) => allocation.fulfillmentId),
      );
      const cancellationIds = new Set(cancellations.map((row) => row.cancellationId));
      const adjustedCancellationIds = new Set(
        adjustments.filter((row) => row.cancellationId).map((row) => row.cancellationId),
      );
      if (
        adjustments.some((row) => row.cancellationId && !cancellationIds.has(row.cancellationId)) ||
        cancellations.some((row) => !adjustedCancellationIds.has(row.cancellationId))
      )
        throw fail(
          'Cancellation and financial adjustment records cannot be reconciled.',
          409,
          'REPORT_FINANCIAL_INCONSISTENT',
        );
      let itemCount = 0;
      const groups = new Map();
      for (const orderId of acceptedIds) {
        const order = byOrder.get(orderId);
        const groupsForOrder = eligible.filter((row) => row.orderId === orderId);
        const expanded = await expandPurchaseSnapshots(order, groupsForOrder, session, {
          snapshotBuckets: buckets,
          allowPartialFulfillments: true,
          deliveryDateRange: range,
        });
        const lineById = new Map(expanded.lines.map((line) => [line.lineId, line]));
        const removed = new Map();
        for (const cancellation of cancellations.filter((row) => row.orderId === orderId)) {
          for (const change of cancellation.changes?.lineChanges ?? []) {
            const line = lineById.get(change.lineId);
            if (!line)
              throw fail(
                'Cancellation references a missing purchase line.',
                409,
                'REPORT_SOURCE_INCONSISTENT',
              );
            if (line.type === 'weekly') {
              for (const dateChange of change.weeklyDates ?? []) {
                const key = `${change.lineId}|${dateChange.deliveryDate}`;
                removed.set(key, checkedAdd(removed.get(key) ?? 0, dateChange.quantity));
              }
            } else {
              const key = `${change.lineId}|`;
              removed.set(key, checkedAdd(removed.get(key) ?? 0, change.quantity));
            }
          }
        }
        for (const fulfillment of expanded.fulfillments) {
          for (const item of fulfillment.items) {
            itemCount += 1;
            if (itemCount > MAX_ITEMS)
              throw fail('Product report item bound exceeded.', 503, 'REPORT_RESOURCE_LIMIT');
            for (const source of item.sources ?? []) {
              const line = lineById.get(source.lineId);
              if (!line || source.offerType !== line.type)
                throw fail(
                  'Fulfillment source does not match purchase snapshot.',
                  409,
                  'REPORT_SOURCE_INCONSISTENT',
                );
              let product;
              let expectedUnits;
              if (line.type === 'daily') {
                if (
                  line.deliveryDate !== fulfillment.deliveryDate ||
                  line.slot !== fulfillment.slot ||
                  source.componentId
                )
                  throw fail(
                    'Daily fulfillment source date, slot, or component is inconsistent.',
                    409,
                    'REPORT_SOURCE_INCONSISTENT',
                  );
                product = line.product;
                expectedUnits = line.quantity;
              } else if (line.type === 'weekly') {
                if (source.componentId)
                  throw fail(
                    'Weekly fulfillment source cannot identify a Combo component.',
                    409,
                    'REPORT_SOURCE_INCONSISTENT',
                  );
                const selection = line.selections.find(
                  (entry) =>
                    entry.deliveryDate === fulfillment.deliveryDate &&
                    entry.slot === fulfillment.slot,
                );
                product = selection?.product;
                expectedUnits = selection
                  ? checkedMultiply(line.quantity, selection.unitsPerOffer)
                  : null;
              } else {
                if (
                  line.deliveryDate !== fulfillment.deliveryDate ||
                  line.slot !== fulfillment.slot
                )
                  throw fail(
                    'Combo fulfillment source date or slot is inconsistent.',
                    409,
                    'REPORT_SOURCE_INCONSISTENT',
                  );
                const component = line.components.find(
                  (entry) => entry.componentId === source.componentId,
                );
                product = component?.product;
                expectedUnits = component
                  ? checkedMultiply(line.quantity, component.quantityPerOffer)
                  : null;
              }
              if (
                !product ||
                !safe(expectedUnits) ||
                source.units !== expectedUnits ||
                String(product.productId) !== String(item.productId) ||
                product.variantId !== item.variantId
              )
                throw fail(
                  'Historical product snapshot cannot be bound to fulfillment source.',
                  409,
                  'REPORT_SOURCE_INCONSISTENT',
                );
              if (input.productId && String(item.productId).toLowerCase() !== input.productId)
                continue;
              if (input.variantId && item.variantId !== input.variantId) continue;
              if (input.offeringType && line.type !== input.offeringType) continue;
              const keyDate = groupStart(fulfillment.deliveryDate, input.groupBy);
              const key = [keyDate, item.productId, item.variantId].join('|');
              let group = groups.get(key);
              if (!group) {
                group = {
                  periodKey: keyDate,
                  periodFrom: keyDate,
                  periodTo: input.groupBy === 'day' ? keyDate : addBusinessDays(keyDate, 6),
                  productId: String(item.productId),
                  variantId: item.variantId,
                  historicalProductNames: new Set(),
                  historicalVariantNames: new Set(),
                  sellingBaseUnit: product.sellingBaseUnit,
                  originalAcceptedQuantity: 0,
                  cancelledQuantity: 0,
                  otherwiseRemovedQuantity: 0,
                  remainingObligationQuantity: 0,
                  deliveredQuantity: 0,
                  sourceQuantities: { daily: 0, weekly: 0, combo: 0 },
                  attributedOriginalCommercialPaise: 0,
                  attributedAdjustedCommercialPaise: 0,
                  unavailableCommercialSourceTypes: new Set(),
                  attributionGroupCount: 0,
                };
                groups.set(key, group);
              }
              if (fulfillmentIdsWithUnallocatedAdjustment.has(fulfillment.fulfillmentId))
                group.unavailableCommercialSourceTypes.add(
                  'delivery_adjustment_not_attributed_to_product',
                );
              if (group.sellingBaseUnit !== product.sellingBaseUnit)
                throw fail(
                  'Historical product quantities have incompatible units.',
                  409,
                  'REPORT_SOURCE_INCONSISTENT',
                );
              group.historicalProductNames.add(product.productName);
              group.historicalVariantNames.add(product.variantName);
              group.originalAcceptedQuantity = checkedAdd(
                group.originalAcceptedQuantity,
                source.units,
              );
              group.sourceQuantities[line.type] = checkedAdd(
                group.sourceQuantities[line.type],
                source.units,
              );
              const cancelKey =
                line.type === 'weekly'
                  ? `${line.lineId}|${fulfillment.deliveryDate}`
                  : `${line.lineId}|`;
              const removedOffers = removed.get(cancelKey) ?? 0;
              const unitFactor =
                line.type === 'daily'
                  ? 1
                  : line.type === 'weekly'
                    ? line.selections.find(
                        (selection) => selection.deliveryDate === fulfillment.deliveryDate,
                      )?.unitsPerOffer
                    : line.components.find(
                        (component) => component.componentId === source.componentId,
                      )?.quantityPerOffer;
              const removedUnits = checkedMultiply(removedOffers, unitFactor ?? 0);
              if (removedUnits > source.units)
                throw fail(
                  'Cancellation quantity exceeds historical source quantity.',
                  409,
                  'REPORT_SOURCE_INCONSISTENT',
                );
              group.cancelledQuantity = checkedAdd(group.cancelledQuantity, removedUnits);
              const remaining = checkedSubtract(source.units, removedUnits);
              if (
                fulfillment.status === 'cancelled' ||
                fulfillment.status === 'closed_unfulfilled'
              ) {
                group.otherwiseRemovedQuantity = checkedAdd(
                  group.otherwiseRemovedQuantity,
                  remaining,
                );
                group.unavailableCommercialSourceTypes.add(
                  'terminal_fulfillment_adjustment_allocation_unavailable',
                );
              } else
                group.remainingObligationQuantity = checkedAdd(
                  group.remainingObligationQuantity,
                  remaining,
                );
              if (fulfillment.status === 'delivered')
                group.deliveredQuantity = checkedAdd(group.deliveredQuantity, remaining);
              group.attributionGroupCount += 1;
              if (line.type === 'combo')
                group.unavailableCommercialSourceTypes.add('combo_component_revenue_unavailable');
              else if (line.type === 'daily') {
                group.attributedOriginalCommercialPaise = checkedAdd(
                  group.attributedOriginalCommercialPaise,
                  line.lineTotalPaise,
                );
                const reduction = cancellations
                  .filter((row) => row.orderId === orderId)
                  .flatMap((row) => row.changes?.lineChanges ?? [])
                  .filter((change) => change.lineId === line.lineId)
                  .reduce(
                    (sum, change) =>
                      checkedAdd(sum, checkedMultiply(line.unitPricePaise, change.quantity)),
                    0,
                  );
                if (reduction > line.lineTotalPaise)
                  throw fail(
                    'Daily product adjustment exceeds its original line value.',
                    409,
                    'REPORT_FINANCIAL_INCONSISTENT',
                  );
                group.attributedAdjustedCommercialPaise = checkedAdd(
                  group.attributedAdjustedCommercialPaise,
                  line.lineTotalPaise - reduction,
                );
              } else {
                const allocation = line.weeklyDailyAllocations?.find(
                  (row) => row.deliveryDate === fulfillment.deliveryDate,
                );
                if (!allocation)
                  group.unavailableCommercialSourceTypes.add('weekly_allocation_missing');
                else {
                  const reductionPaise = checkedMultiply(
                    allocation.unitMerchandisePaise,
                    removedOffers,
                  );
                  if (reductionPaise > allocation.merchandisePaise)
                    throw fail(
                      'Weekly product adjustment exceeds its date allocation.',
                      409,
                      'REPORT_FINANCIAL_INCONSISTENT',
                    );
                  group.attributedOriginalCommercialPaise = checkedAdd(
                    group.attributedOriginalCommercialPaise,
                    allocation.merchandisePaise,
                  );
                  group.attributedAdjustedCommercialPaise = checkedAdd(
                    group.attributedAdjustedCommercialPaise,
                    allocation.merchandisePaise - reductionPaise,
                  );
                }
              }
            }
          }
        }
      }
      if (groups.size > MAX_GROUPS)
        throw fail('Product report group bound exceeded.', 503, 'REPORT_RESOURCE_LIMIT');
      const sorted = [...groups.values()].sort(
        (a, b) =>
          a.periodKey.localeCompare(b.periodKey) ||
          a.productId.localeCompare(b.productId) ||
          a.variantId.localeCompare(b.variantId),
      );
      const afterIndex = after
        ? sorted.findIndex((row) => `${row.periodKey}|${row.productId}|${row.variantId}` === after)
        : -1;
      if (after && afterIndex < 0)
        throw fail(
          'Product report cursor no longer identifies a group.',
          400,
          'INVALID_REPORT_CURSOR',
        );
      const page = sorted.slice(afterIndex + 1, afterIndex + 1 + input.limit);
      return { sorted, page, hasMore: afterIndex + 1 + page.length < sorted.length };
    });
    const sourceGroups = allRows ? result.sorted : result.page;
    const rows = sourceGroups.map((group) => {
      const unknown = group.unavailableCommercialSourceTypes.size > 0;
      return {
        ...group,
        periodFrom: group.periodKey < range.from ? range.from : group.periodKey,
        periodTo: group.periodTo > range.to ? range.to : group.periodTo,
        historicalProductNames: [...group.historicalProductNames].sort(),
        historicalVariantNames: [...group.historicalVariantNames].sort(),
        productLabel: [...group.historicalProductNames].sort()[0],
        variantLabel: [...group.historicalVariantNames].sort()[0],
        commercialAttribution: {
          originalAttributedPaise: group.attributedOriginalCommercialPaise,
          adjustedAttributedPaise: group.attributedAdjustedCommercialPaise,
          state: unknown
            ? group.attributedOriginalCommercialPaise
              ? 'partial'
              : 'unavailable'
            : 'complete',
          unavailableReasons: [...group.unavailableCommercialSourceTypes].sort(),
        },
        attributionGroupCount: undefined,
        unavailableCommercialSourceTypes: undefined,
        attributedOriginalCommercialPaise: undefined,
        attributedAdjustedCommercialPaise: undefined,
      };
    });
    const last = sourceGroups.at(-1);
    return {
      filters,
      asOf,
      dateBasis: 'scheduled fulfillment delivery business date in Asia/Kolkata',
      consistency:
        'single MongoDB snapshot transaction per request; separate cursor pages observe separate snapshots',
      labelRule:
        'lexicographically smallest historical product and variant label within each stable product/variant group',
      categoryKnowledge: 'unavailable_historical_category_not_snapshotted',
      groups: rows,
      pagination: {
        limit: input.limit,
        hasMore: allRows ? false : result.hasMore,
        nextCursor:
          !allRows && result.hasMore && last
            ? cursorEncode(
                `${last.periodKey}|${last.productId}|${last.variantId}`,
                filters,
                'products',
              )
            : null,
      },
      resourceLimits: {
        maximumFulfillments: MAX_FULFILLMENTS,
        maximumPurchases: MAX_PURCHASES,
        maximumItems: MAX_ITEMS,
        maximumSupportingRecords: MAX_SUPPORTING,
        maximumGroups: MAX_GROUPS,
        maximumSupportingBsonBytes: MAX_BSON_BYTES,
      },
    };
  }

  async function customers(input = {}) {
    const range = normalizeRange(input.from, input.to, clock, true);
    const asOf = clock().toISOString();
    return transaction(async (session) => {
      const periodEnd = businessDateTimeToUtc(addBusinessDays(range.to, 1), '00:00:00');
      const registrations = await userModel
        .countDocuments({ role: 'customer', createdAt: { $lt: periodEnd } })
        .session(session)
        .maxTimeMS(10_000);
      const newRegistrations = await userModel
        .countDocuments({ role: 'customer', createdAt: dateBounds(range.from, range.to) })
        .session(session)
        .maxTimeMS(10_000);
      if (registrations > MAX_SUPPORTING || newRegistrations > MAX_SUPPORTING)
        throw fail(
          'Customer account report resource bound exceeded.',
          503,
          'REPORT_RESOURCE_LIMIT',
        );
      const activeOrders = await load(
        orderModel,
        { acceptedAt: { $gte: businessDateTimeToUtc(range.from, '00:00:00'), $lt: periodEnd } },
        'orderId customerId status paymentMethod paymentState acceptedAt termsSnapshot',
        session,
        MAX_PURCHASES,
      );
      const qualifying = activeOrders.filter(accepted);
      const customerIds = [...new Set(qualifying.map((order) => String(order.customerId)))];
      const history = customerIds.length
        ? await load(
            orderModel,
            { customerId: { $in: customerIds }, acceptedAt: { $lt: periodEnd } },
            'customerId orderId status paymentMethod paymentState acceptedAt termsSnapshot',
            session,
            MAX_SUPPORTING,
            { customerId: 1, acceptedAt: 1, orderId: 1 },
          )
        : [];
      const activeIds = qualifying.map((order) => order.orderId);
      const adjustments = activeIds.length
        ? await load(
            adjustmentModel,
            { orderId: { $in: activeIds } },
            'orderId payableReductionPaise',
            session,
            MAX_SUPPORTING,
          )
        : [];
      checkBytes([...qualifying, ...history, ...adjustments]);
      const reductionByOrder = new Map();
      for (const adjustment of adjustments)
        reductionByOrder.set(
          adjustment.orderId,
          checkedAdd(
            reductionByOrder.get(adjustment.orderId) ?? 0,
            adjustment.payableReductionPaise,
          ),
        );
      const counts = new Map();
      const firstDates = new Map();
      for (const order of history.filter(accepted)) {
        const customerId = String(order.customerId);
        counts.set(customerId, checkedAdd(counts.get(customerId) ?? 0, 1));
        const day = dateOf(order.acceptedAt);
        const previous = firstDates.get(customerId);
        if (day && (!previous || day < previous)) firstDates.set(customerId, day);
      }
      let adjustedPaise = 0;
      let unknownOrderValueCount = 0;
      let knownOrderValueCount = 0;
      for (const order of qualifying) {
        const financial = order.termsSnapshot?.financial;
        const reductions = reductionByOrder.get(order.orderId) ?? 0;
        if (!safe(financial?.totalPaise) || !safe(reductions)) unknownOrderValueCount += 1;
        else
          adjustedPaise = checkedAdd(
            adjustedPaise,
            checkedSubtract(financial.totalPaise, reductions),
          );
        if (safe(financial?.totalPaise) && safe(reductions)) knownOrderValueCount += 1;
      }
      const active = customerIds.length;
      const repeat = customerIds.filter((id) => (counts.get(id) ?? 0) >= 2).length;
      const firstTime = customerIds.filter(
        (id) => firstDates.get(id) >= range.from && firstDates.get(id) <= range.to,
      ).length;
      const acceptedPurchaseCount = qualifying.length;
      return {
        filters: { from: range.from, to: range.to },
        asOf,
        dateBasis:
          'registrations use User.createdAt; purchases use Order.acceptedAt; adjusted values observed at report asOf',
        registrations: {
          registeredCustomerAccountsByPeriodEnd: registrations,
          newCustomerRegistrations: newRegistrations,
          knowledge:
            'retained customer account records only; deleted historical accounts cannot be reconstructed',
        },
        purchasing: {
          acceptedPurchaseCount,
          activePurchasingCustomers: active,
          firstTimePurchasingCustomers: firstTime,
          historicalRepeatPurchasingCustomers: repeat,
          repeatCustomerRate: active ? Math.round((repeat / active) * 1_000_000) / 1_000_000 : null,
          repeatCustomerRateUnit: 'ratio rounded to 6 decimal places',
          averagePurchaseFrequency: active
            ? Math.round((acceptedPurchaseCount / active) * 1_000_000) / 1_000_000
            : null,
          averagePurchaseFrequencyUnit:
            'accepted purchases per active customer, rounded to 6 decimal places',
          firstTimeAndRepeatMayOverlap: true,
          historicalRepeatDefinition:
            'at least two accepted purchases by period end and at least one accepted purchase in selected range; later purchases excluded',
          averageAdjustedCommercialOrderValuePaise:
            acceptedPurchaseCount && !unknownOrderValueCount
              ? Math.floor(
                  checkedAdd(adjustedPaise, Math.floor(acceptedPurchaseCount / 2)) /
                    acceptedPurchaseCount,
                )
              : null,
          knownAdjustedCommercialOrderValueCount: knownOrderValueCount,
          adjustedCommercialKnowledge: unknownOrderValueCount
            ? knownOrderValueCount
              ? 'partial'
              : 'unavailable'
            : 'complete',
          unknownAcceptedOrderValueCount: unknownOrderValueCount,
        },
        asOfSemantics:
          'adjusted commercial values reflect current durable adjustments observed at asOf',
        resourceLimits: {
          maximumActivePurchases: MAX_PURCHASES,
          maximumHistoricalPurchases: MAX_SUPPORTING,
          maximumRelevantCustomers: MAX_PURCHASES,
          databaseOperationTimeoutMs: 10_000,
        },
      };
    });
  }

  async function deliveries(input, { allRows = false } = {}) {
    const range = normalizeRange(input.from, input.to, clock);
    const periodsList = periods(range.from, range.to, input.groupBy);
    const filters = {
      from: range.from,
      to: range.to,
      groupBy: input.groupBy,
      slot: input.slot ?? null,
      status: input.status ?? null,
    };
    const after = cursorDecode(input.cursor, filters, 'deliveries');
    const asOf = clock().toISOString();
    const result = await transaction(async (session) => {
      const rows = await load(
        fulfillmentModel,
        {
          deliveryDate: { $gte: range.from, $lte: range.to },
          ...(input.slot ? { slot: input.slot } : {}),
        },
        'orderId fulfillmentId deliveryDate slot status',
        session,
        MAX_FULFILLMENTS,
        { deliveryDate: 1, slot: 1, fulfillmentId: 1 },
      );
      const ids = [...new Set(rows.map((row) => row.orderId))];
      const orders = ids.length
        ? await load(
            orderModel,
            { orderId: { $in: ids } },
            'orderId status paymentMethod paymentState',
            session,
            MAX_PURCHASES,
          )
        : [];
      const parent = new Map(orders.map((row) => [row.orderId, row]));
      if (orders.length !== ids.length)
        throw fail('Fulfillment parent purchase is missing.', 409, 'REPORT_SOURCE_INCONSISTENT');
      const groups = new Map();
      for (const period of periodsList)
        for (const slot of ORDER_SLOTS)
          groups.set(`${period.key}|${slot}`, {
            periodFrom: period.from,
            periodTo: period.to,
            periodKey: period.key,
            slot,
            totalFulfillments: 0,
            totalFulfillmentRecords: 0,
            unpaidPlannedFulfillments: 0,
            unpaidVoidedFulfillments: 0,
            acceptedObligations: 0,
            deliveredAcceptedObligations: 0,
            statusCounts: Object.fromEntries(FULFILLMENT_STATUSES.map((status) => [status, 0])),
            acceptedStatusCounts: Object.fromEntries(
              FULFILLMENT_STATUSES.map((status) => [status, 0]),
            ),
          });
      for (const row of rows) {
        if (input.status && row.status !== input.status) continue;
        const period = periodsList.find(
          (item) => row.deliveryDate >= item.from && row.deliveryDate <= item.to,
        );
        if (!period) continue;
        const group = groups.get(`${period.key}|${row.slot}`);
        group.totalFulfillments += 1;
        group.totalFulfillmentRecords += 1;
        group.statusCounts[row.status] += 1;
        const isAccepted = accepted(parent.get(row.orderId));
        if (!isAccepted && row.status === 'planned') group.unpaidPlannedFulfillments += 1;
        if (!isAccepted && row.status === 'voided') group.unpaidVoidedFulfillments += 1;
        if (isAccepted && !['planned', 'voided'].includes(row.status)) {
          group.acceptedObligations += 1;
          group.acceptedStatusCounts[row.status] += 1;
          if (row.status === 'delivered') group.deliveredAcceptedObligations += 1;
        }
      }
      const sorted = [...groups.values()].sort(
        (a, b) =>
          a.periodKey.localeCompare(b.periodKey) ||
          ORDER_SLOTS.indexOf(a.slot) - ORDER_SLOTS.indexOf(b.slot),
      );
      const afterIndex = after
        ? sorted.findIndex((group) => `${group.periodKey}|${group.slot}` === after)
        : -1;
      if (after && afterIndex < 0)
        throw fail('Delivery report cursor is invalid.', 400, 'INVALID_REPORT_CURSOR');
      const start = afterIndex + 1;
      const page = allRows ? sorted : sorted.slice(start, start + input.limit);
      return { sorted, page, hasMore: !allRows && start + page.length < sorted.length };
    });
    const source = allRows ? result.sorted : result.page;
    return {
      filters,
      asOf,
      stateBasis:
        'current fulfillment state observed at asOf; scheduled delivery business date in Asia/Kolkata',
      completionRateSemantics: input.status
        ? 'unavailable_for_status_filtered_groups'
        : 'delivered accepted obligations divided by all accepted obligations including cancelled and closed_unfulfilled; excludes unpaid planned and voided; not on-time or finalized success rate',
      groups: source.map((group) => ({
        ...group,
        completionRate:
          input.status || !group.acceptedObligations
            ? null
            : Math.round(
                (group.deliveredAcceptedObligations / group.acceptedObligations) * 1_000_000,
              ) / 1_000_000,
        completionRateUnit: 'ratio rounded to 6 decimal places',
      })),
      pagination: {
        limit: input.limit,
        hasMore: result.hasMore,
        nextCursor:
          result.hasMore && result.page.length
            ? cursorEncode(
                `${result.page.at(-1).periodKey}|${result.page.at(-1).slot}`,
                filters,
                'deliveries',
              )
            : null,
      },
      resourceLimits: {
        maximumFulfillments: MAX_FULFILLMENTS,
        maximumPurchases: MAX_PURCHASES,
        maximumSupportingBsonBytes: MAX_BSON_BYTES,
        databaseOperationTimeoutMs: 10_000,
      },
    };
  }

  return { dashboard, sales, products, customers, deliveries };
}
