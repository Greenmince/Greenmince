import mongoose from 'mongoose';
import {
  CATALOG_LIMITS,
  CATALOG_STATUS,
  DELIVERY_SLOTS,
  DIETARY_CLASSIFICATIONS,
  ORDERING_POLICIES,
  PRODUCT_TYPES,
  VARIANT_UNITS,
} from '../constants/catalog.constants.js';
import { normalizeCatalogName, parseExactBaseQuantity } from '../utils/catalog/catalogRules.js';
import { addBusinessDays, isBusinessDate } from '../utils/scheduling/businessTime.js';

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

const compositionSchema = new mongoose.Schema(
  {
    ingredientId: { type: mongoose.Schema.Types.ObjectId, ref: 'Ingredient', required: true },
    quantityBaseUnits: {
      type: Number,
      required: true,
      min: 1,
      max: CATALOG_LIMITS.massBaseUnits,
      validate: Number.isSafeInteger,
    },
  },
  { _id: false, strict: 'throw' },
);

const variantSchema = new mongoose.Schema(
  {
    id: {
      type: String,
      required: true,
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: CATALOG_LIMITS.variantName,
    },
    sku: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: CATALOG_LIMITS.sku,
      default: undefined,
    },
    quantity: {
      amount: { type: String, required: true, maxlength: 24, match: /^(?:0|[1-9]\d*)(?:\.\d+)?$/ },
      unit: { type: String, enum: VARIANT_UNITS, required: true },
      baseQuantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
      baseUnit: { type: String, enum: ['mg', 'uL', 'each', 'serving'], required: true },
    },
    pricePaise: {
      type: Number,
      required: true,
      min: 1,
      max: CATALOG_LIMITS.pricePaise,
      validate: Number.isSafeInteger,
    },
    status: {
      type: String,
      enum: Object.values(CATALOG_STATUS),
      required: true,
      default: CATALOG_STATUS.INACTIVE,
    },
    archivedAt: { type: Date, default: null },
    orderAcceptanceEnabled: { type: Boolean, default: true },
    orderClosureReason: { type: String, trim: true, maxlength: 240 },
    displayOrder: {
      type: Number,
      min: 0,
      max: CATALOG_LIMITS.displayOrder,
      validate: Number.isSafeInteger,
      default: 0,
    },
    composition: {
      type: [compositionSchema],
      default: [],
      validate: (rows) => rows.length <= CATALOG_LIMITS.compositionRowsPerVariant,
    },
  },
  { _id: false, strict: 'throw' },
);

const allergenSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ['unknown', 'declared'], default: 'unknown', required: true },
    items: {
      type: [{ type: String, trim: true, minlength: 1, maxlength: CATALOG_LIMITS.allergenItem }],
      default: [],
      validate: (items) =>
        items.length <= CATALOG_LIMITS.allergens &&
        new Set(items.map((item) => item.toLowerCase())).size === items.length,
    },
  },
  { _id: false, strict: 'throw' },
);

const seasonalAvailabilitySchema = new mongoose.Schema(
  {
    startDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/u,
      validate: isBusinessDate,
    },
    endDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/u,
      validate: isBusinessDate,
    },
  },
  { _id: false, strict: 'throw' },
);

allergenSchema.pre('validate', function validateAllergenDeclaration() {
  if (this.status === 'unknown' && this.items.length > 0) {
    this.invalidate('items', 'Unknown allergen declarations cannot list allergen items.');
  }
});

