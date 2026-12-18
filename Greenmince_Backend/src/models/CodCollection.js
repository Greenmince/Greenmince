import mongoose from 'mongoose';
import { RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';
import {
  consumeLifecycleWrite,
  protectAppendOnlySchema,
} from '../modules/orders/lifecyclePersistence.js';

const { Schema } = mongoose;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const safePaise = (value) => Number.isSafeInteger(value) && value >= 0;
const schema = new Schema(
  {
    operationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    operationDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/u },
    collectionId: { type: String, required: true, immutable: true, match: uuid },
    collectionVersion: {
      type: Number,
      required: true,
      immutable: true,
      min: 1,
      validate: Number.isSafeInteger,
    },
    eventType: {
      type: String,
      required: true,
      immutable: true,
      enum: ['collection_recorded', 'collection_corrected'],
    },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    fulfillmentId: { type: String, required: true, immutable: true, match: uuid },
    paymentId: { type: String, required: true, immutable: true, match: uuid },
    actorId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    actorRole: { type: String, required: true, immutable: true, enum: ['admin'] },
    channel: { type: String, immutable: true, enum: ['cash', 'business_upi'] },
    reference: { type: String, required: true, immutable: true, maxlength: 120 },
    expectedPaise: { type: Number, required: true, immutable: true, validate: safePaise },
    amountPaise: {
      type: Number,
      immutable: true,
      validate: (value) => value === null || value === undefined || safePaise(value),
    },
    previousAmountPaise: {
      type: Number,
      immutable: true,
      validate: (value) => value === null || value === undefined || safePaise(value),
    },
    correctedAmountPaise: {
      type: Number,
      immutable: true,
      validate: (value) => value === null || value === undefined || safePaise(value),
    },
    discrepancy: {
      type: String,
      immutable: true,
      enum: ['none', 'undercollection', 'overcollection'],
    },
    correctionReason: { type: String, immutable: true, match: /^[a-z][a-z0-9_]{2,47}$/u },
    note: { type: String, immutable: true, maxlength: 500 },
    expectedFulfillmentVersion: {
      type: Number,
      required: true,
      immutable: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    resultingFulfillmentVersion: {
      type: Number,
      required: true,
      immutable: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    financialRevision: {
      type: Number,
      required: true,
      immutable: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    occurredAt: { type: Date, required: true, immutable: true },
    recordedAt: { type: Date, required: true, immutable: true },
  },
  { collection: 'codCollectionEvents', timestamps: false, strict: 'throw' },
);
schema.index(
  { collectionId: 1, collectionVersion: 1 },
  { unique: true, name: 'cod_collection_version_unique' },
);
schema.index(
  { fulfillmentId: 1, occurredAt: 1, operationId: 1 },
  { name: 'cod_collection_fulfillment_timeline' },
);
schema.index(
  { orderId: 1, occurredAt: 1, operationId: 1 },
  { name: 'cod_collection_order_timeline' },
);
schema.pre('validate', function validateCollectionEvent() {
  if (this.eventType === 'collection_recorded') {
    if (!this.channel || !Number.isSafeInteger(this.amountPaise) || this.amountPaise <= 0)
      this.invalidate('amountPaise', 'Collection records require a positive amount and channel.');
    if (
      this.collectionVersion !== 1 ||
      (this.correctedAmountPaise !== null && this.correctedAmountPaise !== undefined)
    )
      this.invalidate('collectionVersion', 'Initial collection record is invalid.');
  } else if (
    !Number.isSafeInteger(this.previousAmountPaise) ||
    !Number.isSafeInteger(this.correctedAmountPaise) ||
    !this.correctionReason ||
    !this.note
  ) {
    this.invalidate(
      'correctedAmountPaise',
      'Collection corrections require a bounded audit reason.',
    );
  }
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('operationId', 'COD collection event exceeds its supported BSON size.');
});
protectAppendOnlySchema(schema, 'CodCollection');
schema.pre('save', function authorizeCollectionCreation() {
  if (this.isNew)
    consumeLifecycleWrite(this, {
      model: 'CodCollection',
      session: this.$session(),
      modifiedPaths: [],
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
])
  schema.pre(operation, function prohibitCollectionMutation() {
    throw new Error('COD collection events are append-only.');
  });
schema.pre('insertMany', function prohibitUnscopedCollectionInsert() {
  throw new Error('COD collection events require an authorized domain transaction.');
});
schema.pre('bulkWrite', function prohibitCollectionBulkMutation(operations) {
  if ((operations ?? []).length) throw new Error('COD collection events are append-only.');
});

export const CodCollection =
  mongoose.models.CodCollection ?? mongoose.model('CodCollection', schema);
export default CodCollection;
