import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { COMBO_LIMITS } from '../constants/catalog.constants.js';

const componentSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'Product' },
    variantId: {
      type: String,
      required: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      max: COMBO_LIMITS.componentQuantity,
      validate: Number.isSafeInteger,
    },
  },
  { _id: false, strict: 'throw' },
);

const schema = new mongoose.Schema(
  {
    comboId: {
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
      maxlength: 120,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/u,
    },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: COMBO_LIMITS.name },
    description: { type: String, trim: true, maxlength: COMBO_LIMITS.description, default: '' },
    pricePaise: {
      type: Number,
      required: true,
      min: 1,
      max: COMBO_LIMITS.pricePaise,
      validate: Number.isSafeInteger,
    },
    components: {
      type: [componentSchema],
      required: true,
      default: [],
      validate: (rows) =>
        rows.length <= COMBO_LIMITS.components &&
        rows.reduce((n, row) => n + row.quantity, 0) <= COMBO_LIMITS.totalQuantity,
    },
    presentationStyle: {
      type: String,
      enum: ['default', 'festive', 'seasonal', 'celebration'],
      default: 'default',
    },
    displayOrder: {
      type: Number,
      min: 0,
      max: COMBO_LIMITS.displayOrder,
      validate: Number.isSafeInteger,
      default: 0,
    },
    status: {
      type: String,
      enum: ['draft', 'active', 'archived'],
      required: true,
      default: 'draft',
    },
    available: { type: Boolean, required: true, default: true },
    archivedAt: { type: Date, default: null },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { collection: 'comboOffers', timestamps: true, strict: 'throw', optimisticConcurrency: true },
);
schema.index(
  { slug: 1 },
  {
    unique: true,
    partialFilterExpression: { archivedAt: null },
    name: 'combo_offer_live_slug_unique',
  },
);
schema.index({ status: 1, displayOrder: 1, _id: 1 }, { name: 'combo_offer_public_order' });
schema.index(
  { 'components.productId': 1, 'components.variantId': 1 },
  { name: 'combo_offer_component_reference' },
);
schema.pre('validate', function validateCombo() {
  const identities = (this.components ?? []).map((row) => `${row.productId}:${row.variantId}`);
  if (new Set(identities).size !== identities.length)
    this.invalidate('components', 'Combo components must be distinct.');
  if (this.status === 'active' && identities.length < 2)
    this.invalidate('components', 'Active combos require at least two components.');
  if (this.status === 'archived' && this.available)
    this.invalidate('available', 'Archived combos cannot be available.');
  if (this.status === 'archived' && !this.archivedAt) this.archivedAt = new Date();
  if (this.status !== 'archived' && this.archivedAt)
    this.invalidate('status', 'Archived combos cannot be reactivated.');
});
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
])
  schema.pre(operation, function blockUpdate() {
    throw new Error('Combo mutations require validated document saves.');
  });
for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete'])
  schema.pre(operation, function blockDelete() {
    throw new Error('Combo offers are archived, not deleted.');
  });
export default mongoose.models.ComboOffer ?? mongoose.model('ComboOffer', schema);
