import mongoose from 'mongoose';
import { MAX_ORDER_LINES, RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';
import {
  consumeLifecycleWrite,
  protectAppendOnlySchema,
  rejectProtectedDocumentWrite,
} from '../modules/orders/lifecyclePersistence.js';
const { Schema } = mongoose;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const positiveSafeInteger = (value) => Number.isSafeInteger(value) && value > 0;
export const PRODUCTS_PER_BUCKET = 16;
export const MAX_SNAPSHOT_PRODUCTS = MAX_ORDER_LINES * 20;
export const MAX_SNAPSHOT_BUCKETS = Math.ceil(MAX_SNAPSHOT_PRODUCTS / PRODUCTS_PER_BUCKET);
export const snapshotRefPattern = /^(?:0|[1-9][0-9]{0,2})\.[a-f0-9]{64}$/u;
const ingredientSchema = new Schema(
  {
    ingredientId: { type: Schema.Types.ObjectId, ref: 'Ingredient', required: true },
    name: { type: String, required: true, maxlength: 100 },
    baseUnit: { type: String, enum: ['mg', 'uL', 'each'], required: true },
    quantityBaseUnits: { type: Number, required: true, validate: positiveSafeInteger },
  },
  { _id: false, strict: 'throw' },
);

export const productSnapshotSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    variantId: { type: String, required: true, match: uuid },
    productName: { type: String, required: true, maxlength: 120 },
    variantName: { type: String, required: true, maxlength: 80 },
    sellingAmount: { type: String, required: true, maxlength: 24 },
    sellingUnit: {
      type: String,
      required: true,
      enum: ['mg', 'g', 'kg', 'uL', 'ml', 'L', 'each', 'serving'],
    },
    sellingBaseQuantity: { type: Number, required: true, validate: positiveSafeInteger },
    sellingBaseUnit: { type: String, required: true, enum: ['mg', 'uL', 'each', 'serving'] },
    dietaryClassification: {
      type: String,
      required: true,
      enum: ['unknown', 'vegetarian', 'non_vegetarian', 'egg', 'vegan'],
    },
    allergenStatus: { type: String, required: true, enum: ['known', 'unknown'] },
    allergens: { type: [{ type: String, maxlength: 80 }], required: true, maxlength: 30 },
    compositionRevision: { type: String, required: true, maxlength: 80 },
    ingredients: { type: [ingredientSchema], required: true, default: [], maxlength: 50 },
  },
  { _id: false, strict: 'throw' },
);

const schema = new Schema(
  {
    orderId: { type: String, required: true, match: uuid, immutable: true },
    customerId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    bucket: {
      type: Number,
      required: true,
      min: 0,
      max: MAX_SNAPSHOT_BUCKETS - 1,
      validate: Number.isSafeInteger,
      immutable: true,
    },
    products: {
      type: [productSnapshotSchema],
      required: true,
      immutable: true,
      validate: (rows) =>
        rows.length > 0 &&
        rows.length <= PRODUCTS_PER_BUCKET &&
        rows.every((p) => p.ingredients.length <= 50 && p.allergens.length <= 30),
    },
  },
  { strict: 'throw', collection: 'purchaseSnapshotBuckets' },
);
schema.index({ orderId: 1, bucket: 1 }, { unique: true, name: 'purchase_snapshot_bucket_unique' });
schema.pre('validate', function checkBound() {
  if (mongoose.mongo.BSON.calculateObjectSize(this.toObject()) > RECOVERY_BSON_MAX_BYTES)
    this.invalidate('products', 'Purchase snapshot bucket exceeds its BSON bound.');
});
protectAppendOnlySchema(schema, 'PurchaseSnapshotBucket');
schema.pre('save', function guardCreation() {
  consumeLifecycleWrite(this, { model: 'PurchaseSnapshotBucket', session: this.$session() });
});
for (const method of [
  'insertMany',
  'bulkWrite',
  'deleteMany',
  'deleteOne',
  'findOneAndDelete',
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
])
  schema.pre(method, function blockUnsafeSnapshotWrite() {
    rejectProtectedDocumentWrite('PurchaseSnapshotBucket', method);
  });
export default mongoose.models.PurchaseSnapshotBucket ??
  mongoose.model('PurchaseSnapshotBucket', schema);
