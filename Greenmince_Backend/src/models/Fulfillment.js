import { snapshotRefPattern } from './PurchaseSnapshotBucket.js';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  FULFILLMENT_BSON_MAX_BYTES,
  FULFILLMENT_STATUSES,
  MAX_FULFILLMENT_ITEMS,
  MAX_FULFILLMENT_SOURCES,
  ORDER_SLOTS,
} from '../constants/order.constants.js';
import { isBusinessDate } from '../utils/scheduling/businessTime.js';
import {
  consumeLifecycleQuery,
  consumeLifecycleWrite,
  rejectProtectedDocumentWrite,
} from '../modules/orders/lifecyclePersistence.js';

const { Schema } = mongoose;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const safeInteger = (value) => Number.isSafeInteger(value) && value >= 0;
const requiredInteger = (value) => Number.isSafeInteger(value) && value > 0;
const stableJson = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item) && !(item instanceof Date)
      ? Object.fromEntries(
          Object.entries(item).sort(([left], [right]) => left.localeCompare(right)),
        )
      : item,
  );

const sourceSchema = new Schema(
  {
    lineId: { type: String, required: true, match: uuid },
    componentId: { type: String, match: uuid },
    offerType: { type: String, required: true, enum: ['daily', 'weekly', 'combo'] },
    units: { type: Number, required: true, validate: requiredInteger },
  },
  { _id: false, strict: 'throw' },
);

const ingredientSchema = new Schema(
  {
    ingredientId: { type: Schema.Types.ObjectId, ref: 'Ingredient', required: true },
    name: { type: String, required: true, maxlength: 100 },
    baseUnit: { type: String, required: true, enum: ['mg', 'uL', 'each'] },
    quantityBaseUnitsPerSellingUnit: { type: Number, required: true, validate: requiredInteger },
    totalQuantityBaseUnits: { type: Number, required: true, validate: requiredInteger },
  },
  { _id: false, strict: 'throw' },
);

function requiresEmbeddedProduct() {
  return !this.productRef;
}

const itemSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, required: true, ref: 'Product' },
    variantId: { type: String, required: true, match: uuid },
    productRef: { type: String, match: snapshotRefPattern },
    productName: { type: String, required: requiresEmbeddedProduct, maxlength: 120 },
    variantName: { type: String, required: requiresEmbeddedProduct, maxlength: 80 },
    sellingAmount: { type: String, required: requiresEmbeddedProduct, maxlength: 24 },
    sellingUnit: {
      type: String,
      required: requiresEmbeddedProduct,
      enum: ['mg', 'g', 'kg', 'uL', 'ml', 'L', 'each', 'serving'],
    },
    sellingBaseQuantity: {
      type: Number,
      required: requiresEmbeddedProduct,
      validate: requiredInteger,
    },
    sellingBaseUnit: {
      type: String,
      required: requiresEmbeddedProduct,
      enum: ['mg', 'uL', 'each', 'serving'],
    },
    compositionRevision: { type: String, required: requiresEmbeddedProduct, maxlength: 80 },
    compositionKey: { type: String, required: true, maxlength: 64 },
    quantity: { type: Number, required: true, validate: requiredInteger },
    ingredients: { type: [ingredientSchema], required: true, maxlength: 50 },
    sources: { type: [sourceSchema], required: true, maxlength: MAX_FULFILLMENT_SOURCES },
  },
  { _id: false, strict: 'throw' },
);

const addressSchema = new Schema(
  {
    addressId: { type: String, required: true, match: uuid },
    type: { type: String, enum: ['home', 'work', 'other'], required: true },
    recipientName: { type: String, required: true, maxlength: 100 },
    recipientMobile: { type: String, required: true, match: /^\+91[6-9]\d{9}$/u },
    houseBuilding: { type: String, required: true, maxlength: 150 },
    street: { type: String, maxlength: 150 },
    area: { type: String, required: true, maxlength: 100 },
    landmark: { type: String, maxlength: 150 },
    city: { type: String, required: true, maxlength: 100 },
    pinCode: { type: String, required: true, match: /^[1-9][0-9]{5}$/u },
    state: { type: String, required: true, maxlength: 100 },
    country: { type: String, required: true, enum: ['India'] },
    latitude: { type: Number, required: true, min: -90, max: 90 },
    longitude: { type: Number, required: true, min: -180, max: 180 },
    deliveryInstructions: { type: String, maxlength: 300 },
  },
  { _id: false, strict: 'throw' },
);

