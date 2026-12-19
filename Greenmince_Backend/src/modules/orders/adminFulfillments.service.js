import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import AuditLog from '../../models/AuditLog.js';
import CapacityAllocation from '../../models/CapacityAllocation.js';
import { Cancellation } from '../../models/Cancellation.js';
import Fulfillment from '../../models/Fulfillment.js';
import FulfillmentEvent from '../../models/FulfillmentEvent.js';
import Order from '../../models/Order.js';
import { FULFILLMENT_STATUSES, ORDER_SLOTS } from '../../constants/order.constants.js';
import { AppError } from '../../utils/AppError.js';
import { getBusinessDateTime } from '../../utils/scheduling/businessTime.js';
import { fulfillmentOperationView, resolveEffectiveDeliveryDetails } from './purchaseSnapshots.js';
import { authorizeLifecycleWrite } from './lifecyclePersistence.js';
import { checkedAdd, checkedMultiply, checkedSubtract } from './orderCalculations.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';

const fail = (message, status, code) => new AppError(message, status, code);
const DAY = 86_400_000;
const ACTIVE_STATUSES = new Set([
  'scheduled',
  'preparing',
  'prepared',
  'packed',
  'out_for_delivery',
  'delivery_failed',
]);
const ACCEPTED_PURCHASE_STATUSES = new Set(['confirmed', 'in_progress']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const fulfillmentNumberPattern = /^(GM-\d{8}-\d{6})-(F\d{2,3})$/u;
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key = (orderId, lineId, deliveryDate = '') => `${orderId}|${lineId}|${deliveryDate}`;
const slotOrdinal = (slot) => ORDER_SLOTS.indexOf(slot);

function rangeFor({ deliveryDate, from, to }, defaultDate, maximumDays = 31) {
  const start = deliveryDate ?? from ?? defaultDate;
  const end = deliveryDate ?? to ?? start;
  const days =
    Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY) + 1;
  if (days < 1 || days > maximumDays)
    throw fail(
      `Delivery date range cannot exceed ${maximumDays} calendar days.`,
      400,
      'DELIVERY_DATE_RANGE_INVALID',
    );
  return { start, end };
}

function cursorEncode(row, filters) {
  return Buffer.from(
    JSON.stringify({
      deliveryDate: row.deliveryDate,
      slot: row.slot,
      fulfillmentId: row.fulfillmentId,
      filters: digest(filters),
    }),
  ).toString('base64url');
}

function cursorDecode(cursor, filters) {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !value ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(value.deliveryDate) ||
      !ORDER_SLOTS.includes(value.slot) ||
      !UUID.test(value.fulfillmentId) ||
      value.filters !== digest(filters) ||
      Buffer.from(JSON.stringify(value)).toString('base64url') !== cursor
    )
      throw new Error('cursor');
    return value;
  } catch {
    throw fail(
      'Fulfillment cursor is invalid or belongs to different filters.',
      400,
      'INVALID_FULFILLMENT_CURSOR',
    );
  }
}

function compactParentLines(lines = []) {
  return lines.map((line) => ({
    lineId: line.lineId,
    type: line.type,
    quantity: line.quantity,
    ...(line.type === 'weekly'
      ? {
          selections: line.selections.map(({ deliveryDate, unitsPerOffer }) => ({
            deliveryDate,
            unitsPerOffer,
          })),
        }
      : {}),
  }));
}

