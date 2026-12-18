import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  addBusinessDays,
  getBusinessWeekday,
  isBusinessDate,
} from '../utils/scheduling/businessTime.js';

export const CART_MAX_LINES = 100;
export const CART_MAX_LINE_DATA_BYTES = 8 * 1024 * 1024;
export const CART_MAX_BSON_BYTES = 12 * 1024 * 1024;

const commercialSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, maxlength: 120 },
    variantName: { type: String, required: true, maxlength: 80 },
    pricePaise: {
      type: Number,
      required: true,
      min: 1,
      max: 100_000_000,
      validate: Number.isSafeInteger,
    },
    quantityAmount: {
      type: Number,
      required: true,
      min: Number.MIN_VALUE,
      max: 1_000_000,
      validate: Number.isFinite,
    },
    quantityUnit: { type: String, required: true, maxlength: 16 },
    dietaryClassification: {
      type: String,
      enum: ['unknown', 'vegetarian', 'non_vegetarian', 'egg', 'vegan', 'unspecified'],
      required: true,
    },
    ingredients: {
      type: [String],
      default: [],
      validate: (rows) => rows.length <= 50 && rows.every((row) => row.length <= 100),
    },
    allergenStatus: { type: String, enum: ['known', 'unknown'], required: true },
    allergens: {
      type: [String],
      default: [],
      validate: (rows) => rows.length <= 30 && rows.every((row) => row.length <= 80),
    },
    revision: { type: String, required: true, maxlength: 80 },
    materialRevision: { type: String, maxlength: 80 },
  },
  { _id: false, strict: 'throw' },
);

