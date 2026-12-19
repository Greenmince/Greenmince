import mongoose from 'mongoose';
import { RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';
import {
  consumeLifecycleWrite,
  protectAppendOnlySchema,
} from '../modules/orders/lifecyclePersistence.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const deliveryDetailsSchema = new mongoose.Schema(
  {
    recipientName: { type: String, required: true, maxlength: 100 },
    recipientMobile: { type: String, required: true, match: /^\+91[6-9]\d{9}$/u },
    landmark: { type: String, default: '', maxlength: 150 },
    deliveryInstructions: { type: String, default: '', maxlength: 300 },
  },
  { _id: false, strict: 'throw' },
);
const schema = new mongoose.Schema(
  {
    operationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    operationDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/u },
    fulfillmentId: { type: String, required: true, immutable: true, match: uuid },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    actorId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    actorRole: { type: String, required: true, immutable: true, enum: ['admin'] },
    eventType: {
      type: String,
      required: true,
      immutable: true,
      enum: [
        'status_transition',
        'status_correction',
        'production_commitment',
        'delivery_failure',
        'delivery_retry',
        'delivery_closure',
        'delivery_financial_resolution',
        'delivery_details_corrected',
      ],
    },
    previousStatus: { type: String, required: true, immutable: true, maxlength: 32 },
    resultingStatus: { type: String, required: true, immutable: true, maxlength: 32 },
    expectedVersion: {
      type: Number,
      required: true,
      immutable: true,
      validate: Number.isSafeInteger,
    },
    resultingVersion: {
      type: Number,
      required: true,
      immutable: true,
      validate: Number.isSafeInteger,
    },
    reasonCode: { type: String, immutable: true, match: /^[a-z][a-z0-9_]{2,47}$/u },
    note: { type: String, immutable: true, maxlength: 500 },
    customerSafeReason: { type: String, immutable: true, maxlength: 160 },
    attemptNumber: { type: Number, immutable: true, min: 1, validate: Number.isSafeInteger },
    safeToRetry: { type: Boolean, immutable: true },
    financialReconciliation: {
      type: String,
      immutable: true,
      enum: ['not_required', 'pending_review'],
    },
    responsibility: {
      type: String,
      immutable: true,
      enum: ['greenmince', 'customer_related', 'uncertain'],
    },
    financialTreatment: {
      type: String,
      immutable: true,
      enum: ['full_refund', 'partial_refund', 'no_adjustment', 'pending_review'],
    },
    adjustmentPaise: { type: Number, immutable: true, min: 0, validate: Number.isSafeInteger },
    deliveryDetailsBefore: { type: deliveryDetailsSchema, immutable: true },
    deliveryDetailsAfter: { type: deliveryDetailsSchema, immutable: true },
    occurredAt: { type: Date, required: true, immutable: true },
  },
  { collection: 'fulfillmentEvents', timestamps: false, strict: 'throw' },
);
protectAppendOnlySchema(schema, 'FulfillmentEvent');
schema.pre('save', function authorizeDeliveryExceptionEvent() {
  if (
    this.isNew &&
    [
      'delivery_failure',
      'delivery_retry',
      'delivery_closure',
      'delivery_financial_resolution',
      'delivery_details_corrected',
    ].includes(this.eventType)
  )
    consumeLifecycleWrite(this, {
      model: 'FulfillmentEvent',
      session: this.$session(),
      modifiedPaths: [],
    });
});
schema.index(
  { fulfillmentId: 1, occurredAt: 1, operationId: 1 },
  { name: 'fulfillment_event_timeline' },
);
schema.index(
  { orderId: 1, occurredAt: 1, operationId: 1 },
  { name: 'fulfillment_event_order_timeline' },
);
schema.pre('validate', function enforceBsonBound() {
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('operationId', 'Fulfillment event exceeds its supported BSON size.');
});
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
])
  schema.pre(operation, function prohibitOperationalEventMutation() {
    throw new Error('Fulfillment lifecycle events are append-only.');
  });
schema.pre('insertMany', function prohibitUnscopedOperationalEventInsert() {
  throw new Error('Fulfillment lifecycle events require an authorized domain transaction.');
});
schema.pre('bulkWrite', function prohibitOperationalEventBulkMutation(operations) {
  if ((operations ?? []).length) throw new Error('Fulfillment lifecycle events are append-only.');
});

export const FulfillmentEvent =
  mongoose.models.FulfillmentEvent ?? mongoose.model('FulfillmentEvent', schema);
export default FulfillmentEvent;
