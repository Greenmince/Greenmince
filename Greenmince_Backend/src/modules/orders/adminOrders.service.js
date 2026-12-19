import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import Order from '../../models/Order.js';
import Fulfillment from '../../models/Fulfillment.js';
import Payment from '../../models/Payment.js';
import PurchaseEvent from '../../models/PurchaseEvent.js';
import FulfillmentEvent from '../../models/FulfillmentEvent.js';
import { Cancellation, FinancialAdjustment, RefundObligation } from '../../models/Cancellation.js';
import { PARENT_ORDER_STATUSES } from '../../constants/order.constants.js';
import { AppError } from '../../utils/AppError.js';
import { businessDateTimeToUtc, getBusinessDateTime } from '../../utils/scheduling/businessTime.js';
import { expandPurchaseSnapshots, resolveEffectiveDeliveryDetails } from './purchaseSnapshots.js';
import { checkedAdd, checkedSubtract } from './orderCalculations.js';

const fail = (message, status, code) => new AppError(message, status, code);
const DAY = 86_400_000;
const safe = (n) => Number.isSafeInteger(n) && n >= 0;
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cursorEncode = (row, filters) =>
  Buffer.from(
    JSON.stringify({
      createdAt: row.createdAt.toISOString(),
      orderId: row.orderId,
      filters: fingerprint(filters),
    }),
  ).toString('base64url');

function cursorDecode(cursor, filters) {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const createdAt = new Date(value.createdAt);
    if (
      !value ||
      !Number.isFinite(createdAt.getTime()) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        value.orderId,
      ) ||
      value.filters !== fingerprint(filters) ||
      Buffer.from(JSON.stringify(value)).toString('base64url') !== cursor
    )
      throw new Error();
    return { createdAt, orderId: value.orderId };
  } catch {
    throw fail(
      'Purchase cursor is invalid or belongs to different filters.',
      400,
      'INVALID_PURCHASE_CURSOR',
    );
  }
}

