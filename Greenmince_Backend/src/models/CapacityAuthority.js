import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: 'Product',
    },
    variantId: { type: String, required: true, immutable: true, maxlength: 36 },
    deliveryDate: { type: String, required: true, immutable: true, match: /^\d{4}-\d{2}-\d{2}$/u },
    limitConfigured: { type: Boolean, required: true, default: false },
    limitEnabled: { type: Boolean, required: true, default: false },
    maxQuantity: {
      type: Number,
      default: null,
      validate: (value) => value === null || (Number.isSafeInteger(value) && value >= 1),
    },
    reservedQuantity: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
      validate: Number.isSafeInteger,
    },
    consumedQuantity: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
      validate: Number.isSafeInteger,
    },
    committedQuantity: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
      validate: Number.isSafeInteger,
    },
  },
  {
    collection: 'capacityAuthorities',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
  },
);

schema.index(
  { productId: 1, variantId: 1, deliveryDate: 1 },
  { unique: true, name: 'capacity_authority_variant_date_unique' },
);
schema.index(
  { deliveryDate: 1, limitEnabled: 1, productId: 1, variantId: 1 },
  { name: 'capacity_authority_date_monitor' },
);
schema.pre('validate', function validateBalance() {
  if (this.limitConfigured !== (this.maxQuantity !== null))
    this.invalidate('maxQuantity', 'Capacity limit configuration is inconsistent.');
  if (!this.limitConfigured && this.limitEnabled)
    this.invalidate('limitEnabled', 'Unconfigured capacity cannot be enabled.');
  if (this.committedQuantity > this.consumedQuantity)
    this.invalidate('committedQuantity', 'Committed quantity is a subset of consumed demand.');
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
]) {
  schema.pre(operation, function requireTransactionalCapacityMutation() {
    if (!this.getOptions().session?.inTransaction())
      throw new Error('Capacity authority changes require a MongoDB transaction.');
  });
}

export const CapacityAuthority =
  mongoose.models.CapacityAuthority ?? mongoose.model('CapacityAuthority', schema);
export default CapacityAuthority;
