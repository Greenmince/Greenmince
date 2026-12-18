import { fulfillmentOperationView } from './purchaseSnapshots.js';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import CapacityAllocation from '../../models/CapacityAllocation.js';
import Fulfillment from '../../models/Fulfillment.js';
import FulfillmentEvent from '../../models/FulfillmentEvent.js';
import Order from '../../models/Order.js';
import { AppError } from '../../utils/AppError.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import { createCapacityAllocationService } from './capacityAllocation.service.js';
import { deriveParentOrderStatus } from './orderPersistence.service.js';
import { authorizeLifecycleWrite } from './lifecyclePersistence.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const TRANSITIONS = Object.freeze({
  scheduled: 'preparing',
  preparing: 'prepared',
  prepared: 'packed',
  packed: 'out_for_delivery',
  out_for_delivery: 'delivered',
});
const CORRECTIONS = Object.freeze({ packed: 'prepared', prepared: 'preparing' });
const CORRECTION_REASONS = new Set([
  'operator_entry_error',
  'quality_rework',
  'packing_rework',
  'other',
]);
const COMMITMENT_REASONS = new Set(['procurement_committed', 'batch_preparation_started']);
const fail = (message, status, code) => new AppError(message, status, code);
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function requireInput(input, actorId) {
  if (!UUID.test(input?.fulfillmentId ?? '') || !UUID.test(input?.operationId ?? ''))
    throw fail(
      'Fulfillment or operation identity is invalid.',
      400,
      'FULFILLMENT_IDENTITY_INVALID',
    );
  if (!mongoose.isValidObjectId(actorId))
    throw fail('Administrator identity is invalid.', 401, 'ADMIN_AUTH_REQUIRED');
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)
    throw fail('Expected fulfillment version is invalid.', 400, 'FULFILLMENT_VERSION_INVALID');
}

function validateReason(reasonCode, note, allowed) {
  if (!allowed.has(reasonCode) || typeof note !== 'string' || note.trim().length < 3)
    throw fail(
      'A valid reason and explanatory note are required.',
      400,
      'FULFILLMENT_REASON_REQUIRED',
    );
  return note.trim();
}