function dateBounds(from, to) {
  const range = {};
  if (from) range.$gte = businessDateTimeToUtc(from, '00:00:00');
  if (to) {
    const next = new Date(`${to}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    range.$lt = businessDateTimeToUtc(next.toISOString().slice(0, 10), '00:00:00');
  }
  return range;
}

function customerMatch(filters) {
  if (filters.customerId) return { customerId: new mongoose.Types.ObjectId(filters.customerId) };
  if (filters.email) return { 'termsSnapshot.customer.email': filters.email };
  if (filters.mobile) return { 'termsSnapshot.customer.mobile': filters.mobile };
  return {};
}

function addSafe(total, value) {
  if (!safe(value)) return null;
  if (total === null) return null;
  const next = total + value;
  return safe(next) ? next : null;
}

export function createAdminOrdersService({ clock = () => new Date() } = {}) {
  async function list(filters) {
    const { limit, cursor, ...query } = filters;
    for (const [start, end, field] of [
      [query.createdFrom, query.createdTo, 'creation'],
      [query.deliveryFrom, query.deliveryTo, 'delivery'],
    ]) {
      if (Boolean(start) !== Boolean(end))
        throw fail(`Both ends of the ${field} date range are required.`, 400, 'DATE_RANGE_INVALID');
      if (start && (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY > 30)
        throw fail(
          `The ${field} date range cannot exceed 31 calendar days.`,
          400,
          'DATE_RANGE_TOO_LARGE',
        );
    }
    const decoded = cursorDecode(cursor, query);
    const match = customerMatch(query);
    if (query.status) match.status = query.status;
    if (query.paymentStatus) match.paymentState = query.paymentStatus;
    if (query.createdFrom || query.createdTo)
      match.createdAt = dateBounds(query.createdFrom, query.createdTo);
    if (decoded)
      match.$or = [
        { createdAt: { $lt: decoded.createdAt } },
        { createdAt: decoded.createdAt, orderId: { $lt: decoded.orderId } },
      ];
    const fulfillmentCriteria = {};
    if (query.deliveryFrom || query.deliveryTo)
      fulfillmentCriteria.deliveryDate = {
        ...(query.deliveryFrom ? { $gte: query.deliveryFrom } : {}),
        ...(query.deliveryTo ? { $lte: query.deliveryTo } : {}),
      };
    if (query.slot) fulfillmentCriteria.slot = query.slot;
    if (query.fulfillmentStatus) fulfillmentCriteria.status = query.fulfillmentStatus;
    const needsFulfillment = Object.keys(fulfillmentCriteria).length > 0;
    const pipeline = [{ $match: match }];
    if (needsFulfillment) {
      pipeline.push(
        {
          $lookup: {
            from: 'fulfillments',
            let: { purchase: '$orderId' },
            pipeline: [
              { $match: { $expr: { $eq: ['$orderId', '$$purchase'] }, ...fulfillmentCriteria } },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'matchingFulfillment',
          },
        },
        { $match: { 'matchingFulfillment.0': { $exists: true } } },
      );
    }
    pipeline.push(
      { $sort: { createdAt: -1, orderId: -1 } },
      { $limit: limit + 1 },
      {
        $project: {
          orderId: 1,
          orderNumber: 1,
          status: 1,
          paymentState: 1,
          createdAt: 1,
          customer: '$termsSnapshot.customer',
          lines: '$termsSnapshot.lines',
          financial: '$termsSnapshot.financial',
        },
      },
    );
    const rows = await Order.aggregate(pipeline).option({ maxTimeMS: 5000 });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const ids = page.map((row) => row.orderId);
    const [adjustments, payments, refunds] = ids.length
      ? await Promise.all([
          FinancialAdjustment.aggregate([
            { $match: { orderId: { $in: ids } } },
            { $group: { _id: '$orderId', total: { $sum: '$payableReductionPaise' } } },
          ]),
          Payment.aggregate([
            { $match: { orderId: { $in: ids }, status: 'captured' } },
            {
              $group: {
                _id: '$orderId',
                total: { $sum: '$verifiedAmountPaise' },
                missing: {
                  $sum: { $cond: [{ $eq: [{ $type: '$verifiedAmountPaise' }, 'number'] }, 0, 1] },
                },
              },
            },
          ]),
          RefundObligation.aggregate([
            { $match: { orderId: { $in: ids }, status: 'pending_execution' } },
            { $group: { _id: '$orderId', total: { $sum: '$amountPaise' } } },
          ]),
        ])
      : [[], [], []];
    const adj = new Map(adjustments.map((row) => [row._id, row.total]));
    const pay = new Map(payments.map((row) => [row._id, row]));
    const ref = new Map(refunds.map((row) => [row._id, row.total]));
    return {
      items: page.map((row) => {
        const original = row.financial?.totalPaise;
        const reduction = adj.get(row.orderId) ?? 0;
        if (!safe(original) || !safe(reduction) || reduction > original)
          throw fail(
            'Purchase financial summary cannot be reconciled.',
            409,
            'FINANCIAL_RECONCILIATION_REQUIRED',
          );
        const captured = pay.get(row.orderId);
        return {
          orderId: row.orderId,
          orderNumber: row.orderNumber,
          createdAt: row.createdAt,
          status: row.status,
          paymentStatus: row.paymentState,
          customer: row.customer,
          commercialLineCount: row.lines?.length ?? 0,
          originalPayablePaise: original,
          adjustedPayablePaise: checkedSubtract(original, reduction),
          verifiedCapturedPaise:
            captured && captured.missing === 0 && safe(captured.total) ? captured.total : null,
          pendingRefundPaise: ref.get(row.orderId) ?? 0,
        };
      }),
      limit,
      nextCursor: hasMore ? cursorEncode(page.at(-1), query) : null,
    };
  }

  async function detail(orderId) {
    const order = await Order.findOne({ orderId }).lean();
    if (!order) throw fail('Purchase not found.', 404, 'RESOURCE_NOT_FOUND');
    const [
      groups,
      adjustments,
      cancellations,
      refunds,
      payments,
      purchaseEvents,
      fulfillmentEvents,
    ] = await Promise.all([
      Fulfillment.find({ orderId })
        .sort({ deliveryDate: 1, slot: 1, fulfillmentId: 1 })
        .limit(501)
        .lean(),
      FinancialAdjustment.find({ orderId })
        .sort({ occurredAt: 1, adjustmentId: 1 })
        .limit(501)
        .lean(),
      Cancellation.find({ orderId }).sort({ occurredAt: -1, cancellationId: -1 }).limit(101).lean(),
      RefundObligation.find({ orderId })
        .sort({ createdAt: -1, obligationId: -1 })
        .limit(501)
        .lean(),
      Payment.find({ orderId }).sort({ createdAt: -1, paymentId: -1 }).limit(101).lean(),
      PurchaseEvent.find({ orderId }).sort({ occurredAt: -1, eventId: -1 }).limit(100).lean(),
      FulfillmentEvent.find({ orderId })
        .sort({ occurredAt: -1, operationId: -1 })
        .limit(100)
        .lean(),
    ]);
    if (groups.length > 500 || adjustments.length > 500 || refunds.length > 500)
      throw fail(
        'Purchase history exceeds its supported bounds.',
        409,
        'PURCHASE_HISTORY_LIMIT_EXCEEDED',
      );
    const snapshots = await expandPurchaseSnapshots(order, groups, null);
    const adjustmentTotal = adjustments.reduce(
      (sum, row) => checkedAdd(sum, row.payableReductionPaise),
      0,
    );
    const original = order.termsSnapshot.financial.totalPaise;
    if (!safe(original) || adjustmentTotal > original)
      throw fail(
        'Purchase financial summary cannot be reconciled.',
        409,
        'FINANCIAL_RECONCILIATION_REQUIRED',
      );
    const cancelled = new Map();
    for (const record of cancellations)
      for (const change of record.changes?.lineChanges ?? []) {
        const state = cancelled.get(change.lineId) ?? { total: 0, dates: new Map() };
        state.total = checkedAdd(state.total, change.quantity);
        for (const item of change.weeklyDates ?? [])
          state.dates.set(
            item.deliveryDate,
            checkedAdd(state.dates.get(item.deliveryDate) ?? 0, item.quantity),
          );
        cancelled.set(change.lineId, state);
      }
    const lines = snapshots.lines.map((line) => {
      const state = cancelled.get(line.lineId) ?? { total: 0, dates: new Map() };
      const weekly = line.type === 'weekly';
      const cancelledQty = weekly
        ? Math.min(...line.selections.map((item) => state.dates.get(item.deliveryDate) ?? 0))
        : state.total;
      return {
        ...line,
        originalQuantity: line.quantity,
        cancelledQuantity: cancelledQty,
        remainingQuantity: Math.max(0, line.quantity - cancelledQty),
        ...(weekly
          ? {
              remainingByDate: line.selections.map((item) => ({
                deliveryDate: item.deliveryDate,
                quantity: Math.max(0, line.quantity - (state.dates.get(item.deliveryDate) ?? 0)),
              })),
            }
          : {}),
      };
    });
    const fulfillments = snapshots.fulfillments;
    const pendingRefundPaise = refunds
      .filter((row) => row.status === 'pending_execution')
      .reduce((sum, row) => checkedAdd(sum, row.amountPaise), 0);
    return {
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      createdAt: order.createdAt,
      status: order.status,
      customer: order.termsSnapshot.customer,
      commercial: {
        lines,
        financial: {
          currency: order.termsSnapshot.financial.currency,
          originalMerchandisePaise: order.termsSnapshot.financial.merchandiseSubtotalPaise,
          originalDeliveryPaise: order.termsSnapshot.financial.deliveryTotalPaise,
          originalTotalPaise: original,
          adjustedTotalPaise: checkedSubtract(original, adjustmentTotal),
          deliveryFeeStatus: order.termsSnapshot.financial.deliveryFeeStatus,
        },
      },
      payment: {
        status: order.paymentState,
        verifiedCapturedPaise: (() => {
          const captures = payments.filter((item) => item.status === 'captured');
          if (
            payments.length > 100 ||
            !captures.length ||
            captures.some((item) => !safe(item.verifiedAmountPaise))
          )
            return null;
          return captures.reduce((total, item) => checkedAdd(total, item.verifiedAmountPaise), 0);
        })(),
        currency: 'INR',
        pendingRefundPaise,
        completedRefundPaise: null,
        completedRefundKnowledge: 'unavailable_external_execution_deferred',
      },
      fulfillments: fulfillments.map(
        ({
          fulfillmentId,
          suffix,
          deliveryDate,
          slot,
          status,
          address,
          effectiveDeliveryDetails,
          financialAllocation,
          items,
          timestamps,
        }) => ({
          fulfillmentId,
          fulfillmentNumber: `${order.orderNumber}-${suffix}`,
          deliveryDate,
          slot,
          status,
          address,
          originalDeliveryDetails: address,
          effectiveDeliveryDetails: resolveEffectiveDeliveryDetails({
            address,
            effectiveDeliveryDetails,
          }),
          financialAllocation,
          items,
          timestamps,
        }),
      ),
      adjustments: adjustments.map(
        ({ adjustmentId, occurredAt, payableReductionPaise, allocations }) => ({
          adjustmentId,
          occurredAt,
          payableReductionPaise,
          allocations,
        }),
      ),
      cancellations: cancellations
        .slice(0, 100)
        .map(({ cancellationId, occurredAt, changes, reasonCode, actorRole }) => ({
          cancellationId,
          occurredAt,
          changes,
          reasonCode,
          actorRole,
        })),
      refundObligations: refunds.map(({ status, source, amountPaise, currency, createdAt }) => ({
        status,
        source,
        amountPaise,
        currency,
        createdAt,
      })),
      auditHistory: [
        ...purchaseEvents.map(({ eventId, eventType, occurredAt }) => ({
          eventId,
          eventType,
          occurredAt,
        })),
        ...fulfillmentEvents.map(
          ({
            operationId,
            fulfillmentId,
            eventType,
            occurredAt,
            actorRole,
            previousStatus,
            resultingStatus,
            reasonCode,
            customerSafeReason,
            financialReconciliation,
            financialTreatment,
            adjustmentPaise,
          }) => ({
            operationId,
            fulfillmentId,
            eventType,
            occurredAt,
            actorRole,
            previousStatus,
            resultingStatus,
            reasonCode,
            ...(customerSafeReason ? { customerSafeReason } : {}),
            ...(financialReconciliation ? { financialReconciliation } : {}),
            ...(financialTreatment ? { financialTreatment } : {}),
            ...(Number.isSafeInteger(adjustmentPaise) ? { adjustmentPaise } : {}),
          }),
        ),
      ]
        .sort((a, b) => b.occurredAt - a.occurredAt)
        .slice(0, 100),
      cancellationHistoryTruncated: cancellations.length > 100,
      auditHistoryTruncated:
        purchaseEvents.length === 100 ||
        fulfillmentEvents.length === 100 ||
        purchaseEvents.length + fulfillmentEvents.length > 100,
    };
  }

  async function byNumber(orderNumber) {
    const order = await Order.findOne({ orderNumber }).select('orderId').lean();
    if (!order) throw fail('Purchase not found.', 404, 'RESOURCE_NOT_FOUND');
    return detail(order.orderId);
  }

  async function summary({ from, to }) {
    const current = getBusinessDateTime(clock()).businessDate;
    from ??= to ?? current;
    to ??= from;
    const first = new Date(`${from}T00:00:00.000Z`);
    const last = new Date(`${to}T00:00:00.000Z`);
    const inclusiveDays = Math.floor((last - first) / DAY) + 1;
    if (inclusiveDays > 31)
      throw fail('Summary range cannot exceed 31 calendar days.', 400, 'SUMMARY_RANGE_TOO_LARGE');
    const bounds = dateBounds(from, to);
    const pipeline = [
      { $match: { createdAt: bounds } },
      {
        $lookup: {
          from: 'payments',
          let: { purchase: '$orderId' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [{ $eq: ['$orderId', '$$purchase'] }, { $eq: ['$status', 'captured'] }],
                },
              },
            },
            {
              $group: {
                _id: null,
                total: {
                  $sum: {
                    $cond: [
                      { $eq: [{ $type: '$verifiedAmountPaise' }, 'number'] },
                      '$verifiedAmountPaise',
                      0,
                    ],
                  },
                },
                missing: {
                  $sum: {
                    $cond: [{ $eq: [{ $type: '$verifiedAmountPaise' }, 'number'] }, 0, 1],
                  },
                },
              },
            },
          ],
          as: 'captured',
        },
      },
      {
        $lookup: {
          from: 'financialAdjustments',
          let: { purchase: '$orderId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$orderId', '$$purchase'] } } },
            { $group: { _id: null, total: { $sum: '$payableReductionPaise' } } },
          ],
          as: 'adjustments',
        },
      },
      {
        $lookup: {
          from: 'refundObligations',
          let: { purchase: '$orderId' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$orderId', '$$purchase'] },
                    { $eq: ['$status', 'pending_execution'] },
                  ],
                },
              },
            },
            { $group: { _id: null, total: { $sum: '$amountPaise' } } },
          ],
          as: 'refunds',
        },
      },
      {
        $project: {
          status: 1,
          paymentState: 1,
          total: '$termsSnapshot.financial.totalPaise',
          captured: { $arrayElemAt: ['$captured.total', 0] },
          capturedMissing: { $arrayElemAt: ['$captured.missing', 0] },
          adjustments: { $arrayElemAt: ['$adjustments.total', 0] },
          refunds: { $arrayElemAt: ['$refunds.total', 0] },
        },
      },
    ];
    const purchaseStatuses = Object.fromEntries(PARENT_ORDER_STATUSES.map((status) => [status, 0]));
    const paymentStatuses = Object.fromEntries(
      ['pending', 'captured', 'failed', 'reconciliation_required', 'cod_due', 'cod_collected'].map(
        (status) => [status, 0],
      ),
    );
    const result = {
      purchaseCount: 0,
      purchaseStatuses,
      paymentStatuses,
      originalCommercialPaise: 0,
      adjustedCommercialPaise: 0,
      verifiedCapturedPaise: 0,
      pendingRefundPaise: 0,
      completedRefundPaise: null,
      netReceivedPaise: null,
      unknownFinancialValueCount: 0,
      unknownCapturedPurchaseCount: 0,
      completedRefundKnowledge: 'unavailable_external_execution_deferred',
    };
    const cursor = Order.aggregate(pipeline)
      .option({ maxTimeMS: 15000 })
      .cursor({ batchSize: 100 });
    let unknownCommercial = false;
    let unknownRefund = false;
    for await (const row of cursor) {
      result.purchaseCount += 1;
      if (purchaseStatuses[row.status] !== undefined) purchaseStatuses[row.status] += 1;
      if (paymentStatuses[row.paymentState] !== undefined) paymentStatuses[row.paymentState] += 1;
      const reductions = row.adjustments ?? 0;
      const refund = row.refunds ?? 0;
      if (!safe(row.total) || !safe(reductions) || reductions > row.total) {
        unknownCommercial = true;
        result.unknownFinancialValueCount += 1;
      } else {
        result.originalCommercialPaise = addSafe(result.originalCommercialPaise, row.total);
        result.adjustedCommercialPaise = addSafe(
          result.adjustedCommercialPaise,
          checkedSubtract(row.total, reductions),
        );
      }
      if (safe(row.captured) && (row.capturedMissing ?? 0) === 0)
        result.verifiedCapturedPaise = addSafe(result.verifiedCapturedPaise, row.captured);
      else result.unknownCapturedPurchaseCount += 1;
      if (!safe(refund)) {
        unknownRefund = true;
        result.unknownFinancialValueCount += 1;
      } else result.pendingRefundPaise = addSafe(result.pendingRefundPaise, refund);
    }
    if (unknownCommercial) {
      result.originalCommercialPaise = null;
      result.adjustedCommercialPaise = null;
    }
    if (unknownRefund) result.pendingRefundPaise = null;
    if (
      result.originalCommercialPaise === null ||
      result.adjustedCommercialPaise === null ||
      result.pendingRefundPaise === null
    )
      result.unknownFinancialValueCount += 1;
    if (result.verifiedCapturedPaise === null && !result.unknownCapturedPurchaseCount)
      result.unknownCapturedPurchaseCount += 1;
    if (result.unknownCapturedPurchaseCount) result.verifiedCapturedPaise = null;
    result.netReceivedKnowledge = 'unknown_until_completed_refund_execution_is_available';
    return { dateBasis: 'purchase_creation_Asia/Kolkata', from, to, currency: 'INR', ...result };
  }

  return { list, detail, byNumber, summary };
}
