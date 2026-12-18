import { MAX_ORDER_FULFILLMENTS } from '../../constants/order.constants.js';
import { persistPurchaseDocuments, expandPurchaseSnapshots } from './purchaseSnapshots.js';
import mongoose from 'mongoose';
import { getBusinessDateTime } from '../../utils/scheduling/businessTime.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import Order, { OrderSequence } from '../../models/Order.js';
import Fulfillment from '../../models/Fulfillment.js';
import { FULFILLMENT_STATUSES } from '../../constants/order.constants.js';

const labels = Object.freeze({
  pending_payment: 'Pending Payment',
  confirmed: 'Confirmed',
  in_progress: 'In Progress',
  completed: 'Completed',
  partially_completed: 'Partially Completed',
  cancelled: 'Cancelled',
  failed: 'Failed',
  expired: 'Expired',
  closed_unfulfilled: 'Closed Unfulfilled',
});
const acceptedTerminal = new Set(['delivered', 'cancelled', 'closed_unfulfilled']);

function requireSession(session) {
  if (!session?.inTransaction())
    throw new TypeError('Order persistence requires an active MongoDB transaction.');
}

export async function ensureOrderCounter(businessDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(businessDate))
    throw new TypeError('Order business date is invalid.');
  if (await OrderSequence.exists({ _id: businessDate })) return;
  try {
    await new OrderSequence({ _id: businessDate, nextSequence: 0 }).save();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    if (!(await OrderSequence.exists({ _id: businessDate }))) throw error;
  }
}

function offsetBusinessDate(businessDate, offsetDays) {
  const date = new Date(`${businessDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

export async function allocateOrderNumberInTransaction(session, instant) {
  requireSession(session);
  const businessDate = getBusinessDateTime(instant).businessDate;
  const counter = await OrderSequence.findOneAndUpdate(
    { _id: businessDate, nextSequence: { $lt: 999_999 } },
    { $inc: { nextSequence: 1 } },
    { returnDocument: 'after', session, runValidators: true },
  );
  if (!counter) {
    const exists = await OrderSequence.exists({ _id: businessDate }).session(session);
    throw Object.assign(
      new Error(
        exists
          ? 'Daily order number sequence is exhausted.'
          : 'Daily order sequence requires initialization.',
      ),
      {
        code: exists ? 'ORDER_SEQUENCE_EXHAUSTED' : 'ORDER_SEQUENCE_UNINITIALIZED',
      },
    );
  }
  return {
    businessDate,
    sequence: counter.nextSequence,
    orderNumber: `GM-${businessDate.replaceAll('-', '')}-${String(counter.nextSequence).padStart(6, '0')}`,
  };
}

export function deriveParentOrderStatus({ purchaseOutcome = 'accepted', fulfillments = [] }) {
  if (purchaseOutcome === 'pending_payment') return 'pending_payment';
  if (purchaseOutcome === 'failed') return 'failed';
  if (purchaseOutcome === 'expired') return 'expired';
  if (purchaseOutcome !== 'accepted') throw new TypeError('Purchase outcome is not supported.');
  if (
    !Array.isArray(fulfillments) ||
    fulfillments.some(
      (item) => !FULFILLMENT_STATUSES.includes(item.status) || item.status === 'voided',
    )
  )
    throw new TypeError('Accepted order contains an invalid fulfillment status.');
  if (fulfillments.length === 0) return 'closed_unfulfilled';
  if (fulfillments.every((item) => item.status === 'delivered')) return 'completed';
  if (fulfillments.every((item) => item.status === 'cancelled')) return 'cancelled';
  if (fulfillments.every((item) => acceptedTerminal.has(item.status)))
    return fulfillments.some((item) => item.status === 'delivered')
      ? 'partially_completed'
      : 'closed_unfulfilled';
  if (fulfillments.every((item) => item.status === 'scheduled')) return 'confirmed';
  return 'in_progress';
}

export function parentOrderStatusLabel(status) {
  const label = labels[status];
  if (!label) throw new TypeError('Parent order status is invalid.');
  return label;
}

export function createOrderPersistenceService({
  transaction = withCatalogTransaction,
  orderModel = Order,
  fulfillmentModel = Fulfillment,
  clock = () => new Date(),
} = {}) {
  return {
    async persistPreparedOrder(prepared, { afterPersist } = {}) {
      if (!prepared?.order?.orderId || !Array.isArray(prepared.fulfillments))
        throw new TypeError('Prepared order snapshot is invalid.');
      const initialBusinessDate = getBusinessDateTime(clock()).businessDate;
      for (const offset of [-1, 0, 1])
        await ensureOrderCounter(offsetBusinessDate(initialBusinessDate, offset));
      try {
        return await transaction(async (session) => {
          const createdAt = clock();
          const numbering = await allocateOrderNumberInTransaction(session, createdAt);
          const orderData = {
            ...prepared.order,
            orderNumber: numbering.orderNumber,
            createdBusinessDate: numbering.businessDate,
            timestamps: [{ name: 'created', at: createdAt }],
            createdAt,
            updatedAt: createdAt,
          };
          const groups = prepared.fulfillments.map((row) => ({
            ...row,
            createdAt,
            updatedAt: createdAt,
          }));
          const { order, fulfillments } = await persistPurchaseDocuments(
            session,
            orderData,
            groups,
            {
              OrderModel: orderModel,
              FulfillmentModel: fulfillmentModel,
            },
          );
          const result = { order, fulfillments, session };
          if (afterPersist) await afterPersist(result);
          return { order, fulfillments };
        });
      } catch (error) {
        if (!error?.hasErrorLabel?.('UnknownTransactionCommitResult')) throw error;
        const order = await orderModel.findOne({
          operationId: prepared.order.operationId,
          customerId: prepared.order.customerId,
        });
        if (!order) throw error;
        const fulfillments = await fulfillmentModel
          .find({ orderId: order.orderId })
          .sort({ deliveryDate: 1, slot: 1, suffix: 1 });
        return { order, fulfillments, recoveredUnknownCommit: true };
      }
    },
    async readPurchaseComposition(customerId, orderId) {
      const order = await orderModel.findOne({ customerId, orderId }).lean();
      if (!order) return null;
      const groups = await fulfillmentModel
        .find({ customerId, orderId })
        .sort({ suffix: 1 })
        .limit(MAX_ORDER_FULFILLMENTS + 1)
        .lean();
      if (groups.length > MAX_ORDER_FULFILLMENTS)
        throw new Error('Purchase fulfillment count exceeds its bound.');
      return expandPurchaseSnapshots(order, groups);
    },
    async withTransaction(work) {
      return transaction(work);
    },
    models: { order: orderModel, fulfillment: fulfillmentModel, sequence: OrderSequence },
  };
}

export function calculateBsonSize(document) {
  return mongoose.mongo.BSON.calculateObjectSize(document);
}