const lineSchema = new mongoose.Schema(
  {
    lineId: { type: String, required: true, default: randomUUID, match: /^[0-9a-f-]{36}$/iu },
    type: { type: String, enum: ['daily', 'weekly', 'combo'], required: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    variantId: { type: String, maxlength: 36 },
    packageId: { type: String, maxlength: 36 },
    mealPeriod: { type: String, enum: ['breakfast', 'lunch', 'dinner'] },
    comboId: { type: String, maxlength: 36 },
    deliveryDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/u },
    deliveryWeek: { type: String, match: /^\d{4}-\d{2}-\d{2}$/u },
    slot: { type: String, enum: ['morning', 'noon', 'evening'] },
    quantity: { type: Number, required: true, min: 1, max: 100, validate: Number.isSafeInteger },
    selections: {
      type: [
        new mongoose.Schema(
          {
            deliveryDate: { type: String, required: true },
            productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
            variantId: { type: String, required: true },
            commercial: { type: commercialSchema, required: true },
          },
          { _id: false, strict: 'throw' },
        ),
      ],
      default: [],
      validate: (rows) => rows.length <= 5,
    },
    components: {
      type: [
        new mongoose.Schema(
          {
            productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
            variantId: { type: String, required: true },
            quantity: {
              type: Number,
              required: true,
              min: 1,
              max: 100,
              validate: Number.isSafeInteger,
            },
            name: { type: String, required: true, maxlength: 120 },
            variantName: { type: String, required: true, maxlength: 80 },
            commercial: { type: commercialSchema, required: true },
          },
          { _id: false, strict: 'throw' },
        ),
      ],
      default: [],
      validate: (rows) => rows.length <= 20,
    },
    commercial: { type: commercialSchema, required: true },
    commercialHistory: {
      type: [
        new mongoose.Schema(
          {
            commercial: { type: commercialSchema, required: true },
            quantity: {
              type: Number,
              required: true,
              min: 1,
              max: 100,
              validate: Number.isSafeInteger,
            },
            selections: {
              type: [
                new mongoose.Schema(
                  {
                    deliveryDate: { type: String, required: true },
                    productId: {
                      type: mongoose.Schema.Types.ObjectId,
                      ref: 'Product',
                      required: true,
                    },
                    variantId: { type: String, required: true },
                    commercial: { type: commercialSchema, required: true },
                  },
                  { _id: false, strict: 'throw' },
                ),
              ],
              default: [],
              validate: (rows) => rows.length <= 5,
            },
            components: {
              type: [
                new mongoose.Schema(
                  {
                    productId: {
                      type: mongoose.Schema.Types.ObjectId,
                      ref: 'Product',
                      required: true,
                    },
                    variantId: { type: String, required: true },
                    quantity: {
                      type: Number,
                      required: true,
                      min: 1,
                      max: 100,
                      validate: Number.isSafeInteger,
                    },
                    name: { type: String, required: true, maxlength: 120 },
                    variantName: { type: String, required: true, maxlength: 80 },
                    commercial: { type: commercialSchema, required: true },
                  },
                  { _id: false, strict: 'throw' },
                ),
              ],
              default: [],
              validate: (rows) => rows.length <= 20,
            },
          },
          { _id: false, strict: 'throw' },
        ),
      ],
      default: [],
      validate: (rows) => rows.length <= 8,
    },
    acknowledgedAt: { type: Date, required: true },
    issues: { type: [String], default: [], validate: (rows) => rows.length <= 10 },
  },
  { _id: false, strict: 'throw' },
);
lineSchema.pre('validate', function validateTypeFields() {
  const historicalQuantity = this.commercialHistory.reduce(
    (total, item) => total + item.quantity,
    0,
  );
  const dailyValid =
    this.type !== 'daily' ||
    (this.productId &&
      this.variantId &&
      this.deliveryDate &&
      this.slot &&
      this.selections.length === 0 &&
      this.components.length === 0 &&
      !this.packageId &&
      !this.comboId &&
      !this.deliveryWeek &&
      !this.mealPeriod);
  let weeklyDatesValid = false;
  if (
    this.type === 'weekly' &&
    isBusinessDate(this.deliveryWeek) &&
    getBusinessWeekday(this.deliveryWeek) === 1
  ) {
    const expected = Array.from({ length: 5 }, (_, index) =>
      addBusinessDays(this.deliveryWeek, index),
    );
    weeklyDatesValid =
      this.selections.length === 5 &&
      this.selections
        .map((item) => item.deliveryDate)
        .sort()
        .join(',') === expected.join(',');
  }
  const weeklyValid =
    this.type !== 'weekly' ||
    (this.packageId &&
      this.mealPeriod &&
      this.deliveryWeek &&
      weeklyDatesValid &&
      this.components.length === 0 &&
      !this.slot &&
      !this.deliveryDate &&
      !this.productId &&
      !this.variantId &&
      this.quantity <= 10 &&
      !this.comboId);
  const comboValid =
    this.type !== 'combo' ||
    (this.comboId &&
      this.deliveryDate &&
      this.slot &&
      this.components.length > 0 &&
      this.selections.length === 0 &&
      !this.deliveryWeek &&
      !this.packageId &&
      !this.mealPeriod &&
      !this.productId &&
      !this.variantId &&
      this.quantity <= 10);
  if (!dailyValid || !weeklyValid || !comboValid || historicalQuantity > this.quantity)
    this.invalidate('type', 'Cart line fields do not match its offering type.');
});

const requestSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, maxlength: 100 },
    fingerprint: { type: String, required: true, maxlength: 64 },
    resultLineId: { type: String, required: true, maxlength: 36 },
    version: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    createdAt: { type: Date, required: true },
  },
  { _id: false, strict: 'throw' },
);

const deliveryGroupSchema = new mongoose.Schema(
  {
    groupKey: { type: String, required: true, maxlength: 100 },
    deliveryDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/u },
    slot: { type: String, required: true, enum: ['morning', 'noon', 'evening'] },
    feePaise: {
      type: Number,
      required: true,
      min: 0,
      max: 10_000_000,
      validate: Number.isSafeInteger,
    },
  },
  { _id: false, strict: 'throw' },
);

const deliveryVerificationSchema = new mongoose.Schema(
  {
    addressId: { type: String, required: true, maxlength: 36 },
    addressBookVersion: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    addressRevision: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    configurationVersion: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    configurationRevision: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    groupSignature: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    feePaisePerGroup: {
      type: Number,
      required: true,
      min: 0,
      max: 10_000_000,
      validate: Number.isSafeInteger,
    },
    totalFeePaise: {
      type: Number,
      required: true,
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      validate: Number.isSafeInteger,
    },
    revision: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    verifiedAt: { type: Date, required: true },
  },
  { _id: false, strict: 'throw' },
);