const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: CATALOG_LIMITS.productName,
    },
    normalizedName: { type: String, required: true, maxlength: CATALOG_LIMITS.productName },
    slug: {
      type: String,
      required: true,
      unique: true,
      immutable: true,
      maxlength: CATALOG_LIMITS.slug,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
    type: { type: String, enum: PRODUCT_TYPES, required: true },
    shortDescription: {
      type: String,
      trim: true,
      maxlength: CATALOG_LIMITS.shortDescription,
      default: '',
    },
    description: { type: String, trim: true, maxlength: CATALOG_LIMITS.description, default: '' },
    images: {
      type: [imageSchema],
      default: [],
      validate: (items) => items.length <= CATALOG_LIMITS.productImages,
    },
    dietaryClassification: {
      type: String,
      enum: DIETARY_CLASSIFICATIONS,
      default: 'unknown',
      required: true,
    },
    orderingPolicy: { type: String, enum: ORDERING_POLICIES, default: 'regular', required: true },
    allowedDeliverySlots: {
      type: [{ type: String, enum: DELIVERY_SLOTS }],
      default: () => [...DELIVERY_SLOTS],
      validate: (slots) => slots.length > 0 && new Set(slots).size === slots.length,
    },
    promotionalCategoryIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Category' }],
      default: [],
      validate: (ids) =>
        ids.length <= CATALOG_LIMITS.promotionalCategoriesPerProduct &&
        new Set(ids.map(String)).size === ids.length,
    },
    merchandisingTags: {
      type: [
        { type: String, trim: true, lowercase: true, maxlength: CATALOG_LIMITS.merchandisingTag },
      ],
      default: [],
      validate: (tags) =>
        tags.length <= CATALOG_LIMITS.merchandisingTagsPerProduct &&
        new Set(tags).size === tags.length,
    },
    specialItem: { type: Boolean, default: false, required: true },
    seasonalAvailability: { type: seasonalAvailabilitySchema, default: undefined },
    featured: { type: Boolean, default: false },
    promotionalLabel: {
      type: String,
      trim: true,
      maxlength: CATALOG_LIMITS.promotionalLabel,
      default: '',
    },
    allergenInformation: {
      type: allergenSchema,
      default: () => ({ status: 'unknown', items: [] }),
    },
    storageInstructions: {
      type: String,
      trim: true,
      maxlength: CATALOG_LIMITS.instruction,
      default: '',
    },
    preparationInstructions: {
      type: String,
      trim: true,
      maxlength: CATALOG_LIMITS.instruction,
      default: '',
    },
    consumptionInstructions: {
      type: String,
      trim: true,
      maxlength: CATALOG_LIMITS.instruction,
      default: '',
    },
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
    orderAcceptanceEnabled: { type: Boolean, default: true },
    orderClosureReason: { type: String, trim: true, maxlength: 240 },
    variants: {
      type: [variantSchema],
      default: [],
      validate: (items) => items.length <= CATALOG_LIMITS.variantsPerProduct,
    },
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
  { collection: 'products', timestamps: true, strict: 'throw', optimisticConcurrency: true },
);

productSchema.index(
  { normalizedName: 1 },
  {
    unique: true,
    partialFilterExpression: { archivedAt: null },
    name: 'products_live_name_unique',
  },
);
productSchema.index(
  { categoryId: 1, status: 1, archivedAt: 1, displayOrder: 1, _id: 1 },
  { name: 'products_category_order' },
);
productSchema.index(
  { type: 1, status: 1, archivedAt: 1, displayOrder: 1, _id: 1 },
  { name: 'products_type_order' },
);
productSchema.index(
  { status: 1, archivedAt: 1, displayOrder: 1, _id: 1 },
  { name: 'products_status_order' },
);

