import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Fulfillment from '../../models/Fulfillment.js';
import FulfillmentEvent from '../../models/FulfillmentEvent.js';
import { FinancialAdjustment, RefundObligation } from '../../models/Cancellation.js';
import Order from '../../models/Order.js';
import Payment from '../../models/Payment.js';
import { AppError } from '../../utils/AppError.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import { checkedAdd, checkedSubtract } from './orderCalculations.js';
import { deriveParentOrderStatus } from './orderPersistence.service.js';
import { authorizeLifecycleWrite } from './lifecyclePersistence.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const FAILURES = new Set([
  'customer_unavailable',
  'address_inaccessible',
  'business_unable_to_deliver',
  'other',
]);
const fail = (message, status, code) => new AppError(message, status, code);
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function publicDeliveryEvent(event) {
  return Object.fromEntries(
    [
      'operationId',
      'fulfillmentId',
      'orderId',
      'eventType',
      'previousStatus',
      'resultingStatus',
      'expectedVersion',
      'resultingVersion',
      'reasonCode',
      'customerSafeReason',
      'attemptNumber',
      'safeToRetry',
      'financialReconciliation',
      'responsibility',
      'financialTreatment',
      'adjustmentPaise',
      'occurredAt',
    ]
      .filter((key) => event[key] !== undefined)
      .map((key) => [key, event[key]]),
  );
}

function validateIdentity(input, actorId) {
  if (!UUID.test(input?.fulfillmentId ?? '') || !UUID.test(input?.operationId ?? ''))
    throw fail('Fulfillment operation identity is invalid.', 400, 'FULFILLMENT_IDENTITY_INVALID');
  if (!mongoose.isValidObjectId(actorId))
    throw fail('Administrator identity is invalid.', 401, 'ADMIN_AUTH_REQUIRED');
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)
    throw fail('Expected fulfillment version is invalid.', 400, 'FULFILLMENT_VERSION_INVALID');
}

