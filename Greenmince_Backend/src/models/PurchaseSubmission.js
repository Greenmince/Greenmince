import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';
import {
  consumeLifecycleWrite,
  rejectProtectedDocumentWrite,
} from '../modules/orders/lifecyclePersistence.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const schema = new mongoose.Schema(
  {
    submissionId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: 'User',
    },
    keyDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/u },
    requestDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/u },
    confirmationId: { type: String, required: true, immutable: true, match: uuid },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    outcome: {
      type: String,
      required: true,
      enum: ['accepted', 'pending_payment', 'failed', 'expired'],
    },
    cartConsumption: {
      type: String,
      required: true,
      enum: [
        'consumed',
        'protected',
        'original_missing',
        'replacement_preserved',
        'reconciliation_required',
        'released',
      ],
    },
  },
  { collection: 'purchaseSubmissions', timestamps: true, strict: 'throw' },
);
schema.index(
  { customerId: 1, keyDigest: 1 },
  { unique: true, name: 'purchase_submission_customer_key_unique' },
);
schema.index(
  { confirmationId: 1 },
  { unique: true, name: 'purchase_submission_confirmation_unique' },
);
schema.index({ orderId: 1 }, { unique: true, name: 'purchase_submission_order_unique' });
schema.index(
  { customerId: 1, createdAt: -1, _id: -1 },
  { name: 'purchase_submission_customer_page' },
);
schema.pre('validate', function validateBson() {
  if (this.isNew)
    consumeLifecycleWrite(this, {
      model: 'PurchaseSubmission',
      session: this.$session(),
      modifiedPaths: [],
    });
  else if (this.isModified('outcome') || this.isModified('cartConsumption'))
    consumeLifecycleWrite(this, {
      model: 'PurchaseSubmission',
      session: this.$session(),
      modifiedPaths: this.modifiedPaths().map((path) => path.split('.')[0]),
    });
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('submissionId', 'Purchase submission exceeds its BSON bound.');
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
  schema.pre(operation, function blockUnscopedMutation() {
    rejectProtectedDocumentWrite('PurchaseSubmission', operation);
  });
schema.pre('insertMany', function blockUnscopedInsertMany() {
  rejectProtectedDocumentWrite('PurchaseSubmission', 'insertMany');
});
schema.pre('bulkWrite', function blockUnscopedBulkWrite(operations) {
  if ((operations ?? []).length) rejectProtectedDocumentWrite('PurchaseSubmission', 'bulkWrite');
});

export const PurchaseSubmission =
  mongoose.models.PurchaseSubmission ?? mongoose.model('PurchaseSubmission', schema);
export default PurchaseSubmission;
