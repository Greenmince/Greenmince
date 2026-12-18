import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';
import { protectAppendOnlySchema } from '../modules/orders/lifecyclePersistence.js';

const { Schema } = mongoose;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const nonnegativeInteger = (value) => Number.isSafeInteger(value) && value >= 0;

const fulfillmentSourceSchema = new Schema(
  {
    fulfillmentId: { type: String, required: true, immutable: true, match: uuid },
    quantity: { type: Number, required: true, immutable: true, validate: positiveInteger },
    reservedQuantity: { type: Number, required: true, default: 0, validate: nonnegativeInteger },
    consumedQuantity: { type: Number, required: true, default: 0, validate: nonnegativeInteger },
    releasedQuantity: { type: Number, required: true, default: 0, validate: nonnegativeInteger },
    committedQuantity: { type: Number, required: true, default: 0, validate: nonnegativeInteger },
  },
  { _id: false, strict: 'throw' },
);

const allocationSchema = new Schema(
  {
    allocationId: {
      type: String,
      required: true,
      immutable: true,
      default: randomUUID,
      match: uuid,
      unique: true,
    },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    authorityId: {
      type: Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: 'CapacityAuthority',
    },
    productId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'Product' },
    variantId: { type: String, required: true, immutable: true, maxlength: 36 },
    deliveryDate: { type: String, required: true, immutable: true, match: /^\d{4}-\d{2}-\d{2}$/u },
    demandQuantity: { type: Number, required: true, immutable: true, validate: positiveInteger },
    reservationStartedAt: { type: Date, immutable: true, default: null },
    reservationExpiresAt: { type: Date, immutable: true, default: null },
    reservedQuantity: { type: Number, required: true, default: 0, validate: nonnegativeInteger },
    consumedQuantity: { type: Number, required: true, default: 0, validate: nonnegativeInteger },
    releasedQuantity: { type: Number, required: true, default: 0, validate: nonnegativeInteger },
    committedQuantity: { type: Number, required: true, default: 0, validate: nonnegativeInteger },
    fulfillmentSources: {
      type: [fulfillmentSourceSchema],
      default: [],
      maxlength: 500,
    },
  },
  {
    collection: 'capacityAllocations',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
  },
);
allocationSchema.index(
  { orderId: 1, authorityId: 1 },
  { unique: true, name: 'capacity_allocation_order_authority_unique' },
);
allocationSchema.index(
  { authorityId: 1, orderId: 1 },
  { name: 'capacity_allocation_authority_order' },
);
allocationSchema.index(
  { reservationExpiresAt: 1, authorityId: 1 },
  { name: 'capacity_reservation_expiry' },
);
allocationSchema.pre('validate', function validateAllocation() {
  if (this.reservedQuantity + this.consumedQuantity + this.releasedQuantity !== this.demandQuantity)
    this.invalidate('demandQuantity', 'Capacity allocation quantities must reconcile.');
  if (this.committedQuantity > this.consumedQuantity)
    this.invalidate('committedQuantity', 'Committed capacity is a subset of consumed capacity.');
  if (this.fulfillmentSources.length) {
    const sourceQuantity = this.fulfillmentSources.reduce(
      (sum, source) => sum + source.quantity,
      0,
    );
    const sourceReserved = this.fulfillmentSources.reduce(
      (sum, source) => sum + source.reservedQuantity,
      0,
    );
    const sourceConsumed = this.fulfillmentSources.reduce(
      (sum, source) => sum + source.consumedQuantity,
      0,
    );
    const sourceReleased = this.fulfillmentSources.reduce(
      (sum, source) => sum + source.releasedQuantity,
      0,
    );
    const sourceCommitted = this.fulfillmentSources.reduce(
      (sum, source) => sum + source.committedQuantity,
      0,
    );
    if (
      sourceQuantity !== this.demandQuantity ||
      sourceReserved !== this.reservedQuantity ||
      sourceConsumed !== this.consumedQuantity ||
      sourceReleased !== this.releasedQuantity ||
      sourceCommitted !== this.committedQuantity
    )
      this.invalidate('fulfillmentSources', 'Fulfillment source quantities must reconcile.');
    if (
      this.fulfillmentSources.some(
        (source) =>
          source.reservedQuantity + source.consumedQuantity + source.releasedQuantity !==
            source.quantity || source.committedQuantity > source.consumedQuantity,
      )
    )
      this.invalidate('fulfillmentSources', 'Fulfillment source states are inconsistent.');
  }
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
  allocationSchema.pre(operation, function requireTransactionalAllocationMutation() {
    if (!this.getOptions().session?.inTransaction())
      throw new Error('Capacity allocation changes require a MongoDB transaction.');
  });
}

const eventSchema = new Schema(
  {
    eventId: {
      type: String,
      required: true,
      immutable: true,
      default: randomUUID,
      match: uuid,
      unique: true,
    },
    operationId: { type: String, required: true, immutable: true, match: uuid },
    orderId: { type: String, required: true, immutable: true, match: uuid },
    authorityId: {
      type: Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: 'CapacityAuthority',
    },
    allocationId: { type: String, required: true, immutable: true, match: uuid },
    eventType: {
      type: String,
      required: true,
      immutable: true,
      enum: [
        'reserved',
        'consumed',
        'reservation_converted',
        'reservation_released',
        'reservation_expired',
        'consumption_released',
        'committed',
      ],
    },
    fulfillmentId: { type: String, immutable: true, match: uuid },
    operationDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/u },
    quantity: { type: Number, required: true, immutable: true, validate: positiveInteger },
    occurredAt: { type: Date, required: true, immutable: true },
  },
  { collection: 'capacityAllocationEvents', timestamps: false, strict: 'throw' },
);
protectAppendOnlySchema(eventSchema, 'CapacityAllocationEvent');
eventSchema.index(
  { operationId: 1, authorityId: 1, eventType: 1 },
  { unique: true, name: 'capacity_allocation_event_operation_unique' },
);
eventSchema.index(
  { orderId: 1, occurredAt: 1, eventId: 1 },
  { name: 'capacity_allocation_event_order' },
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
]) {
  eventSchema.pre(operation, function prohibitCapacityEventMutation() {
    throw new Error('Capacity allocation events are append-only.');
  });
}
eventSchema.pre('bulkWrite', function prohibitCapacityEventBulkMutation(operations) {
  if ((operations ?? []).length) throw new Error('Capacity allocation events are append-only.');
});
eventSchema.pre('validate', function validateEventBson() {
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('eventId', 'Capacity event exceeds the supported BSON size.');
});

export const CapacityAllocation =
  mongoose.models.CapacityAllocation ?? mongoose.model('CapacityAllocation', allocationSchema);
export const CapacityAllocationEvent =
  mongoose.models.CapacityAllocationEvent ?? mongoose.model('CapacityAllocationEvent', eventSchema);
export default CapacityAllocation;
