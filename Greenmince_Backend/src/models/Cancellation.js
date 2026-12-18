import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';
import {
  consumeLifecycleQuery,
  consumeLifecycleWrite,
  protectAppendOnlySchema,
  rejectProtectedDocumentWrite,
} from '../modules/orders/lifecyclePersistence.js';

const { Schema } = mongoose;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const digest = /^[a-f0-9]{64}$/u;
const safePaise = (value) => Number.isSafeInteger(value) && value >= 0;
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const boundedMixed = (schema, field) => {
  schema.pre('validate', function enforceCancellationBsonBound() {
    if (
      mongoose.mongo.BSON.calculateObjectSize(
        this.toObject({ versionKey: true, transform: false }),
      ) > RECOVERY_BSON_MAX_BYTES
    )
      this.invalidate(field, 'Cancellation record exceeds its supported BSON size.');
  });
  protectAppendOnlySchema(schema, schema.options.collection);
  schema.pre('insertMany', function prohibitUnscopedHistoryInsert() {
    rejectProtectedDocumentWrite(schema.options.collection, 'insertMany');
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
    schema.pre(operation, function prohibitCancellationHistoryMutation() {
      throw new Error('Cancellation history is append-only.');
    });
  schema.pre('bulkWrite', function prohibitCancellationHistoryBulkMutation(operations) {
    if ((operations ?? []).length) throw new Error('Cancellation history is append-only.');
  });
};

const confirmationSchema = new Schema(
  {
    confirmationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    tokenDigest: { type: String, required: true, immutable: true, unique: true, match: digest },
    customerId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    actorId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    actorRole: { type: String, required: true, immutable: true, enum: ['customer', 'admin'] },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    kind: { type: String, required: true, immutable: true, enum: ['ordinary', 'exceptional'] },
    orderVersion: { type: Number, required: true, immutable: true, validate: Number.isSafeInteger },
    fulfillmentVersions: {
      type: [
        {
          fulfillmentId: { type: String, required: true },
          version: { type: Number, required: true },
        },
      ],
      required: true,
      immutable: true,
      maxlength: 500,
    },
    requestDigest: { type: String, required: true, immutable: true, match: digest },
    resultDigest: { type: String, required: true, immutable: true, match: digest },
    preview: { type: Schema.Types.Mixed, required: true, immutable: true },
    issuedAt: { type: Date, required: true, immutable: true },
    expiresAt: { type: Date, required: true, immutable: true },
    state: { type: String, required: true, enum: ['issued', 'consumed'], default: 'issued' },
    consumedAt: { type: Date, default: null },
    cancellationId: { type: String, default: null, match: uuid },
  },
  { collection: 'cancellationConfirmations', timestamps: true, strict: 'throw' },
);
confirmationSchema.index(
  { orderId: 1, expiresAt: 1 },
  { name: 'cancellation_confirmation_order_expiry' },
);
confirmationSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: 'cancellation_confirmation_expiry_ttl' },
);
confirmationSchema.pre('validate', function validateCancellationConfirmation() {
  if (this.expiresAt > new Date(this.issuedAt.getTime() + 5 * 60 * 1000))
    this.invalidate('expiresAt', 'Cancellation confirmations cannot exceed five minutes.');
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('confirmationId', 'Cancellation confirmation exceeds its supported BSON size.');
});
confirmationSchema.pre('save', function protectConfirmationState() {
  if (!this.isNew) rejectProtectedDocumentWrite('CancellationConfirmation', 'state mutation');
});
confirmationSchema.pre('updateOne', function consumeConfirmationTransition() {
  const update = this.getUpdate();
  const session = this.getOptions().session;
  const filter = this.getFilter();
  if (
    !session?.inTransaction() ||
    filter.state !== 'issued' ||
    update?.$set?.state !== 'consumed' ||
    typeof update.$set.cancellationId !== 'string' ||
    !(update.$set.consumedAt instanceof Date) ||
    Object.keys(update.$set).some(
      (key) => !['state', 'consumedAt', 'cancellationId', 'updatedAt'].includes(key),
    ) ||
    Object.keys(update).some((key) => key !== '$set')
  )
    throw new Error('Cancellation confirmations require authorized single-use consumption.');
  consumeLifecycleQuery(this, { model: 'CancellationConfirmation', session });
});
for (const operation of [
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
  'findOneAndRemove',
])
  confirmationSchema.pre(operation, function blockConfirmationMutation() {
    throw new Error('Cancellation confirmation mutation is restricted to single-use consumption.');
  });