const effectiveDeliveryDetailsSchema = new Schema(
  {
    recipientName: { type: String, maxlength: 100, default: null },
    recipientMobile: { type: String, match: /^\+91[6-9]\d{9}$/u, default: null },
    landmark: { type: String, maxlength: 150, default: null },
    deliveryInstructions: { type: String, maxlength: 300, default: null },
  },
  { _id: false, strict: 'throw' },
);

const schema = new Schema(
  {
    fulfillmentId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    orderId: { type: String, required: true, immutable: true, match: uuid, ref: 'Order' },
    customerId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    compositionVersion: { type: Number, enum: [2], immutable: true },
    suffix: { type: String, required: true, immutable: true, match: /^F\d{2,3}$/u },
    deliveryDate: {
      type: String,
      required: true,
      immutable: true,
      match: /^\d{4}-\d{2}-\d{2}$/u,
      validate: isBusinessDate,
    },
    slot: { type: String, required: true, immutable: true, enum: ORDER_SLOTS },
    addressKey: { type: String, required: true, immutable: true, match: uuid },
    address: { type: addressSchema, required: true, immutable: true },
    effectiveDeliveryDetails: { type: effectiveDeliveryDetailsSchema, default: undefined },
    deliveryWindow: {
      startLocal: {
        type: String,
        required: true,
        immutable: true,
        match: /^(?:[01]\d|2[0-3]):[0-5]\d$/u,
      },
      endLocal: {
        type: String,
        required: true,
        immutable: true,
        match: /^(?:[01]\d|2[0-3]):[0-5]\d$/u,
      },
      timeZone: { type: String, required: true, immutable: true, enum: ['Asia/Kolkata'] },
    },
    status: { type: String, required: true, enum: FULFILLMENT_STATUSES, default: 'planned' },
    commercialLineIds: {
      type: [{ type: String, match: uuid }],
      required: true,
      immutable: true,
      maxlength: 100,
    },
    items: {
      type: [itemSchema],
      required: true,
      immutable: true,
      maxlength: MAX_FULFILLMENT_ITEMS,
    },
    financialAllocation: {
      currency: { type: String, required: true, enum: ['INR'], immutable: true },
      merchandisePaise: { type: Number, required: true, immutable: true, validate: safeInteger },
      deliveryFeePaise: { type: Number, required: true, immutable: true, validate: safeInteger },
      codDuePaise: { type: Number, required: true, immutable: true, validate: safeInteger },
    },
    productionCommittedAt: { type: Date, default: null },
    productionCommitment: {
      operationId: { type: String, match: uuid, default: null },
      actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      reasonCode: { type: String, match: /^[a-z][a-z0-9_]{2,47}$/u, default: null },
      note: { type: String, maxlength: 500, default: null },
    },
    collectionRevision: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: Number.isSafeInteger,
    },
    timestamps: {
      type: [
        {
          status: { type: String, required: true, enum: FULFILLMENT_STATUSES },
          at: { type: Date, required: true },
        },
      ],
      default: [],
      maxlength: 40,
    },
  },
  {
    collection: 'fulfillments',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
    minimize: false,
  },
);