function summarizeQuantity(fulfillment, parent, cancelledByLine) {
  let originalUnits = 0;
  let remainingUnits = 0;
  for (const item of fulfillment.items) {
    originalUnits = checkedAdd(originalUnits, item.quantity);
    let removed = 0;
    for (const source of item.sources) {
      const line = parent.lines.find((candidate) => candidate.lineId === source.lineId);
      if (!line)
        throw fail(
          'Fulfillment demand does not match its immutable purchase lines.',
          409,
          'FULFILLMENT_SNAPSHOT_INCONSISTENT',
        );
      const weekly = source.offerType === 'weekly';
      const selection = weekly
        ? line.selections.find((row) => row.deliveryDate === fulfillment.deliveryDate)
        : null;
      const cancelled =
        cancelledByLine.get(
          key(parent.orderId, source.lineId, weekly ? fulfillment.deliveryDate : ''),
        ) ?? 0;
      const unitsPerOffer = weekly ? selection?.unitsPerOffer : source.units / line.quantity;
      if (!Number.isSafeInteger(unitsPerOffer) || !Number.isSafeInteger(cancelled))
        throw fail(
          'Fulfillment cancellation attribution is inconsistent.',
          409,
          'FULFILLMENT_SNAPSHOT_INCONSISTENT',
        );
      removed = checkedAdd(removed, checkedMultiply(unitsPerOffer, cancelled));
    }
    if (removed > item.quantity)
      throw fail(
        'Fulfillment remaining demand cannot be reconciled.',
        409,
        'FULFILLMENT_SNAPSHOT_INCONSISTENT',
      );
    remainingUnits = checkedAdd(remainingUnits, checkedSubtract(item.quantity, removed));
  }
  const operational =
    ACCEPTED_PURCHASE_STATUSES.has(parent.status) &&
    parent.paymentState === 'captured' &&
    ACTIVE_STATUSES.has(fulfillment.status);
  return { originalUnits, remainingUnits: operational ? remainingUnits : 0, operational };
}

function fullDeliveryDetails(address, override = {}) {
  const details = resolveEffectiveDeliveryDetails({ address, effectiveDeliveryDetails: override });
  return {
    recipientName: details.recipientName,
    recipientMobile: details.recipientMobile,
    landmark: details.landmark ?? '',
    deliveryInstructions: details.deliveryInstructions ?? '',
  };
}