export function createFulfillmentLifecycleService({
  transaction = withCatalogTransaction,
  fulfillmentModel = Fulfillment,
  orderModel = Order,
  eventModel = FulfillmentEvent,
  allocationModel = CapacityAllocation,
  capacityService = createCapacityAllocationService(),
  clock = () => new Date(),
  failureInjector = async () => {},
  afterFulfillmentRead = async () => {},
} = {}) {
  async function resultForEvent(event, session) {
    const [fulfillment, order] = await Promise.all([
      fulfillmentModel
        .findOne({ fulfillmentId: event.fulfillmentId })
        .session(session ?? null)
        .lean(),
      orderModel
        .findOne({ orderId: event.orderId })
        .session(session ?? null)
        .lean(),
    ]);
    return {
      fulfillment: await fulfillmentOperationView(fulfillment, session),
      parentOrderStatus: order?.status,
      event,
      idempotent: true,
    };
  }

  async function execute(input, actorId, eventType, details) {
    requireInput(input, actorId);
    const actor = new mongoose.Types.ObjectId(actorId);
    const requestDigest = digest({
      fulfillmentId: input.fulfillmentId,
      operationId: input.operationId,
      expectedVersion: input.expectedVersion,
      eventType,
      details,
      actorId: String(actor),
    });
    try {
      return await transaction(async (session) => {
        const prior = await eventModel.findOne({ operationId: input.operationId }).session(session);
        if (prior) {
          if (prior.operationDigest !== requestDigest)
            throw fail(
              'Operation identity was reused with different content.',
              409,
              'FULFILLMENT_OPERATION_CONFLICT',
            );
          return resultForEvent(prior, session);
        }
        const fulfillment = await fulfillmentModel
          .findOne({ fulfillmentId: input.fulfillmentId })
          .session(session);
        if (!fulfillment) throw fail('Fulfillment was not found.', 404, 'FULFILLMENT_NOT_FOUND');
        await afterFulfillmentRead({
          fulfillmentId: fulfillment.fulfillmentId,
          version: fulfillment.__v,
        });
        if (fulfillment.__v !== input.expectedVersion)
          throw fail('Fulfillment version is stale.', 409, 'FULFILLMENT_VERSION_CONFLICT');
        const order = await orderModel.findOne({ orderId: fulfillment.orderId }).session(session);
        if (!order) throw fail('Parent order was not found.', 404, 'ORDER_NOT_FOUND');
        if (order.paymentMethod !== 'online')
          throw fail(
            'Historical COD fulfillment operations are read-only.',
            409,
            'LEGACY_PAYMENT_MODE_READ_ONLY',
          );
        if (!['confirmed', 'in_progress'].includes(order.status))
          throw fail(
            'Purchase is not in an accepted operational state.',
            409,
            'ORDER_STATE_CONFLICT',
          );
        const now = clock();
        if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
          throw new TypeError('Authoritative lifecycle clock must return a valid date.');
        const previousStatus = fulfillment.status;
        const previousVersion = fulfillment.__v;
        let resultingStatus = previousStatus;
        let reasonCode;
        let note;
        let productionCommitment;

        if (eventType === 'production_commitment') {
          if (previousStatus !== 'scheduled')
            throw fail(
              'Earlier commitment is available only before preparation starts.',
              409,
              'FULFILLMENT_COMMITMENT_STATE_CONFLICT',
            );
          reasonCode = details.reasonCode;
          note = validateReason(reasonCode, details.note, COMMITMENT_REASONS);
          if (fulfillment.productionCommittedAt)
            throw fail(
              'Production demand is already committed.',
              409,
              'FULFILLMENT_ALREADY_COMMITTED',
            );
          await commitFulfillmentDemand({
            session,
            orderId: order.orderId,
            fulfillmentId: fulfillment.fulfillmentId,
            operationId: input.operationId,
          });
          await failureInjector('after_capacity_commit');
          productionCommitment = {
            operationId: input.operationId,
            actorId: actor,
            reasonCode,
            note,
          };
        } else {
          resultingStatus = details.status;
          const correction = details.correction;
          if (previousStatus === 'out_for_delivery' && resultingStatus === 'packed')
            throw fail(
              'Dispatch reversal is unavailable because physical dispatch cannot be disproved.',
              409,
              'FULFILLMENT_DISPATCH_REVERSAL_UNSUPPORTED',
            );
          if (correction) {
            if (CORRECTIONS[previousStatus] !== resultingStatus)
              throw fail(
                'This operational correction is not permitted.',
                409,
                'FULFILLMENT_CORRECTION_NOT_ALLOWED',
              );
            reasonCode = correction.reasonCode;
            note = validateReason(reasonCode, correction.note, CORRECTION_REASONS);
          } else if (TRANSITIONS[previousStatus] !== resultingStatus) {
            throw fail(
              'Fulfillment transition is not permitted.',
              409,
              'FULFILLMENT_TRANSITION_NOT_ALLOWED',
            );
          }
          if (resultingStatus === 'preparing' && !fulfillment.productionCommittedAt) {
            await commitFulfillmentDemand({
              session,
              orderId: order.orderId,
              fulfillmentId: fulfillment.fulfillmentId,
              operationId: input.operationId,
            });
            await failureInjector('after_capacity_commit');
            productionCommitment = {
              operationId: input.operationId,
              actorId: actor,
              reasonCode: correction?.reasonCode ?? 'batch_preparation_started',
              note: correction?.note?.trim() ?? 'Production started.',
            };
          }
        }
        const update = {
          $set: { updatedAt: now },
          $inc: { __v: 1 },
        };
        if (eventType !== 'production_commitment') {
          update.$set.status = resultingStatus;
          if (!fulfillment.timestamps.some((item) => item.status === resultingStatus))
            update.$push = { timestamps: { status: resultingStatus, at: now } };
        }
        if (productionCommitment) {
          update.$set.productionCommittedAt = now;
          update.$set.productionCommitment = productionCommitment;
        }
        const fulfillmentUpdateQuery = fulfillmentModel.updateOne(
          {
            _id: fulfillment._id,
            fulfillmentId: fulfillment.fulfillmentId,
            status: previousStatus,
            __v: previousVersion,
          },
          update,
          { session, runValidators: true, timestamps: false },
        );
        authorizeLifecycleWrite(fulfillmentUpdateQuery, {
          model: 'Fulfillment',
          operation:
            eventType === 'production_commitment'
              ? 'production_commitment'
              : 'operational_lifecycle',
          session,
        });
        const fulfillmentUpdate = await fulfillmentUpdateQuery;
        if (fulfillmentUpdate.modifiedCount !== 1)
          throw fail(
            'Fulfillment changed during this operation.',
            409,
            'FULFILLMENT_VERSION_CONFLICT',
          );
        await failureInjector('after_fulfillment_save');
        const resultingFulfillment = await fulfillmentModel
          .findById(fulfillment._id)
          .session(session)
          .lean();
        const resultingVersion = previousVersion + 1;
        const event = new eventModel({
          operationId: input.operationId,
          operationDigest: requestDigest,
          fulfillmentId: fulfillment.fulfillmentId,
          orderId: order.orderId,
          actorId: actor,
          actorRole: 'admin',
          eventType: details.correction ? 'status_correction' : eventType,
          previousStatus,
          resultingStatus,
          expectedVersion: previousVersion,
          resultingVersion,
          ...(reasonCode ? { reasonCode } : {}),
          ...(note ? { note } : {}),
          occurredAt: now,
        });
        await event.save({ session });
        await failureInjector('after_operational_event');
        if (eventType !== 'production_commitment') {
          const children = await fulfillmentModel
            .find({ orderId: order.orderId })
            .session(session)
            .lean();
          const nextStatus = deriveParentOrderStatus({ fulfillments: children });
          if (nextStatus !== order.status) {
            order.status = nextStatus;
            order.timestamps.push({ name: nextStatus, at: now });
            authorizeLifecycleWrite(order, {
              model: 'Order',
              operation: 'fulfillment_parent_derivation',
              session,
            });
            await order.save({ session });
            await failureInjector('after_parent_order_save');
          }
        }
        return {
          fulfillment: await fulfillmentOperationView(resultingFulfillment, session),
          parentOrderStatus: order.status,
          event: event.toObject(),
          idempotent: false,
        };
      });
    } catch (error) {
      if (!error?.hasErrorLabel?.('UnknownTransactionCommitResult')) throw error;
      const committed = await eventModel.findOne({ operationId: input.operationId }).lean();
      if (!committed) throw error;
      return resultForEvent(committed);
    }
  }

  async function commitFulfillmentDemand({ session, orderId, fulfillmentId, operationId }) {
    const allocations = await allocationModel.find({ orderId }).session(session).lean();
    if (
      !allocations.some((allocation) =>
        allocation.fulfillmentSources?.some((source) => source.fulfillmentId === fulfillmentId),
      )
    )
      throw fail(
        'Fulfillment demand has no exact consumed capacity attribution.',
        409,
        'FULFILLMENT_CAPACITY_ATTRIBUTION_MISSING',
      );
    await capacityService.commitProductionInTransaction({
      session,
      orderId,
      operationId,
      fulfillmentId,
    });
  }

  return {
    transition: (input, actorId) => {
      if (
        !['preparing', 'prepared', 'packed', 'out_for_delivery', 'delivered'].includes(
          input?.status,
        )
      )
        throw fail(
          'Requested fulfillment status is not available.',
          400,
          'FULFILLMENT_STATUS_INVALID',
        );
      return execute(input, actorId, 'status_transition', {
        status: input.status,
        ...(input.correction ? { correction: input.correction } : {}),
      });
    },
    commitProduction: (input, actorId) => {
      if (!COMMITMENT_REASONS.has(input?.reasonCode))
        throw fail('Production commitment reason is invalid.', 400, 'FULFILLMENT_REASON_REQUIRED');
      return execute(input, actorId, 'production_commitment', {
        reasonCode: input.reasonCode,
        note: input.note,
      });
    },
  };
}

export { TRANSITIONS as FULFILLMENT_TRANSITIONS };