productSchema.pre('validate', function validateProductInvariants() {
  if (this.name) this.normalizedName = normalizeCatalogName(this.name);
  const validateClosure = (scope, path) => {
    if (
      scope.orderAcceptanceEnabled === false &&
      (scope.orderClosureReason?.trim().length ?? 0) < 3
    ) {
      this.invalidate(
        `${path}orderClosureReason`,
        'A reason is required while ordering is closed.',
      );
    }
    if (scope.orderAcceptanceEnabled !== false && scope.orderClosureReason) {
      this.invalidate(
        `${path}orderClosureReason`,
        'A closure reason is only valid while ordering is closed.',
      );
    }
  };
  validateClosure(this, '');
  if (this.seasonalAvailability) {
    const { startDate, endDate } = this.seasonalAvailability;
    if (startDate > endDate || endDate > addBusinessDays(startDate, 89)) {
      this.invalidate(
        'seasonalAvailability',
        'Seasonal availability must be an inclusive range of 1 to 90 dates.',
      );
    }
  }
  const requiredSlots = {
    breakfast: ['morning'],
    lunch: ['noon'],
    dinner: ['evening'],
  }[this.orderingPolicy];
  if (
    requiredSlots &&
    (this.allowedDeliverySlots.length !== 1 || this.allowedDeliverySlots[0] !== requiredSlots[0])
  ) {
    this.invalidate(
      'allowedDeliverySlots',
      `${this.orderingPolicy} requires its single matching slot.`,
    );
  }

  const variantIds = new Set();
  const skus = new Set();
  for (const [variantIndex, variant] of this.variants.entries()) {
    validateClosure(variant, `variants.${variantIndex}.`);
    if (variantIds.has(variant.id))
      this.invalidate('variants', 'Variant identifiers must be unique within a product.');
    variantIds.add(variant.id);

    if (variant.sku) {
      const normalizedSku = variant.sku.trim().toUpperCase();
      if (skus.has(normalizedSku))
        this.invalidate('variants', 'Variant SKUs must be unique within a product.');
      skus.add(normalizedSku);
    }

    const parsed = parseExactBaseQuantity(variant.quantity?.amount, variant.quantity?.unit);
    if (
      !parsed ||
      parsed.baseQuantity !== variant.quantity?.baseQuantity ||
      parsed.baseUnit !== variant.quantity?.baseUnit
    ) {
      this.invalidate(
        'variants',
        'Variant quantity must match its exact canonical representation.',
      );
    }

    const ingredientIds = new Set();
    for (const row of variant.composition) {
      const ingredientId = String(row.ingredientId);
      if (ingredientIds.has(ingredientId)) {
        this.invalidate(
          'variants',
          'Ingredient references must be unique within a variant composition.',
        );
      }
      ingredientIds.add(ingredientId);
    }

    if (variant.archivedAt && variant.status !== CATALOG_STATUS.INACTIVE) {
      this.invalidate('variants', 'Archived variants must be inactive.');
    }
    if (
      variant.status === CATALOG_STATUS.ACTIVE &&
      !variant.archivedAt &&
      variant.composition.length === 0
    ) {
      this.invalidate('variants', 'Active variants require ingredient composition.');
    }
  }

  if (this.archivedAt && this.status !== CATALOG_STATUS.INACTIVE) {
    this.invalidate('status', 'Archived products must be inactive.');
  }
  if (this.status === CATALOG_STATUS.ACTIVE) {
    const hasSellableVariant = this.variants.some(
      (variant) =>
        variant.status === CATALOG_STATUS.ACTIVE &&
        !variant.archivedAt &&
        variant.composition.length > 0,
    );
    if (!hasSellableVariant)
      this.invalidate('variants', 'Active products require an active composed variant.');
  }
});

productSchema.pre('save', function protectProductSlug() {
  if (!this.isNew && this.isModified('slug')) throw new Error('Product slug is immutable.');
});

for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
]) {
  productSchema.pre(operation, function requireValidatedProductDocumentMutation() {
    const update = this.getUpdate();
    const options = this.getOptions();
    const filterKeys = Object.keys(this.getQuery() ?? {});
    const inc = update?.$inc;
    const allowedFilterKeys = ['_id', '__v', 'referenceFence', 'status', 'archivedAt'];
    const isReferenceFenceOnly =
      options.catalogReferenceFence === true &&
      Boolean(options.session) &&
      Object.keys(update ?? {}).length === 1 &&
      Object.keys(inc ?? {}).length === 1 &&
      inc.referenceFence === 1 &&
      filterKeys.length === allowedFilterKeys.length &&
      filterKeys.every((key) => allowedFilterKeys.includes(key)) &&
      Object.hasOwn(this.getQuery() ?? {}, '_id') &&
      Object.hasOwn(this.getQuery() ?? {}, '__v') &&
      Object.hasOwn(this.getQuery() ?? {}, 'referenceFence');
    if (isReferenceFenceOnly) return;
    throw new Error(
      'Product mutations must use validated document saves with optimistic concurrency.',
    );
  });
}

for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  productSchema.pre(operation, function prohibitProductDeletion() {
    throw new Error('Products are soft archived and cannot be physically deleted.');
  });
}
productSchema.pre(
  'deleteOne',
  { document: true, query: false },
  function prohibitProductDocumentDeletion() {
    throw new Error('Products are soft archived and cannot be physically deleted.');
  },
);

export const Product = mongoose.models.Product ?? mongoose.model('Product', productSchema);
export default Product;