export function createAdminFulfillmentsService({
  transaction = withCatalogTransaction,
  fulfillmentModel = Fulfillment,
  orderModel = Order,
  eventModel = FulfillmentEvent,
  cancellationModel = Cancellation,
  allocationModel = CapacityAllocation,
  auditModel = AuditLog,
  clock = () => new Date(),
  failureInjector = async () => {},
} = {}) {
  async function list(input) {
    const now = clock();
    const range = rangeFor(input, getBusinessDateTime(now).businessDate);
    const filters = {
      deliveryFrom: range.start,
      deliveryTo: range.end,
      slot: input.slot ?? null,
      status: input.status ?? null,
      orderStatus: input.orderStatus ?? null,
      paymentStatus: input.paymentStatus ?? null,
      orderNumber: input.orderNumber ?? null,
    };
    const cursor = cursorDecode(input.cursor, filters);
    const match = { deliveryDate: { $gte: range.start, $lte: range.end } };
    if (input.slot) match.slot = input.slot;
    if (input.status) match.status = input.status;
    const parentMatch = {};
    if (input.orderStatus) parentMatch.status = input.orderStatus;
    if (input.paymentStatus) parentMatch.paymentState = input.paymentStatus;
    if (input.orderNumber) parentMatch.orderNumber = input.orderNumber;
    const pipeline = [
      { $match: match },
      {
        $lookup: {
          from: 'orders',
          let: { parentId: '$orderId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$orderId', '$$parentId'] }, ...parentMatch } },
            {
              $project: {
                orderId: 1,
                orderNumber: 1,
                status: 1,
                paymentState: 1,
                lines: {
                  $map: {
                    input: { $ifNull: ['$termsSnapshot.lines', []] },
                    as: 'line',
                    in: {
                      lineId: '$$line.lineId',
                      type: '$$line.type',
                      quantity: '$$line.quantity',
                      selections: {
                        $map: {
                          input: { $ifNull: ['$$line.selections', []] },
                          as: 'selection',
                          in: {
                            deliveryDate: '$$selection.deliveryDate',
                            unitsPerOffer: '$$selection.unitsPerOffer',
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'parent',
        },
      },
      { $match: { 'parent.0': { $exists: true } } },
      { $unwind: '$parent' },
      {
        $addFields: {
          slotOrdinal: {
            $switch: {
              branches: ORDER_SLOTS.map((slot, index) => ({
                case: { $eq: ['$slot', slot] },
                then: index,
              })),
              default: 99,
            },
          },
        },
      },
    ];
    if (cursor)
      pipeline.push({
        $match: {
          $or: [
            { deliveryDate: { $gt: cursor.deliveryDate } },
            { deliveryDate: cursor.deliveryDate, slotOrdinal: { $gt: slotOrdinal(cursor.slot) } },
            {
              deliveryDate: cursor.deliveryDate,
              slotOrdinal: slotOrdinal(cursor.slot),
              fulfillmentId: { $gt: cursor.fulfillmentId },
            },
          ],
        },
      });
    pipeline.push(
      { $sort: { deliveryDate: 1, slotOrdinal: 1, fulfillmentId: 1 } },
      { $limit: input.limit + 1 },
      {
        $project: {
          fulfillmentId: 1,
          orderId: 1,
          suffix: 1,
          deliveryDate: 1,
          slot: 1,
          status: 1,
          __v: 1,
          address: 1,
          effectiveDeliveryDetails: 1,
          items: {
            $map: {
              input: '$items',
              as: 'item',
              in: {
                quantity: '$$item.quantity',
                sources: '$$item.sources',
              },
            },
          },
          productionCommittedAt: 1,
          parent: 1,
        },
      },
    );
    const rows = await fulfillmentModel.aggregate(pipeline).option({ maxTimeMS: 10000 });
    const hasMore = rows.length > input.limit;
    const page = rows.slice(0, input.limit);
    const fulfillmentIds = page.map((row) => row.fulfillmentId);
    const orderIds = [...new Set(page.map((row) => row.orderId))];
    const [cancellations, allocations, exceptions] = fulfillmentIds.length
      ? await Promise.all([
          cancellationModel
            .aggregate([
              { $match: { orderId: { $in: orderIds } } },
              { $unwind: '$changes.lineChanges' },
              {
                $project: {
                  orderId: 1,
                  lineId: '$changes.lineChanges.lineId',
                  quantity: '$changes.lineChanges.quantity',
                  weeklyDates: '$changes.lineChanges.weeklyDates',
                },
              },
              { $unwind: { path: '$weeklyDates', preserveNullAndEmptyArrays: true } },
              {
                $group: {
                  _id: {
                    orderId: '$orderId',
                    lineId: '$lineId',
                    deliveryDate: { $ifNull: ['$weeklyDates.deliveryDate', ''] },
                  },
                  quantity: { $sum: { $ifNull: ['$weeklyDates.quantity', '$quantity'] } },
                },
              },
              { $limit: 50_001 },
            ])
            .option({ maxTimeMS: 10000 }),
          allocationModel
            .aggregate([
              { $match: { orderId: { $in: orderIds } } },
              { $unwind: '$fulfillmentSources' },
              { $match: { 'fulfillmentSources.fulfillmentId': { $in: fulfillmentIds } } },
              {
                $group: {
                  _id: '$fulfillmentSources.fulfillmentId',
                  remaining: {
                    $sum: {
                      $subtract: [
                        '$fulfillmentSources.quantity',
                        '$fulfillmentSources.releasedQuantity',
                      ],
                    },
                  },
                },
              },
            ])
            .option({ maxTimeMS: 10000 }),
          eventModel
            .aggregate([
              {
                $match: {
                  fulfillmentId: { $in: fulfillmentIds },
                  eventType: {
                    $in: [
                      'delivery_failure',
                      'delivery_retry',
                      'delivery_closure',
                      'delivery_financial_resolution',
                    ],
                  },
                },
              },
              {
                $group: {
                  _id: '$fulfillmentId',
                  failures: {
                    $sum: { $cond: [{ $eq: ['$eventType', 'delivery_failure'] }, 1, 0] },
                  },
                  retries: { $sum: { $cond: [{ $eq: ['$eventType', 'delivery_retry'] }, 1, 0] } },
                  reviewPending: {
                    $max: {
                      $cond: [{ $eq: ['$financialReconciliation', 'pending_review'] }, 1, 0],
                    },
                  },
                },
              },
            ])
            .option({ maxTimeMS: 10000 }),
        ])
      : [[], [], []];
    if (cancellations.length > 50_000)
      throw fail(
        'Fulfillment cancellation attribution exceeds its supported bound.',
        409,
        'FULFILLMENT_HISTORY_LIMIT_EXCEEDED',
      );
    const canceled = new Map(
      cancellations.map((row) => [
        key(row._id.orderId, row._id.lineId, row._id.deliveryDate),
        row.quantity,
      ]),
    );
    const remainingCapacity = new Map(allocations.map((row) => [row._id, row.remaining]));
    const exceptionByFulfillment = new Map(exceptions.map((row) => [row._id, row]));
    const items = page.map((row) => {
      const parent = row.parent;
      const parentLines = compactParentLines(parent.lines);
      const quantity = summarizeQuantity(row, { ...parent, lines: parentLines }, canceled);
      if (
        quantity.operational &&
        (!remainingCapacity.has(row.fulfillmentId) ||
          remainingCapacity.get(row.fulfillmentId) !== quantity.remainingUnits)
      )
        throw fail(
          'Fulfillment capacity attribution does not reconcile with purchase snapshots.',
          409,
          'FULFILLMENT_CAPACITY_ATTRIBUTION_MISSING',
        );
      const activity = exceptionByFulfillment.get(row.fulfillmentId);
      return {
        fulfillmentId: row.fulfillmentId,
        fulfillmentNumber: `${parent.orderNumber}-${row.suffix}`,
        orderId: parent.orderId,
        orderNumber: parent.orderNumber,
        deliveryDate: row.deliveryDate,
        slot: row.slot,
        status: row.status,
        version: row.__v,
        purchaseStatus: parent.status,
        paymentStatus: parent.paymentState,
        deliveryDetails: fullDeliveryDetails(row.address, row.effectiveDeliveryDetails),
        quantities: {
          originalUnits: quantity.originalUnits,
          remainingUnits: quantity.remainingUnits,
        },
        productionCommitted: Boolean(row.productionCommittedAt),
        deliveryFailures: activity?.failures ?? 0,
        deliveryRetries: activity?.retries ?? 0,
        financialReviewPending: Boolean(activity?.reviewPending),
        acceptedOperationalWork: quantity.operational,
      };
    });
    return {
      items,
      limit: input.limit,
      deliveryFrom: range.start,
      deliveryTo: range.end,
      nextCursor: hasMore ? cursorEncode(page.at(-1), filters) : null,
    };
  }

  async function summary(input) {
    const range = rangeFor(input, getBusinessDateTime(clock()).businessDate);
    const match = { deliveryDate: { $gte: range.start, $lte: range.end } };
    if (input.slot) match.slot = input.slot;
    const rows = await fulfillmentModel
      .aggregate([
        { $match: match },
        {
          $lookup: {
            from: 'orders',
            let: { parentId: '$orderId' },
            pipeline: [
              { $match: { $expr: { $eq: ['$orderId', '$$parentId'] } } },
              { $project: { status: 1, paymentState: 1 } },
              { $limit: 1 },
            ],
            as: 'parent',
          },
        },
        { $unwind: '$parent' },
        {
          $group: {
            _id: {
              status: '$status',
              slot: '$slot',
              parentStatus: '$parent.status',
              paymentState: '$parent.paymentState',
            },
            count: { $sum: 1 },
          },
        },
      ])
      .option({ maxTimeMS: 10000 });
    const statusCounts = Object.fromEntries(FULFILLMENT_STATUSES.map((status) => [status, 0]));
    const slotCounts = Object.fromEntries(ORDER_SLOTS.map((slot) => [slot, 0]));
    let total = 0;
    let acceptedOperationalCount = 0;
    let plannedUnpaidCount = 0;
    let unresolvedDeliveryFailureCount = 0;
    const terminalCounts = { delivered: 0, cancelled: 0, closed_unfulfilled: 0, voided: 0 };
    for (const row of rows) {
      const { status, slot, parentStatus, paymentState } = row._id;
      total += row.count;
      statusCounts[status] += row.count;
      slotCounts[slot] += row.count;
      if (
        ACTIVE_STATUSES.has(status) &&
        ACCEPTED_PURCHASE_STATUSES.has(parentStatus) &&
        paymentState === 'captured'
      )
        acceptedOperationalCount += row.count;
      if (
        status === 'planned' &&
        parentStatus === 'pending_payment' &&
        ['pending', 'reconciliation_required'].includes(paymentState)
      )
        plannedUnpaidCount += row.count;
      if (status === 'delivery_failed') unresolvedDeliveryFailureCount += row.count;
      if (Object.hasOwn(terminalCounts, status)) terminalCounts[status] += row.count;
    }
    return {
      deliveryFrom: range.start,
      deliveryTo: range.end,
      dateBasis: 'scheduled_delivery_date_Asia/Kolkata',
      total,
      statusCounts,
      slotCounts,
      acceptedOperationalCount,
      plannedUnpaidCount,
      unresolvedDeliveryFailureCount,
      terminalCounts,
    };
  }

  async function detailByNumber(number) {
    const match = fulfillmentNumberPattern.exec(number);
    if (!match) throw fail('Fulfillment number is invalid.', 400, 'FULFILLMENT_NUMBER_INVALID');
    const order = await orderModel
      .findOne({ orderNumber: match[1] })
      .select('orderId orderNumber status paymentState')
      .lean();
    if (!order) throw fail('Fulfillment was not found.', 404, 'FULFILLMENT_NOT_FOUND');
    const fulfillment = await fulfillmentModel
      .findOne({ orderId: order.orderId, suffix: match[2] })
      .lean();
    if (!fulfillment) throw fail('Fulfillment was not found.', 404, 'FULFILLMENT_NOT_FOUND');
    const [operational, history, attempts] = await Promise.all([
      fulfillmentOperationView(fulfillment),
      eventModel
        .find({ fulfillmentId: fulfillment.fulfillmentId })
        .sort({ occurredAt: -1, operationId: -1 })
        .limit(101)
        .lean(),
      eventModel.countDocuments({
        fulfillmentId: fulfillment.fulfillmentId,
        eventType: 'delivery_failure',
      }),
    ]);
    return {
      fulfillmentId: fulfillment.fulfillmentId,
      fulfillmentNumber: `${order.orderNumber}-${fulfillment.suffix}`,
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      purchaseStatus: order.status,
      paymentStatus: order.paymentState,
      status: fulfillment.status,
      version: fulfillment.__v,
      deliveryDate: fulfillment.deliveryDate,
      slot: fulfillment.slot,
      originalDeliveryDetails: fulfillment.address,
      effectiveDeliveryDetails: fullDeliveryDetails(
        fulfillment.address,
        fulfillment.effectiveDeliveryDetails,
      ),
      deliveryWindow: fulfillment.deliveryWindow,
      financialAllocation: fulfillment.financialAllocation,
      items: operational.items,
      itemDetails: operational.itemDetails ?? 'complete',
      productionCommittedAt: fulfillment.productionCommittedAt,
      productionCommitment: fulfillment.productionCommitment,
      milestones: fulfillment.timestamps,
      deliveryFailureAttempts: attempts,
      deliveryExceptionPendingReview: history.some(
        (event) => event.financialReconciliation === 'pending_review',
      ),
      auditHistory: history.slice(0, 100).map((event) => ({
        operationId: event.operationId,
        eventType: event.eventType,
        occurredAt: event.occurredAt,
        actorRole: event.actorRole,
        previousStatus: event.previousStatus,
        resultingStatus: event.resultingStatus,
        reasonCode: event.reasonCode,
        ...(event.note ? { note: event.note } : {}),
        ...(event.deliveryDetailsBefore
          ? {
              deliveryDetailsBefore: event.deliveryDetailsBefore,
              deliveryDetailsAfter: event.deliveryDetailsAfter,
            }
          : {}),
        ...(event.customerSafeReason ? { customerSafeReason: event.customerSafeReason } : {}),
        ...(event.attemptNumber ? { attemptNumber: event.attemptNumber } : {}),
      })),
      auditHistoryTruncated: history.length > 100,
    };
  }

  async function correctDeliveryDetails(input, actorId) {
    if (!UUID.test(input.fulfillmentId) || !UUID.test(input.operationId))
      throw fail('Fulfillment operation identity is invalid.', 400, 'FULFILLMENT_IDENTITY_INVALID');
    if (!mongoose.isValidObjectId(actorId))
      throw fail('Administrator identity is invalid.', 401, 'ADMIN_AUTH_REQUIRED');
    const actor = new mongoose.Types.ObjectId(actorId);
    const changes = Object.fromEntries(
      ['recipientName', 'recipientMobile', 'landmark', 'deliveryInstructions']
        .filter((field) => input[field] !== undefined)
        .map((field) => [field, input[field]]),
    );
    const operationDigest = digest({
      fulfillmentId: input.fulfillmentId,
      operationId: input.operationId,
      expectedVersion: input.expectedVersion,
      actorId: String(actor),
      reasonCode: input.reasonCode,
      note: input.note,
      changes,
    });
    async function execute(session) {
      const prior = await eventModel
        .findOne({ operationId: input.operationId })
        .session(session)
        .lean();
      if (prior) {
        if (prior.operationDigest !== operationDigest)
          throw fail(
            'Operation identity was reused with different content.',
            409,
            'FULFILLMENT_OPERATION_CONFLICT',
          );
        return {
          fulfillmentId: prior.fulfillmentId,
          expectedVersion: prior.expectedVersion,
          resultingVersion: prior.resultingVersion,
          status: prior.resultingStatus,
          effectiveDeliveryDetails: prior.deliveryDetailsAfter,
          event: prior,
          idempotent: true,
        };
      }
      const fulfillment = await fulfillmentModel
        .findOne({ fulfillmentId: input.fulfillmentId })
        .session(session);
      if (!fulfillment) throw fail('Fulfillment was not found.', 404, 'FULFILLMENT_NOT_FOUND');
      if (fulfillment.__v !== input.expectedVersion)
        throw fail('Fulfillment version is stale.', 409, 'FULFILLMENT_VERSION_CONFLICT');
      if (!ACTIVE_STATUSES.has(fulfillment.status))
        throw fail(
          'Delivery details can no longer be corrected in this fulfillment state.',
          409,
          'FULFILLMENT_STATE_CONFLICT',
        );
      const order = await orderModel.findOne({ orderId: fulfillment.orderId }).session(session);
      if (!order) throw fail('Parent purchase was not found.', 404, 'ORDER_NOT_FOUND');
      if (
        order.paymentMethod !== 'online' ||
        order.paymentState !== 'captured' ||
        !ACCEPTED_PURCHASE_STATUSES.has(order.status)
      )
        throw fail(
          'An accepted paid purchase is required for delivery correction.',
          409,
          'ORDER_STATE_CONFLICT',
        );
      const before = fullDeliveryDetails(fulfillment.address, fulfillment.effectiveDeliveryDetails);
      const after = { ...before, ...changes };
      if (Object.keys(changes).every((field) => changes[field] === before[field]))
        throw fail(
          'Delivery details are already set to those values.',
          409,
          'DELIVERY_DETAILS_NO_CHANGE',
        );
      const now = clock();
      const expectedVersion = fulfillment.__v;
      const update = fulfillmentModel.updateOne(
        {
          _id: fulfillment._id,
          fulfillmentId: fulfillment.fulfillmentId,
          status: fulfillment.status,
          __v: expectedVersion,
        },
        { $set: { effectiveDeliveryDetails: after, updatedAt: now }, $inc: { __v: 1 } },
        { session, runValidators: true, timestamps: false },
      );
      authorizeLifecycleWrite(update, {
        model: 'Fulfillment',
        operation: 'delivery_details_correction',
        session,
      });
      if ((await update).modifiedCount !== 1)
        throw fail('Fulfillment changed concurrently.', 409, 'FULFILLMENT_VERSION_CONFLICT');
      await failureInjector('after_delivery_details_fulfillment');
      const event = new eventModel({
        operationId: input.operationId,
        operationDigest,
        fulfillmentId: fulfillment.fulfillmentId,
        orderId: order.orderId,
        actorId: actor,
        actorRole: 'admin',
        eventType: 'delivery_details_corrected',
        previousStatus: fulfillment.status,
        resultingStatus: fulfillment.status,
        expectedVersion,
        resultingVersion: expectedVersion + 1,
        reasonCode: input.reasonCode,
        note: input.note,
        deliveryDetailsBefore: before,
        deliveryDetailsAfter: after,
        occurredAt: now,
      });
      authorizeLifecycleWrite(event, {
        model: 'FulfillmentEvent',
        operation: 'delivery_details_correction',
        session,
      });
      await event.save({ session });
      await failureInjector('after_delivery_details_event');
      await auditModel.create(
        [
          {
            actorId: actor,
            eventName: 'order.fulfillment.delivery_details_corrected',
            targetType: 'fulfillment',
            targetId: fulfillment.fulfillmentId,
            result: 'success',
            reasonCode: input.reasonCode.toUpperCase(),
            occurredAt: now,
            purgeAt: new Date(now.getTime() + 365 * DAY),
            metadata: {
              reasonCode: input.reasonCode.toUpperCase(),
              administrativeNote: input.note,
              affectedScope: 'effective_delivery_details',
              operationId: input.operationId,
            },
          },
        ],
        { session },
      );
      await failureInjector('after_delivery_details_audit');
      return {
        fulfillmentId: fulfillment.fulfillmentId,
        expectedVersion,
        resultingVersion: expectedVersion + 1,
        status: fulfillment.status,
        effectiveDeliveryDetails: after,
        event: event.toObject(),
        idempotent: false,
      };
    }
    try {
      return await transaction(execute);
    } catch (error) {
      if (!error?.hasErrorLabel?.('UnknownTransactionCommitResult') && error?.code !== 11000)
        throw error;
      const committed = await eventModel.findOne({ operationId: input.operationId }).lean();
      if (!committed) throw error;
      if (committed.operationDigest !== operationDigest)
        throw fail(
          'Operation identity was reused with different content.',
          409,
          'FULFILLMENT_OPERATION_CONFLICT',
        );
      return {
        fulfillmentId: committed.fulfillmentId,
        expectedVersion: committed.expectedVersion,
        resultingVersion: committed.resultingVersion,
        status: committed.resultingStatus,
        effectiveDeliveryDetails: committed.deliveryDetailsAfter,
        event: committed,
        idempotent: true,
      };
    }
  }

  return { list, summary, detailByNumber, correctDeliveryDetails };
}