const deliveryAcknowledgmentSchema = new mongoose.Schema(
  {
    addressId: { type: String, required: true, maxlength: 36 },
    addressBookVersion: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    addressRevision: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    configurationVersion: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    configurationRevision: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    groupSignature: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    groups: { type: [deliveryGroupSchema], required: true, validate: (rows) => rows.length <= 500 },
    totalFeePaise: {
      type: Number,
      required: true,
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      validate: Number.isSafeInteger,
    },
    revision: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
    acknowledgedAt: { type: Date, required: true },
  },
  { _id: false, strict: 'throw' },
);

const purchaseProtectionSchema = new mongoose.Schema(
  {
    orderId: { type: String, required: true, match: /^[0-9a-f-]{36}$/iu },
    cartId: { type: String, required: true, match: /^[0-9a-f-]{36}$/iu },
    originalVersion: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    lines: {
      type: [
        new mongoose.Schema(
          {
            lineId: { type: String, required: true, match: /^[0-9a-f-]{36}$/iu },
            quantity: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
            digest: { type: String, required: true, match: /^[a-f0-9]{64}$/u },
          },
          { _id: false, strict: 'throw' },
        ),
      ],
      required: true,
      validate: (rows) => rows.length > 0 && rows.length <= CART_MAX_LINES,
    },
    protectedAt: { type: Date, required: true },
  },
  { _id: false, strict: 'throw' },
);

const schema = new mongoose.Schema(
  {
    cartId: { type: String, required: true, immutable: true, unique: true, default: randomUUID },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: 'User',
    },
    lines: {
      type: [lineSchema],
      default: [],
      validate: (rows) =>
        rows.length <= CART_MAX_LINES &&
        new Set(rows.map((row) => row.lineId)).size === rows.length,
    },
    requests: { type: [requestSchema], default: [], validate: (rows) => rows.length <= 32 },
    expiresAt: { type: Date, required: true },
    selectedAddressId: { type: String, default: null, maxlength: 36 },
    addressSelectionMode: {
      type: String,
      enum: ['automatic', 'explicit', 'cleared'],
      default: 'automatic',
    },
    deliveryVerification: { type: deliveryVerificationSchema, default: null },
    deliveryChargeAcknowledgment: { type: deliveryAcknowledgmentSchema, default: null },
    purchaseProtection: { type: purchaseProtectionSchema, default: null },
  },
  {
    collection: 'carts',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
    minimize: false,
  },
);
schema.index({ customerId: 1 }, { unique: true, name: 'cart_customer_unique' });
schema.index(
  { expiresAt: 1 },
  {
    expireAfterSeconds: 0,
    partialFilterExpression: { purchaseProtection: null },
    name: 'cart_inactivity_ttl',
  },
);
schema.pre('validate', function validateCartBounds() {
  if (this.lines.length > CART_MAX_LINES || this.requests.length > 32)
    this.invalidate('lines', 'Cart bounds exceeded.');
  if (Buffer.byteLength(JSON.stringify(this.lines), 'utf8') > CART_MAX_LINE_DATA_BYTES)
    this.invalidate('lines', 'Cart contents exceed the supported size.');
  if ((this.deliveryChargeAcknowledgment?.groups?.length ?? 0) > 500)
    this.invalidate('deliveryChargeAcknowledgment', 'Too many delivery groups.');
  if (mongoose.mongo.BSON.calculateObjectSize(this.toObject()) > CART_MAX_BSON_BYTES)
    this.invalidate('lines', 'Cart document exceeds the safe BSON headroom limit.');
});
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
]) {
  schema.pre(operation, function blockUnversionedCartMutation() {
    throw new Error('Cart mutations require validated document saves with optimistic concurrency.');
  });
}
export default mongoose.models.Cart ?? mongoose.model('Cart', schema);
