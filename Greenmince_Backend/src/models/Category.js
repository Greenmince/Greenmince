import mongoose from 'mongoose';
import { CATALOG_LIMITS, CATALOG_STATUS } from '../constants/catalog.constants.js';
import { normalizeCatalogName } from '../utils/catalog/catalogRules.js';

const imageSchema = new mongoose.Schema(
  {
    assetId: { type: String, trim: true, maxlength: CATALOG_LIMITS.imageAssetId },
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

categorySchema.pre('validate', function normalizeCategory() {
  if (this.name) this.normalizedName = normalizeCatalogName(this.name);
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
