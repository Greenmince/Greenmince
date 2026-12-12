import mongoose from 'mongoose';
import {
  CANONICAL_UNIT_BY_DIMENSION,
  CATALOG_LIMITS,
  CATALOG_STATUS,
  INGREDIENT_DIMENSIONS,
} from '../constants/catalog.constants.js';
import { normalizeCatalogName } from '../utils/catalog/catalogRules.js';

const ingredientSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: CATALOG_LIMITS.ingredientName,
    },
    normalizedName: { type: String, required: true, maxlength: CATALOG_LIMITS.ingredientName },
    description: { type: String, trim: true, maxlength: CATALOG_LIMITS.description, default: '' },
    dimension: { type: String, enum: INGREDIENT_DIMENSIONS, required: true },
    baseUnit: { type: String, enum: ['mg', 'uL', 'each'], required: true },
    hasBeenReferenced: { type: Boolean, default: false, select: false },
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
  { collection: 'ingredients', timestamps: true, strict: 'throw', optimisticConcurrency: true },
);

ingredientSchema.index(
  { normalizedName: 1 },
  {
    unique: true,
    partialFilterExpression: { archivedAt: null },
    name: 'ingredients_live_name_unique',
  },
);
ingredientSchema.index(
  { status: 1, archivedAt: 1, normalizedName: 1 },
  { name: 'ingredients_admin_filter' },
);

ingredientSchema.pre('validate', function normalizeIngredient() {
  if (this.name) this.normalizedName = normalizeCatalogName(this.name);
  if (this.dimension && this.baseUnit !== CANONICAL_UNIT_BY_DIMENSION[this.dimension]) {
    this.invalidate('baseUnit', 'Base unit must match the ingredient measurement dimension.');
  }
});

ingredientSchema.pre('save', function protectReferencedDimension() {
  if (this.isNew) return;
  const changedIdentity = this.isModified('dimension') || this.isModified('baseUnit');
  const clearedUsageMarker = this.isModified('hasBeenReferenced') && !this.hasBeenReferenced;
  if (!changedIdentity && !clearedUsageMarker) return;
  return Ingredient.findById(this._id)
    .select('+hasBeenReferenced')
    .session(this.$session())
    .then((existing) => {
      if (existing?.hasBeenReferenced && (changedIdentity || clearedUsageMarker)) {
        throw new Error(
          'Referenced ingredient measurement dimension and usage marker are immutable.',
        );
      }
    });
});

for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
]) {
  ingredientSchema.pre(operation, async function protectReferencedDimensionQuery() {
    const update = this.getUpdate();
    if (Array.isArray(update)) throw new Error('Ingredient update pipelines are prohibited.');
    const values = [
      update,
      ...Object.values(update ?? {}).filter((value) => value && typeof value === 'object'),
    ];
    const changesDimension =
      values.some(
        (value) => Object.hasOwn(value, 'dimension') || Object.hasOwn(value, 'baseUnit'),
      ) ||
      Object.entries(update ?? {}).some(
        ([operator, value]) =>
          operator === '$rename' &&
          Object.values(value ?? {}).some((path) => ['dimension', 'baseUnit'].includes(path)),
      );
    const clearsUsageMarker =
      values.some(
        (value) => Object.hasOwn(value, 'hasBeenReferenced') && value.hasBeenReferenced !== true,
      ) || Object.hasOwn(update ?? {}, 'hasBeenReferenced');
    if (!changesDimension && !clearsUsageMarker) return;
    if (operation === 'updateMany')
      throw new Error('Bulk ingredient measurement mutations are prohibited.');
    const existing = await this.model
      .findOne(this.getQuery())
      .select('+hasBeenReferenced')
      .session(this.getOptions().session);
    if (existing?.hasBeenReferenced) {
      throw new Error(
        'Referenced ingredient measurement dimension and usage marker are immutable.',
      );
    }
  });
}

for (const operation of ['replaceOne', 'findOneAndReplace']) {
  ingredientSchema.pre(operation, function prohibitIngredientReplacement() {
    throw new Error('Ingredient replacement is prohibited; use validated allowlisted updates.');
  });
}

for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  ingredientSchema.pre(operation, function prohibitIngredientDeletion() {
    throw new Error('Ingredients are soft archived and cannot be physically deleted.');
  });
}
ingredientSchema.pre(
  'deleteOne',
  { document: true, query: false },
  function prohibitIngredientDocumentDeletion() {
    throw new Error('Ingredients are soft archived and cannot be physically deleted.');
  },
);

export const Ingredient =
  mongoose.models.Ingredient ?? mongoose.model('Ingredient', ingredientSchema);
export default Ingredient;
