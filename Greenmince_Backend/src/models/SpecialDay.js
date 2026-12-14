import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';

const offeringSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, required: true },
    variantIds: {
      type: [{ type: String, match: /^[0-9a-f-]{36}$/iu }],
      required: true,
      validate: (v) => v.length >= 1 && v.length <= 50,
    },
    displayOrder: { type: Number, min: 0, max: 1000, default: 0, validate: Number.isSafeInteger },
  },
  { _id: false, strict: 'throw' },
);
const schema = new mongoose.Schema(
  {
    specialDayId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: /^[0-9a-f-]{36}$/iu,
    },
    slug: {
      type: String,
      required: true,
      immutable: true,
      lowercase: true,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      maxlength: 120,
    },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    description: { type: String, trim: true, maxlength: 2000, default: '' },
    banner: {
      assetId: { type: String, match: /^[A-Za-z0-9_-]{1,128}$/ },
      alt: { type: String, trim: true, maxlength: 200 },
    },
    presentationStyle: {
      type: String,
      enum: ['default', 'festive', 'seasonal', 'celebration'],
      default: 'default',
    },
    visibilityStartAt: { type: Date, required: true },
    visibilityEndAt: { type: Date, required: true },
    deliveryDates: {
      type: [{ type: String, match: /^\d{4}-\d{2}-\d{2}$/ }],
      required: true,
      validate: (v) => v.length >= 1 && v.length <= 31 && new Set(v).size === v.length,
    },
    offerings: {
      type: [offeringSchema],
      required: true,
      validate: (v) =>
        v.length <= 100 && v.reduce((n, item) => n + item.variantIds.length, 0) <= 500,
    },
    status: {
      type: String,
      enum: ['draft', 'published', 'archived'],
      default: 'draft',
      required: true,
    },
    available: { type: Boolean, default: true, required: true },
    archivedAt: { type: Date, default: null },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { collection: 'specialDays', timestamps: true, strict: 'throw', optimisticConcurrency: true },
);
schema.index(
  { slug: 1 },
  {
    unique: true,
    partialFilterExpression: { archivedAt: null },
    name: 'special_day_live_slug_unique',
  },
);
schema.index(
  { status: 1, visibilityStartAt: 1, visibilityEndAt: 1 },
  { name: 'special_day_public_visibility' },
);
schema.index({ 'offerings.productId': 1 }, { name: 'special_day_product_reference' });
schema.pre('validate', function validateSpecialDay() {
  if (this.visibilityStartAt >= this.visibilityEndAt)
    this.invalidate('visibilityEndAt', 'Visibility end must follow start.');
  if (this.status === 'archived' && !this.archivedAt) this.archivedAt = new Date();
  if (this.status !== 'archived' && this.archivedAt)
    this.invalidate('status', 'Archived events cannot be reactivated.');
  if (this.status === 'archived' && this.available)
    this.invalidate('available', 'Archived events cannot be available.');
  const keys = (this.offerings ?? []).flatMap((o) =>
    o.variantIds.map((id) => `${o.productId}:${id}`),
  );
  if (new Set(keys).size !== keys.length)
    this.invalidate('offerings', 'Offering identities must be unique.');
});
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
])
  schema.pre(operation, function blockMutation() {
    throw new Error('Special Day changes require validated document saves.');
  });
for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete'])
  schema.pre(operation, function blockDelete() {
    throw new Error('Special Days are archived, not deleted.');
  });
export default mongoose.models.SpecialDay ?? mongoose.model('SpecialDay', schema);