confirmationSchema.pre(
  'deleteOne',
  { document: true, query: false },
  function blockConfirmationDelete() {
    rejectProtectedDocumentWrite('CancellationConfirmation', 'deletion');
  },
);
confirmationSchema.pre('insertMany', function blockConfirmationInsertMany() {
  rejectProtectedDocumentWrite('CancellationConfirmation', 'insertMany');
});
confirmationSchema.pre('bulkWrite', function blockConfirmationBulkWrite(operations) {
  if ((operations ?? []).length)
    throw new Error('Cancellation confirmations require authorized single-use persistence.');
});

const cancellationSchema = new Schema(
  {
    cancellationId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    operationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    confirmationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    customerId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    actorId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    actorRole: { type: String, required: true, immutable: true, enum: ['customer', 'admin'] },
    kind: { type: String, required: true, immutable: true, enum: ['ordinary', 'exceptional'] },
    reasonCode: { type: String, required: true, immutable: true, match: /^[a-z][a-z0-9_]{2,47}$/u },
    note: { type: String, immutable: true, maxlength: 500 },
    requestDigest: { type: String, required: true, immutable: true, match: digest },
    previousOrderVersion: {
      type: Number,
      required: true,
      immutable: true,
      validate: Number.isSafeInteger,
    },
    resultingOrderVersion: {
      type: Number,
      required: true,
      immutable: true,
      validate: Number.isSafeInteger,
    },
    changes: { type: Schema.Types.Mixed, required: true, immutable: true },
    capacityOutcome: {
      type: String,
      required: true,
      immutable: true,
      enum: ['released', 'committed_demand_preserved'],
    },
    occurredAt: { type: Date, required: true, immutable: true },
  },
  { collection: 'cancellations', timestamps: false, strict: 'throw' },
);
cancellationSchema.index(
  { orderId: 1, occurredAt: 1, cancellationId: 1 },
  { name: 'cancellation_order_timeline' },
);
cancellationSchema.index(
  { customerId: 1, occurredAt: -1, cancellationId: -1 },
  { name: 'cancellation_customer_timeline' },
);
boundedMixed(cancellationSchema, 'cancellationId');

const adjustmentSchema = new Schema(
  {
    adjustmentId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    cancellationId: { type: String, immutable: true, match: uuid },
    deliveryEventId: { type: String, immutable: true, match: uuid },
    operationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    paymentId: { type: String, required: true, immutable: true, match: uuid },
    currency: { type: String, required: true, immutable: true, enum: ['INR'] },
    merchandiseReductionPaise: {
      type: Number,
      required: true,
      immutable: true,
      validate: safePaise,
    },
    deliveryFeeReductionPaise: {
      type: Number,
      required: true,
      immutable: true,
      validate: safePaise,
    },
    taxAdjustmentPaise: { type: Number, required: true, immutable: true, validate: safePaise },
    payableReductionPaise: { type: Number, required: true, immutable: true, validate: safePaise },
    codObligationReductionPaise: {
      type: Number,
      required: true,
      immutable: true,
      validate: safePaise,
    },
    refundObligationPaise: { type: Number, required: true, immutable: true, validate: safePaise },
    remainingPayablePaise: { type: Number, required: true, immutable: true, validate: safePaise },
    allocations: { type: [Schema.Types.Mixed], required: true, immutable: true, maxlength: 500 },
    occurredAt: { type: Date, required: true, immutable: true },
  },
  { collection: 'financialAdjustments', timestamps: false, strict: 'throw' },
);
adjustmentSchema.index(
  { orderId: 1, occurredAt: 1, adjustmentId: 1 },
  { name: 'financial_adjustment_order_timeline' },
);
adjustmentSchema.index(
  { cancellationId: 1 },
  { unique: true, sparse: true, name: 'financial_adjustment_cancellation_unique' },
);
adjustmentSchema.index(
  { deliveryEventId: 1 },
  { unique: true, sparse: true, name: 'financial_adjustment_delivery_event_unique' },
);
adjustmentSchema.pre('validate', function validateAdjustmentSource() {
  if (Boolean(this.cancellationId) === Boolean(this.deliveryEventId))
    this.invalidate(
      'cancellationId',
      'A financial adjustment must reference one source operation.',
    );
});
boundedMixed(adjustmentSchema, 'adjustmentId');
adjustmentSchema.pre('save', function authorizeFinancialAdjustment() {
  if (this.isNew)
    consumeLifecycleWrite(this, {
      model: 'FinancialAdjustment',
      session: this.$session(),
      modifiedPaths: [],
    });
});