export function createFulfillmentOperationsService({
  transaction = withCatalogTransaction,
  fulfillmentModel = Fulfillment,
  orderModel = Order,
  paymentModel = Payment,
  eventModel = FulfillmentEvent,
  adjustmentModel = FinancialAdjustment,
  refundModel = RefundObligation,
  clock = () => new Date(),
  failureInjector = async () => {},
} = {}) {
  async function remainingFinancialAllocation(session, order, fulfillment) {
    const payment = await paymentModel.findOne({ orderId: order.orderId }).session(session).lean();
    if (
      order.paymentMethod !== 'online' ||
      payment?.status !== 'captured' ||
      payment.verifiedCurrency !== 'INR' ||
      payment.verifiedAmountPaise !== payment.amountPaise
    )
      throw fail(
        'Verified online payment is required for delivery adjustment.',
        409,
        'DELIVERY_FINANCIAL_UNAVAILABLE',
      );
    const original = order.termsSnapshot.financial.fulfillmentAllocations.find(
      (row) => row.fulfillmentId === fulfillment.fulfillmentId,
    );
    if (
      !original ||
      !Number.isSafeInteger(original.merchandisePaise) ||
      !Number.isSafeInteger(original.deliveryFeePaise)
    )
      throw fail(
        'Original fulfillment allocation is unavailable.',
        409,
        'DELIVERY_FINANCIAL_UNAVAILABLE',
      );
    const adjustments = await adjustmentModel
      .find({ orderId: order.orderId })
      .session(session)
      .lean();
    const prior = adjustments
      .flatMap((row) => row.allocations ?? [])
      .filter((row) => row.fulfillmentId === fulfillment.fulfillmentId);
    const merchandise = checkedSubtract(
      original.merchandisePaise,
      prior.reduce((sum, row) => checkedAdd(sum, row.merchandiseReductionPaise ?? 0), 0),
    );
    const deliveryFee = checkedSubtract(
      original.deliveryFeePaise,
      prior.reduce((sum, row) => checkedAdd(sum, row.deliveryFeeReductionPaise ?? 0), 0),
    );
    const payableReductionPaise = checkedAdd(merchandise, deliveryFee);
    const previousPayable = adjustments.reduce(
      (sum, row) => checkedAdd(sum, row.payableReductionPaise),
      0,
    );
    if (
      payableReductionPaise <= 0 ||
      checkedAdd(previousPayable, payableReductionPaise) > order.termsSnapshot.financial.totalPaise
    )
      throw fail(
        'No consistent eligible remaining fulfillment value is available.',
        409,
        'DELIVERY_FINANCIAL_UNAVAILABLE',
      );
    const refunds = await refundModel.find({ orderId: order.orderId }).session(session).lean();
    const obligated = refunds.reduce((sum, row) => checkedAdd(sum, row.amountPaise), 0);
    if (checkedAdd(obligated, payableReductionPaise) > payment.verifiedAmountPaise)
      throw fail(
        'Delivery refund obligation exceeds verified captured funds.',
        409,
        'REFUND_CEILING_EXCEEDED',
      );
    return {
      paymentId: payment.paymentId,
      merchandise,
      deliveryFee,
      payableReductionPaise,
      remainingPayablePaise: checkedSubtract(
        order.termsSnapshot.financial.totalPaise,
        checkedAdd(previousPayable, payableReductionPaise),
      ),
    };
  }

  async function persistDeliveryAdjustment(session, order, fulfillment, operationId, now, data) {
    const adjustment = new adjustmentModel({
      operationId: randomUUID(),
      deliveryEventId: operationId,
      orderId: order.orderId,
      paymentId: data.paymentId,
      currency: 'INR',
      merchandiseReductionPaise: data.merchandise,
      deliveryFeeReductionPaise: data.deliveryFee,
      taxAdjustmentPaise: 0,
      payableReductionPaise: data.payableReductionPaise,
      codObligationReductionPaise: 0,
      refundObligationPaise: data.payableReductionPaise,
      remainingPayablePaise: data.remainingPayablePaise,
      allocations: [
        {
          fulfillmentId: fulfillment.fulfillmentId,
          merchandiseReductionPaise: data.merchandise,
          deliveryFeeReductionPaise: data.deliveryFee,
          codObligationReductionPaise: 0,
        },
      ],
      occurredAt: now,
    });
    authorizeLifecycleWrite(adjustment, {
      model: 'FinancialAdjustment',
      operation: 'financial_adjustment',
      session,
    });
    await adjustment.save({ session });
    await failureInjector('after_delivery_financial_adjustment');
    const refund = new refundModel({
      operationId: randomUUID(),
      deliveryEventId: operationId,
      fulfillmentId: fulfillment.fulfillmentId,
      orderId: order.orderId,
      paymentId: data.paymentId,
      source: 'delivery_closure',
      amountPaise: data.payableReductionPaise,
      allocations: [
        { fulfillmentId: fulfillment.fulfillmentId, amountPaise: data.payableReductionPaise },
      ],
      currency: 'INR',
      status: 'pending_execution',
      createdAt: now,
    });
    authorizeLifecycleWrite(refund, {
      model: 'RefundObligation',
      operation: 'refund_obligation',
      session,
    });
    await refund.save({ session });
    await failureInjector('after_delivery_refund_obligation');
    return refund;
  }

  async function existingOperation(session, operationId, operationDigest) {
    const event = await eventModel.findOne({ operationId }).session(session).lean();
    if (event) {
      if (event.operationDigest !== operationDigest)
        throw fail(
          'Operation identity was reused with different content.',
          409,
          'OPERATION_CONFLICT',
        );
      return { event: publicDeliveryEvent(event), idempotent: true };
    }
    return null;
  }

  async function recoverCommitted(operationId, operationDigest, originalError) {
    if (
      !originalError?.hasErrorLabel?.('UnknownTransactionCommitResult') &&
      originalError?.code !== 11000
    )
      throw originalError;
    const committed = await eventModel.findOne({ operationId }).lean();
    if (!committed) throw originalError;
    if (committed.operationDigest !== operationDigest)
      throw fail(
        'Operation identity was reused with different content.',
        409,
        'OPERATION_CONFLICT',
      );
    return {
      event: publicDeliveryEvent(committed),
      idempotent: true,
      recoveredCommit: true,
    };
  }

  async function load(session, fulfillmentId, allowFinancialCorrection = false) {
    const fulfillment = await fulfillmentModel.findOne({ fulfillmentId }).session(session);
    if (!fulfillment) throw fail('Fulfillment was not found.', 404, 'FULFILLMENT_NOT_FOUND');
    const order = await orderModel.findOne({ orderId: fulfillment.orderId }).session(session);
    if (!order) throw fail('Purchase was not found.', 404, 'ORDER_NOT_FOUND');
    if (order.paymentMethod !== 'online')
      throw fail(
        'Historical COD fulfillment operations are read-only.',
        409,
        'LEGACY_PAYMENT_MODE_READ_ONLY',
      );
    if (
      !['confirmed', 'in_progress', 'partially_completed'].includes(order.status) &&
      !(allowFinancialCorrection && ['completed', 'closed_unfulfilled'].includes(order.status))
    )
      throw fail('Purchase is not accepted.', 409, 'ORDER_STATE_CONFLICT');
    return { fulfillment, order };
  }

  async function mutateDelivery(input, actorId, kind) {
    validateIdentity(input, actorId);
    const allowed =
      kind === 'delivery_failure'
        ? FAILURES
        : new Set([
            'other',
            'food_safe_same_fulfillment',
            'business_unable_to_deliver',
            'customer_unavailable',
            'customer_related',
            'uncertain_review',
          ]);
    if (
      !allowed.has(input.reasonCode) ||
      typeof input.note !== 'string' ||
      input.note.trim().length < 5
    )
      throw fail(
        'A structured reason and explanatory note are required.',
        400,
        'DELIVERY_EXCEPTION_REASON_REQUIRED',
      );
    if (kind === 'delivery_failure' && typeof input.customerSafeReason !== 'string')
      throw fail(
        'A customer-safe delivery reason is required.',
        400,
        'DELIVERY_FAILURE_REASON_REQUIRED',
      );
    if (kind === 'delivery_retry' && input.safeToRetry !== true)
      throw fail(
        'Retry requires an explicit same-food safety assessment.',
        409,
        'DELIVERY_RETRY_NOT_SAFE',
      );
    if (
      kind === 'delivery_closure' &&
      !['greenmince', 'customer_related', 'uncertain'].includes(input.responsibility)
    )
      throw fail(
        'A responsibility classification is required.',
        400,
        'DELIVERY_RESPONSIBILITY_REQUIRED',
      );
    if (kind === 'delivery_financial_resolution' && input.treatment === 'partial')
      throw fail(
        'Partial resolution is unavailable because accepted source allocations do not support a deterministic split.',
        409,
        'DELIVERY_PARTIAL_ADJUSTMENT_UNSUPPORTED',
      );
    const actor = new mongoose.Types.ObjectId(actorId);
    const { fulfillmentId, operationId, expectedVersion } = input;
    const body = { ...input, note: input.note.trim(), actorId: String(actor), kind };
    const operationDigest = digest(body);
    try {
      return await transaction(async (session) => {
        const prior = await existingOperation(session, operationId, operationDigest);
        if (prior) return prior;
        const { fulfillment, order } = await load(
          session,
          fulfillmentId,
          kind === 'delivery_financial_resolution',
        );
        if (kind === 'delivery_financial_resolution') {
          const closure = await eventModel
            .findOne({ fulfillmentId, eventType: 'delivery_closure' })
            .session(session)
            .sort({ occurredAt: -1 })
            .lean();
          if (!closure || !['customer_related', 'uncertain'].includes(closure.responsibility))
            throw fail(
              'Only a customer-related or uncertain closure requires financial resolution.',
              409,
              'DELIVERY_RESOLUTION_NOT_ELIGIBLE',
            );
          const priorResolution = await eventModel
            .findOne({ fulfillmentId, eventType: 'delivery_financial_resolution' })
            .session(session)
            .lean();
          if (priorResolution)
            throw fail(
              'Delivery financial resolution is already final.',
              409,
              'DELIVERY_RESOLUTION_ALREADY_FINAL',
            );
        }
        if (fulfillment.__v !== expectedVersion)
          throw fail('Fulfillment version is stale.', 409, 'FULFILLMENT_VERSION_CONFLICT');
        const allowedTransition = {
          delivery_failure: ['out_for_delivery', 'delivery_failed'],
          delivery_retry: ['delivery_failed', 'out_for_delivery'],
          delivery_closure: ['delivery_failed', 'closed_unfulfilled'],
          delivery_financial_resolution: ['closed_unfulfilled', 'closed_unfulfilled'],
        }[kind];
        if (fulfillment.status !== allowedTransition[0])
          throw fail(
            'Delivery exception is not allowed from this state.',
            409,
            'DELIVERY_EXCEPTION_STATE_CONFLICT',
          );
        const now = clock();
        const children = await fulfillmentModel
          .find({ orderId: order.orderId })
          .session(session)
          .lean();
        const previousStatus = fulfillment.status;
        const resultingStatus = allowedTransition[1];
        const failedAttempts = await eventModel
          .countDocuments({ fulfillmentId, eventType: 'delivery_failure' })
          .session(session);
        let adjustment = null;
        let financialTreatment = 'pending_review';
        if (kind === 'delivery_closure' && input.responsibility === 'greenmince') {
          adjustment = await remainingFinancialAllocation(session, order, fulfillment);
          financialTreatment = 'full_refund';
        } else if (kind === 'delivery_financial_resolution' && input.treatment === 'full') {
          adjustment = await remainingFinancialAllocation(session, order, fulfillment);
          financialTreatment = 'full_refund';
        } else if (kind === 'delivery_financial_resolution' && input.treatment === 'none') {
          financialTreatment = 'no_adjustment';
        }
        const event = new eventModel({
          operationId,
          operationDigest,
          fulfillmentId,
          orderId: order.orderId,
          actorId: actor,
          actorRole: 'admin',
          eventType: kind,
          previousStatus,
          resultingStatus,
          expectedVersion,
          resultingVersion: expectedVersion + 1,
          reasonCode: input.reasonCode,
          note: input.note.trim(),
          occurredAt: now,
          ...(kind === 'delivery_failure'
            ? {
                customerSafeReason: input.customerSafeReason.trim(),
                attemptNumber: failedAttempts + 1,
              }
            : {}),
          ...(kind === 'delivery_retry' ? { safeToRetry: true } : {}),
          ...(kind === 'delivery_closure'
            ? {
                financialReconciliation: adjustment ? 'not_required' : 'pending_review',
                responsibility: input.responsibility,
                financialTreatment,
                adjustmentPaise: adjustment?.payableReductionPaise ?? 0,
              }
            : {}),
          ...(kind === 'delivery_financial_resolution'
            ? {
                financialReconciliation: 'not_required',
                financialTreatment,
                adjustmentPaise: adjustment?.payableReductionPaise ?? 0,
                reasonCode: input.reasonCode,
                note: input.note.trim(),
              }
            : {}),
        });
        const update = fulfillmentModel.updateOne(
          { _id: fulfillment._id, status: previousStatus, __v: expectedVersion },
          {
            $set: { status: resultingStatus, updatedAt: now },
            ...(previousStatus !== resultingStatus
              ? { $push: { timestamps: { status: resultingStatus, at: now } } }
              : {}),
            $inc: { __v: 1 },
          },
          { session, runValidators: true, timestamps: false },
        );
        authorizeLifecycleWrite(update, {
          model: 'Fulfillment',
          operation: 'delivery_exception',
          session,
        });
        if ((await update).modifiedCount !== 1)
          throw fail('Fulfillment changed concurrently.', 409, 'FULFILLMENT_VERSION_CONFLICT');
        await failureInjector('after_delivery_fulfillment');
        authorizeLifecycleWrite(event, {
          model: 'FulfillmentEvent',
          operation: 'delivery_exception',
          session,
        });
        await event.save({ session });
        await failureInjector('after_delivery_event');
        let refundObligation = null;
        if (adjustment) {
          refundObligation = await persistDeliveryAdjustment(
            session,
            order,
            fulfillment,
            operationId,
            now,
            adjustment,
          );
        }
        const nextChildren = children.map((item) =>
          item.fulfillmentId === fulfillmentId ? { ...item, status: resultingStatus } : item,
        );
        const nextParent = deriveParentOrderStatus({ fulfillments: nextChildren });
        if (nextParent !== order.status) {
          order.status = nextParent;
          order.timestamps.push({ name: nextParent, at: now });
        }
        if (adjustment) order.financialRevision += 1;
        order.updatedAt = now;
        authorizeLifecycleWrite(order, {
          model: 'Order',
          operation: 'delivery_exception',
          session,
        });
        await order.save({ session });
        await failureInjector('after_delivery_parent');
        return {
          fulfillmentId,
          previousStatus,
          resultingStatus,
          parentOrderStatus: nextParent,
          event: publicDeliveryEvent(event.toObject()),
          financialReconciliation: event.financialReconciliation ?? 'not_required',
          financialTreatment,
          adjustmentPaise: adjustment?.payableReductionPaise ?? 0,
          ...(refundObligation
            ? {
                refundObligation: {
                  status: refundObligation.status,
                  amountPaise: refundObligation.amountPaise,
                },
              }
            : {}),
          idempotent: false,
        };
      });
    } catch (error) {
      return recoverCommitted(operationId, operationDigest, error);
    }
  }

  return {
    recordDeliveryFailure: (input, actorId) => mutateDelivery(input, actorId, 'delivery_failure'),
    retryDelivery: (input, actorId) => mutateDelivery(input, actorId, 'delivery_retry'),
    closeDelivery: (input, actorId) => mutateDelivery(input, actorId, 'delivery_closure'),
    resolveDeliveryFinancials: (input, actorId) =>
      mutateDelivery(input, actorId, 'delivery_financial_resolution'),
  };
}
