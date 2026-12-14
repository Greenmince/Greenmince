import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { CAPACITY_LIMITS } from '../constants/catalog.constants.js';
import { isBusinessDate } from '../utils/scheduling/businessTime.js';

const schema = new mongoose.Schema(
  {
    limitId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: /^[0-9a-f-]{36}$/iu,
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: 'Product',
    },
    variantId: {
      type: String,
      required: true,
      immutable: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    },
    deliveryDate: {
      type: String,
      required: true,
      immutable: true,
      match: /^\d{4}-\d{2}-\d{2}$/u,
      validate: isBusinessDate,
    },
    maxQuantity: {
      type: Number,
      required: true,
      min: 1,
      max: CAPACITY_LIMITS.quantity,
      validate: Number.isSafeInteger,
    },
    state: { type: String, enum: ['enabled', 'disabled'], default: 'enabled', required: true },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  {
    collection: 'variantCapacityLimits',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
  },
);
schema.index(
  { productId: 1, variantId: 1, deliveryDate: 1 },
  { unique: true, name: 'capacity_variant_date_unique' },
);
schema.index({ deliveryDate: 1, state: 1, productId: 1 }, { name: 'capacity_date_state_lookup' });
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
])
  schema.pre(operation, function blockUpdate() {
    throw new Error('Capacity configuration mutations require validated document saves.');
  });
for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete'])
  schema.pre(operation, function blockDelete() {
    throw new Error('Capacity configuration is retained and disabled, not deleted.');
  });
export default mongoose.models.VariantCapacityLimit ??
  mongoose.model('VariantCapacityLimit', schema);