const refundObligationSchema = new Schema(
  {
    obligationId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    operationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    cancellationId: { type: String, immutable: true, match: uuid },
    deliveryEventId: { type: String, immutable: true, match: uuid },
    fulfillmentId: { type: String, immutable: true, match: uuid, default: null },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    paymentId: { type: String, required: true, immutable: true, match: uuid },
    source: {
      type: String,
      required: true,
      immutable: true,
      enum: ['online_capture', 'cod_collection', 'delivery_closure'],
      default: 'online_capture',
    },
    amountPaise: { type: Number, required: true, immutable: true, validate: positiveInteger },
    allocations: {
      type: [
        {
          fulfillmentId: { type: String, required: true, match: uuid },
          amountPaise: { type: Number, required: true, validate: positiveInteger },
        },
      ],
      immutable: true,
      default: [],
      maxlength: 100,
    },
    currency: { type: String, required: true, immutable: true, enum: ['INR'] },
    status: {
      type: String,
      required: true,
      immutable: true,
      enum: ['pending_execution'],
      default: 'pending_execution',
    },
    createdAt: { type: Date, required: true, immutable: true },
  },
  { collection: 'refundObligations', timestamps: false, strict: 'throw' },
);
refundObligationSchema.index(
  { orderId: 1, createdAt: 1, obligationId: 1 },
  { name: 'refund_obligation_order_timeline' },
);
refundObligationSchema.index(
  { cancellationId: 1 },
  { unique: true, sparse: true, name: 'refund_obligation_cancellation_unique' },
);
refundObligationSchema.index(
  { deliveryEventId: 1 },
  { unique: true, sparse: true, name: 'refund_obligation_delivery_event_unique' },
);
refundObligationSchema.pre('validate', function validateRefundSource() {
  if (Boolean(this.cancellationId) === Boolean(this.deliveryEventId))
    this.invalidate('cancellationId', 'A refund obligation must reference one source operation.');
});
boundedMixed(refundObligationSchema, 'obligationId');
refundObligationSchema.pre('save', function authorizeRefundObligation() {
  if (this.isNew)
    consumeLifecycleWrite(this, {
      model: 'RefundObligation',
      session: this.$session(),
      modifiedPaths: [],
    });
});

const cancellationEventSchema = new Schema(
  {
    eventId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    operationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    cancellationId: { type: String, required: true, immutable: true, match: uuid },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    actorId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    actorRole: { type: String, required: true, immutable: true, enum: ['customer', 'admin'] },
    eventType: { type: String, required: true, immutable: true, enum: ['cancellation_confirmed'] },
    reasonCode: { type: String, required: true, immutable: true, match: /^[a-z][a-z0-9_]{2,47}$/u },
    occurredAt: { type: Date, required: true, immutable: true },
  },
  { collection: 'cancellationEvents', timestamps: false, strict: 'throw' },
);
cancellationEventSchema.index(
  { orderId: 1, occurredAt: 1, eventId: 1 },
  { name: 'cancellation_event_order_timeline' },
);
boundedMixed(cancellationEventSchema, 'eventId');

export const CancellationConfirmation =
  mongoose.models.CancellationConfirmation ??
  mongoose.model('CancellationConfirmation', confirmationSchema);
export const Cancellation =
  mongoose.models.Cancellation ?? mongoose.model('Cancellation', cancellationSchema);
export const FinancialAdjustment =
  mongoose.models.FinancialAdjustment ?? mongoose.model('FinancialAdjustment', adjustmentSchema);
export const RefundObligation =
  mongoose.models.RefundObligation ?? mongoose.model('RefundObligation', refundObligationSchema);
export const CancellationEvent =
  mongoose.models.CancellationEvent ?? mongoose.model('CancellationEvent', cancellationEventSchema);
