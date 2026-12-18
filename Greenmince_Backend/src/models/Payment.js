import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { ORDER_PAYMENT_METHODS, RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';
import {
  consumeLifecycleWrite,
  rejectProtectedDocumentWrite,
} from '../modules/orders/lifecyclePersistence.js';

const { Schema } = mongoose;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const safePaise = (value) => Number.isSafeInteger(value) && value >= 0;

const paymentSchema = new Schema(
  {
    paymentId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    orderId: { type: String, required: true, immutable: true, match: uuid, ref: 'Order' },
    customerId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    method: { type: String, required: true, enum: ORDER_PAYMENT_METHODS, immutable: true },
    status: {
      type: String,
      required: true,
      enum: [
        'pending',
        'captured',
        'failed',
        'reconciliation_required',
        'cod_due',
        'cod_collected',
      ],
    },
    currency: { type: String, required: true, enum: ['INR'], immutable: true },
    amountPaise: { type: Number, required: true, min: 0, immutable: true, validate: safePaise },
    attempt: {
      type: Number,
      required: true,
      min: 1,
      immutable: true,
      validate: Number.isSafeInteger,
    },
    operationId: { type: String, required: true, immutable: true, match: uuid },
    capturedAt: { type: Date, default: null },
    verifiedAt: { type: Date, default: null },
    verifiedAmountPaise: {
      type: Number,
      min: 0,
      validate: (value) => value === null || safePaise(value),
      default: null,
    },
    verifiedCurrency: {
      type: String,
      match: /^[A-Z]{3}$/u,
      default: null,
    },
    verificationEvidenceDigest: { type: String, match: /^[a-f0-9]{64}$/u, default: null },
  },
  { collection: 'payments', timestamps: true, strict: 'throw', optimisticConcurrency: true },
);
paymentSchema.index({ orderId: 1, createdAt: 1 }, { name: 'payments_order_timeline' });
paymentSchema.index(
  { orderId: 1, operationId: 1 },
  { unique: true, name: 'payments_order_operation_unique' },
);
paymentSchema.pre('save', function protectPaymentLifecycle() {
  if (this.isNew)
    consumeLifecycleWrite(this, {
      model: 'Payment',
      session: this.$session(),
      modifiedPaths: [],
    });
});
paymentSchema.pre('validate', function validatePaymentLifecycle() {
  if (this.isNew && this.method !== 'online')
    this.invalidate('method', 'New payment records must be online prepaid.');
  if (this.isNew && this.status !== 'pending')
    this.invalidate('status', 'New payment records must remain pending until trusted capture.');
  const protectedFields = [
    'status',
    'attempt',
    'capturedAt',
    'verifiedAt',
    'verifiedAmountPaise',
    'verifiedCurrency',
    'verificationEvidenceDigest',
    '__v',
  ];
  if (!this.isNew && protectedFields.some((field) => this.isModified(field)))
    consumeLifecycleWrite(this, {
      model: 'Payment',
      session: this.$session(),
      modifiedPaths: this.modifiedPaths().map((path) => path.split('.')[0]),
    });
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
]) {
  paymentSchema.pre(operation, function blockDirectPaymentMutation() {
    throw new Error('Payment changes require a trusted validated document workflow.');
  });
}
paymentSchema.pre('updateOne', { document: true, query: false }, function blockDocumentUpdate() {
  rejectProtectedDocumentWrite('Payment', 'document updateOne');
});
paymentSchema.pre('deleteOne', { document: true, query: false }, function blockDocumentDelete() {
  rejectProtectedDocumentWrite('Payment', 'deletion');
});
paymentSchema.pre('findOneAndRemove', function blockFindOneAndRemove() {
  rejectProtectedDocumentWrite('Payment', 'deletion');
});
paymentSchema.pre('insertMany', function blockUnscopedInsertMany() {
  rejectProtectedDocumentWrite('Payment', 'insertMany');
});
paymentSchema.pre('validate', function validatePaymentBson() {
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('paymentId', 'Payment record exceeds the supported BSON size.');
});

export const Payment = mongoose.models.Payment ?? mongoose.model('Payment', paymentSchema);
export default Payment;
