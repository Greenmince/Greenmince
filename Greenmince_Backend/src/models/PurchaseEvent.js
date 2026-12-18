import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { PURCHASE_EVENT_TYPES, RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';
import { protectCheckoutEventSchema } from '../modules/orders/lifecyclePersistence.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const schema = new mongoose.Schema(
  {
    eventId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    eventKey: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/u },
    orderId: { type: String, required: true, immutable: true, match: uuid, ref: 'Order' },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: 'User',
    },
    eventType: {
      type: String,
      required: true,
      immutable: true,
      enum: PURCHASE_EVENT_TYPES,
    },
    occurredAt: { type: Date, required: true, immutable: true },
    details: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
  },
  { collection: 'purchaseEvents', timestamps: false, strict: 'throw' },
);
protectCheckoutEventSchema(schema, 'PurchaseEvent');
schema.index({ eventKey: 1 }, { unique: true, name: 'purchase_event_key_unique' });
schema.index({ orderId: 1, occurredAt: 1, eventId: 1 }, { name: 'purchase_event_order_timeline' });
schema.pre('validate', function validateBson() {
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('eventId', 'Purchase event exceeds its BSON bound.');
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
  schema.pre(operation, function prohibitMutation() {
    throw new Error('Purchase events are append-only.');
  });
schema.pre('bulkWrite', function prohibitBulkMutation(operations) {
  if ((operations ?? []).length) throw new Error('Purchase events are append-only.');
});

export const PurchaseEvent =
  mongoose.models.PurchaseEvent ?? mongoose.model('PurchaseEvent', schema);
export default PurchaseEvent;
