import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  ONLINE_PAYMENT_EVENT_TYPES,
  RECOVERY_BSON_MAX_BYTES,
} from '../constants/order.constants.js';
import { protectCheckoutEventSchema } from '../modules/orders/lifecyclePersistence.js';

const { Schema } = mongoose;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const paymentEventSchema = new Schema(
  {
    eventId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    paymentId: { type: String, required: true, immutable: true, match: uuid, ref: 'Payment' },
    orderId: { type: String, required: true, immutable: true, match: uuid, ref: 'Order' },
    operationId: { type: String, required: true, immutable: true, match: uuid },
    eventType: {
      type: String,
      required: true,
      immutable: true,
      enum: [...ONLINE_PAYMENT_EVENT_TYPES, 'cod_obligation_created'],
    },
    amountPaise: {
      type: Number,
      min: 0,
      validate: (value) => Number.isSafeInteger(value) && value >= 0,
    },
    currency: { type: String, match: /^[A-Z]{3}$/u },
    occurredAt: { type: Date, required: true, immutable: true },
    verifiedAt: { type: Date, immutable: true },
    source: {
      type: String,
      required: true,
      immutable: true,
      enum: ['backend', 'trusted_provider_adapter', 'administrator'],
    },
    reasonCode: { type: String, maxlength: 64 },
    evidenceType: {
      type: String,
      immutable: true,
      enum: ['definitive_no_capture', 'no_external_attempt', 'late_capture', 'uncertain'],
    },
    providerAttemptId: { type: String, immutable: true, maxlength: 120 },
    evidenceDigest: { type: String, immutable: true, match: /^[a-f0-9]{64}$/u },
    authoritativeAt: { type: Date, immutable: true },
    discoveredAt: { type: Date, immutable: true },
    reservationDeadlineAt: { type: Date, immutable: true },
    terminalPurchaseState: { type: String, immutable: true, enum: ['failed', 'expired'] },
  },
  { collection: 'paymentEvents', timestamps: false, strict: 'throw' },
);
protectCheckoutEventSchema(paymentEventSchema, 'PaymentEvent');
paymentEventSchema.index(
  { operationId: 1 },
  { unique: true, name: 'payment_event_operation_unique' },
);
paymentEventSchema.index(
  { evidenceDigest: 1 },
  {
    unique: true,
    partialFilterExpression: { evidenceDigest: { $type: 'string' } },
    name: 'payment_event_evidence_unique',
  },
);
paymentEventSchema.index(
  { paymentId: 1, occurredAt: 1, eventId: 1 },
  { name: 'payment_events_timeline' },
);
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
  'findOneAndRemove',
]) {
  paymentEventSchema.pre(operation, function prohibitPaymentEventMutation() {
    throw new Error('Payment events are append-only.');
  });
}
paymentEventSchema.pre('bulkWrite', function prohibitPaymentEventBulkMutation(operations) {
  if ((operations ?? []).length) throw new Error('Payment events are append-only.');
});
paymentEventSchema.pre('validate', function validatePaymentEventBson() {
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('eventId', 'Payment event exceeds the supported BSON size.');
});

export const PaymentEvent =
  mongoose.models.PaymentEvent ?? mongoose.model('PaymentEvent', paymentEventSchema);
export default PaymentEvent;
