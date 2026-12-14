import mongoose from 'mongoose';
import {
  CATALOG_LIMITS,
  CATALOG_STATUS,
  CATEGORY_PRESENTATION_STYLES,
} from '../constants/catalog.constants.js';
import { normalizeCatalogName } from '../utils/catalog/catalogRules.js';

const imageSchema = new mongoose.Schema(
  {
    assetId: {
      type: String,
      trim: true,
      maxlength: CATALOG_LIMITS.imageAssetId,
      match: /^[A-Za-z0-9][A-Za-z0-9/_-]*$/,
    },
    altText: { type: String, trim: true, maxlength: CATALOG_LIMITS.imageAltText },
    width: {
      type: Number,
      min: 1,
      max: CATALOG_LIMITS.imageDimension,
      validate: Number.isSafeInteger,
    },
    height: {
      type: Number,
      min: 1,
      max: CATALOG_LIMITS.imageDimension,
      validate: Number.isSafeInteger,
    },
    format: { type: String, trim: true, lowercase: true, maxlength: CATALOG_LIMITS.imageFormat },
  },
  { _id: false, strict: 'throw' },
);

const categorySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: CATALOG_LIMITS.categoryName,
    },
    normalizedName: { type: String, required: true, maxlength: CATALOG_LIMITS.categoryName },
    parentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', default: null },
    slug: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      maxlength: CATALOG_LIMITS.slug,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    },
    description: { type: String, trim: true, maxlength: CATALOG_LIMITS.description, default: '' },
    image: { type: imageSchema, default: undefined },
    presentationStyle: {
      type: String,
      enum: CATEGORY_PRESENTATION_STYLES,
      default: 'regular',
    },
    featured: { type: Boolean, default: false },
    promotionalLabel: {
      type: String,
      trim: true,
      maxlength: CATALOG_LIMITS.promotionalLabel,
      default: '',
    },
    customerVisible: { type: Boolean, default: true },
    orderAcceptanceEnabled: { type: Boolean, default: true },
    orderClosureReason: { type: String, trim: true, maxlength: CATALOG_LIMITS.description },
    displayOrder: {
      type: Number,
      min: 0,
      max: CATALOG_LIMITS.displayOrder,
      validate: Number.isSafeInteger,
      default: 0,
    },
    status: {
      type: String,
      enum: Object.values(CATALOG_STATUS),
      required: true,
      default: CATALOG_STATUS.INACTIVE,
    },
    archivedAt: { type: Date, default: null },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    referenceFence: {
      type: Number,
      min: 0,
      default: 0,
      select: false,
      validate: Number.isSafeInteger,
    },
  },
  { collection: 'categories', timestamps: true, strict: 'throw', optimisticConcurrency: true },
);

categorySchema.index(
  { normalizedName: 1 },
  {
    unique: true,
    partialFilterExpression: { archivedAt: null },
    name: 'categories_live_name_unique',
  },
);
categorySchema.index(
  { status: 1, archivedAt: 1, displayOrder: 1, _id: 1 },
  { name: 'categories_public_order' },
);
categorySchema.index({ parentId: 1, displayOrder: 1, _id: 1 }, { name: 'categories_children' });

categorySchema.pre('validate', function normalizeCategory() {
  if (this.name) this.normalizedName = normalizeCatalogName(this.name);
  if (this.orderAcceptanceEnabled === false && (this.orderClosureReason?.trim().length ?? 0) < 3) {
    this.invalidate(
      'orderClosureReason',
      'A short reason is required when category ordering is closed.',
    );
  }
  if (this.orderAcceptanceEnabled !== false && this.orderClosureReason) {
    this.invalidate('orderClosureReason', 'An order closure reason is only valid while closed.');
  }
});

categorySchema.pre('save', function protectSlug() {
  if (!this.isNew && this.isModified('slug')) throw new Error('Category slug is immutable.');
});

function changesSlug(update) {
  if (!update || Array.isArray(update)) return true;
  if (Object.hasOwn(update, 'slug')) return true;
  return Object.entries(update).some(([operator, value]) => {
    if (!value || typeof value !== 'object') return false;
    if (Object.hasOwn(value, 'slug')) return true;
    return operator === '$rename' && Object.values(value).includes('slug');
  });
}

for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
]) {
  categorySchema.pre(operation, function protectCategorySlug() {
    if (changesSlug(this.getUpdate())) {
      throw new Error('Category slug is immutable.');
    }
  });
}

for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  categorySchema.pre(operation, function prohibitCategoryDeletion() {
    throw new Error('Categories are soft archived and cannot be physically deleted.');
  });
}
categorySchema.pre(
  'deleteOne',
  { document: true, query: false },
  function prohibitCategoryDocumentDeletion() {
    throw new Error('Categories are soft archived and cannot be physically deleted.');
  },
);

export const Category = mongoose.models.Category ?? mongoose.model('Category', categorySchema);
export default Category;