schema.index(
  { orderId: 1, deliveryDate: 1, slot: 1, addressKey: 1 },
  { unique: true, name: 'fulfillment_order_physical_group_unique' },
);
schema.index({ orderId: 1, suffix: 1 }, { unique: true, name: 'fulfillment_order_suffix_unique' });
schema.index({ orderId: 1, status: 1 }, { name: 'fulfillment_order_status' });
schema.index(
  { deliveryDate: 1, slot: 1, status: 1, _id: 1 },
  { name: 'fulfillment_operations_queue' },
);
schema.pre('save', async function protectAcceptedFulfillmentSnapshot() {
  if (this.isNew) {
    consumeLifecycleWrite(this, {
      model: 'Fulfillment',
      session: this.$session(),
      modifiedPaths: [],
    });
    return;
  }
  const persisted = await this.constructor
    .findById(this._id)
    .select(
      'compositionVersion orderId customerId suffix deliveryDate slot addressKey address deliveryWindow items commercialLineIds financialAllocation',
    )
    .session(this.$session())
    .lean();
  if (!persisted) throw new Error('Fulfillment snapshot cannot be changed after persistence.');
  const current = this.toObject({ depopulate: true, versionKey: false, transform: false });
  const immutableKeys = [
    'compositionVersion',
    'orderId',
    'customerId',
    'suffix',
    'deliveryDate',
    'slot',
    'addressKey',
    'address',
    'deliveryWindow',
    'items',
    'commercialLineIds',
    'financialAllocation',
  ];
  if (immutableKeys.some((key) => stableJson(current[key]) !== stableJson(persisted[key])))
    throw new Error(
      'Accepted fulfillment schedule, operational and financial snapshots are immutable.',
    );
});
schema.pre('validate', function validateFulfillment() {
  const lifecycleFields = [
    'status',
    'productionCommittedAt',
    'productionCommitment',
    'collectionRevision',
    'timestamps',
    '__v',
    'effectiveDeliveryDetails',
  ];
  if (!this.isNew && lifecycleFields.some((field) => this.isModified(field)))
    consumeLifecycleWrite(this, {
      model: 'Fulfillment',
      session: this.$session(),
      modifiedPaths: this.modifiedPaths().map((path) => path.split('.')[0]),
    });
  if (this.items.length === 0)
    this.invalidate('items', 'A fulfillment requires operational items.');
  for (const item of this.items) {
    if (
      Boolean(item.productRef) !== (this.compositionVersion === 2) ||
      (item.productRef && item.ingredients.length)
    )
      this.invalidate('items', 'Operational product snapshot representation is inconsistent.');
    const sourceUnits = item.sources.reduce((total, source) => total + source.units, 0);
    if (!Number.isSafeInteger(sourceUnits) || sourceUnits !== item.quantity)
      this.invalidate('items', 'Operational quantities must reconcile with commercial sources.');
    for (const ingredient of item.ingredients) {
      if (
        ingredient.totalQuantityBaseUnits !==
        ingredient.quantityBaseUnitsPerSellingUnit * item.quantity
      )
        this.invalidate('items', 'Ingredient demand must reconcile with operational quantity.');
    }
  }
  const expectedWindow = {
    morning: ['07:00', '09:00'],
    noon: ['12:00', '14:00'],
    evening: ['16:30', '18:30'],
  }[this.slot];
  if (
    this.deliveryWindow?.timeZone !== 'Asia/Kolkata' ||
    this.deliveryWindow?.startLocal !== expectedWindow[0] ||
    this.deliveryWindow?.endLocal !== expectedWindow[1]
  )
    this.invalidate('deliveryWindow', 'Delivery window does not match its approved slot.');
  const size = mongoose.mongo.BSON.calculateObjectSize(
    this.toObject({ depopulate: true, versionKey: true, transform: false }),
  );
  if (size > FULFILLMENT_BSON_MAX_BYTES)
    this.invalidate('items', 'Fulfillment exceeds the supported BSON size.');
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
  'findOneAndRemove',
]) {
  schema.pre(operation, function blockUnversionedFulfillmentWrite() {
    const update = this.getUpdate();
    const options = this.getOptions();
    const filter = this.getFilter();
    const setFields = Object.keys(update?.$set ?? {})
      .sort()
      .join(',');
    const incFields = Object.keys(update?.$inc ?? {})
      .sort()
      .join(',');
    const pushFields = Object.keys(update?.$push ?? {})
      .sort()
      .join(',');
    const timestamp = update?.$push?.timestamps;
    const allowedSetFields = new Set([
      'status',
      'updatedAt',
      'productionCommittedAt',
      'productionCommitment',
      'effectiveDeliveryDetails',
    ]);
    const setKeys = Object.keys(update?.$set ?? {});
    const allowedStatusChanges = {
      planned: ['scheduled', 'voided'],
      scheduled: ['preparing', 'cancelled'],
      preparing: ['prepared', 'cancelled'],
      prepared: ['packed', 'preparing', 'cancelled'],
      packed: ['out_for_delivery', 'prepared', 'cancelled'],
      out_for_delivery: ['delivered', 'delivery_failed'],
      delivery_failed: ['out_for_delivery', 'closed_unfulfilled'],
    };
    const statusChange =
      typeof filter.status === 'string' &&
      typeof update?.$set?.status === 'string' &&
      allowedStatusChanges[filter.status]?.includes(update.$set.status);
    const commitmentOnly =
      filter.status === 'scheduled' &&
      !Object.hasOwn(update?.$set ?? {}, 'status') &&
      setKeys.sort().join(',') ===
        ['productionCommitment', 'productionCommittedAt', 'updatedAt'].sort().join(',');
    const deliveryFinancialResolutionOnly =
      filter.status === 'closed_unfulfilled' &&
      update?.$set?.status === 'closed_unfulfilled' &&
      setKeys.sort().join(',') === 'status,updatedAt' &&
      incFields === '__v' &&
      update.$inc.__v === 1 &&
      Number.isSafeInteger(filter.__v) &&
      Boolean(filter._id) &&
      update.$set.updatedAt instanceof Date;
    const deliveryDetailsCorrectionOnly =
      [
        'scheduled',
        'preparing',
        'prepared',
        'packed',
        'out_for_delivery',
        'delivery_failed',
      ].includes(filter.status) &&
      update?.$set?.status === undefined &&
      setKeys.sort().join(',') === 'effectiveDeliveryDetails,updatedAt' &&
      incFields === '__v' &&
      update.$inc.__v === 1 &&
      Number.isSafeInteger(filter.__v) &&
      Boolean(filter._id) &&
      update.$set.updatedAt instanceof Date &&
      typeof update.$set.effectiveDeliveryDetails === 'object';
    const hasLifecycleUpdate =
      operation === 'updateOne' &&
      options.session?.inTransaction() &&
      incFields === '__v' &&
      update.$inc.__v === 1 &&
      Number.isSafeInteger(filter.__v) &&
      Boolean(filter._id) &&
      setKeys.includes('updatedAt') &&
      update.$set.updatedAt instanceof Date &&
      setKeys.every((key) => allowedSetFields.has(key)) &&
      (statusChange ? pushFields === '' || pushFields === 'timestamps' : pushFields === '') &&
      (!timestamp || (timestamp.status === update.$set.status && timestamp.at instanceof Date)) &&
      (statusChange ||
        commitmentOnly ||
        deliveryFinancialResolutionOnly ||
        deliveryDetailsCorrectionOnly) &&
      (update.$set.status === undefined || FULFILLMENT_STATUSES.includes(update.$set.status)) &&
      (!setKeys.includes('productionCommittedAt') ||
        update.$set.productionCommittedAt instanceof Date) &&
      (!setKeys.includes('productionCommitment') ||
        typeof update.$set.productionCommitment === 'object');
    if (
      hasLifecycleUpdate &&
      (statusChange ||
        commitmentOnly ||
        deliveryFinancialResolutionOnly ||
        deliveryDetailsCorrectionOnly) &&
      setFields.length > 0 &&
      (pushFields !== 'timestamps' || (timestamp?.status && timestamp.at instanceof Date))
    ) {
      const authorizedOperation = consumeLifecycleQuery(this, {
        model: 'Fulfillment',
        session: options.session,
      });
      const operationMatches =
        (authorizedOperation === 'planned_activation' &&
          filter.status === 'planned' &&
          update.$set.status === 'scheduled') ||
        (authorizedOperation === 'purchase_resolution' &&
          filter.status === 'planned' &&
          update.$set.status === 'voided') ||
        (authorizedOperation === 'operational_lifecycle' && statusChange) ||
        (authorizedOperation === 'cancellation' &&
          statusChange &&
          update.$set.status === 'cancelled' &&
          ['scheduled', 'preparing', 'prepared', 'packed'].includes(filter.status)) ||
        (authorizedOperation === 'production_commitment' && commitmentOnly) ||
        (authorizedOperation === 'delivery_exception' && deliveryFinancialResolutionOnly) ||
        (authorizedOperation === 'delivery_details_correction' && deliveryDetailsCorrectionOnly) ||
        (authorizedOperation === 'delivery_exception' &&
          statusChange &&
          ((filter.status === 'out_for_delivery' && update.$set.status === 'delivery_failed') ||
            (filter.status === 'delivery_failed' &&
              ['out_for_delivery', 'closed_unfulfilled'].includes(update.$set.status))));
      if (operationMatches) return;
    }
    throw new Error(
      'Fulfillment changes require validated versioned lifecycle operations; records cannot be deleted.',
    );
  });
}
schema.pre('updateOne', { document: true, query: false }, function blockDocumentUpdate() {
  rejectProtectedDocumentWrite('Fulfillment', 'document updateOne');
});
schema.pre('deleteOne', { document: true, query: false }, function blockDocumentDelete() {
  rejectProtectedDocumentWrite('Fulfillment', 'deletion');
});
schema.pre('findOneAndRemove', function blockFindOneAndRemove() {
  rejectProtectedDocumentWrite('Fulfillment', 'deletion');
});
schema.pre('insertMany', function blockUnscopedInsertMany() {
  rejectProtectedDocumentWrite('Fulfillment', 'insertMany');
});
schema.pre('bulkWrite', function blockBulkFulfillmentMutation(operations) {
  if ((operations ?? []).length)
    throw new Error('Fulfillment writes must use validated versioned document operations.');
});

export const Fulfillment = mongoose.models.Fulfillment ?? mongoose.model('Fulfillment', schema);
export default Fulfillment;
