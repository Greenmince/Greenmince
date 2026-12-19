import { productSnapshotSchema, snapshotRefPattern } from './PurchaseSnapshotBucket.js';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  MAX_ORDER_FULFILLMENTS,
  MAX_ORDER_LINES,
  ORDER_BSON_MAX_BYTES,
  ORDER_PAYMENT_METHODS,
  ORDER_SLOTS,
  PARENT_ORDER_STATUSES,
} from '../constants/order.constants.js';
import { isBusinessDate } from '../utils/scheduling/businessTime.js';
import {
  consumeLifecycleWrite,
  rejectProtectedDocumentWrite,
} from '../modules/orders/lifecyclePersistence.js';

const { Schema } = mongoose;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const digest = /^[a-f0-9]{64}$/u;
const safePaise = (value) => Number.isSafeInteger(value) && value >= 0;
const positiveSafeInteger = (value) => Number.isSafeInteger(value) && value > 0;
const stableJson = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item) && !(item instanceof Date)
      ? Object.fromEntries(
          Object.entries(item).sort(([left], [right]) => left.localeCompare(right)),
        )
      : item,
  );

const selectionSchema = new Schema(
  {
    deliveryDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/u,
      validate: isBusinessDate,
    },
    slot: { type: String, required: true, enum: ORDER_SLOTS },
    unitsPerOffer: { type: Number, required: true, validate: positiveSafeInteger },
    product: { type: productSnapshotSchema },
    productRef: { type: String, match: snapshotRefPattern },
  },
  { _id: false, strict: 'throw' },
);

const comboComponentSchema = new Schema(
  {
    componentId: { type: String, required: true, match: uuid },
    quantityPerOffer: { type: Number, required: true, validate: positiveSafeInteger },
    product: { type: productSnapshotSchema },
    productRef: { type: String, match: snapshotRefPattern },
  },
  { _id: false, strict: 'throw' },
);

const commercialLineSchema = new Schema(
  {
    lineId: { type: String, required: true, match: uuid },
    type: { type: String, required: true, enum: ['daily', 'weekly', 'combo'] },
    sourceId: { type: String, required: true, maxlength: 36 },
    sourceRevision: { type: String, required: true, maxlength: 80 },
    quantity: { type: Number, required: true, min: 1, max: 100, validate: Number.isSafeInteger },
    unitPricePaise: { type: Number, required: true, min: 0, validate: safePaise },
    lineTotalPaise: { type: Number, required: true, min: 0, validate: safePaise },
    deliveryDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/u, validate: isBusinessDate },
    deliveryWeek: { type: String, match: /^\d{4}-\d{2}-\d{2}$/u, validate: isBusinessDate },
    slot: { type: String, enum: ORDER_SLOTS },
    mealPeriod: { type: String, enum: ['breakfast', 'lunch', 'dinner'] },
    displayName: { type: String, required: true, maxlength: 120 },
    productRef: { type: String, match: snapshotRefPattern },
    product: { type: productSnapshotSchema },
    selections: { type: [selectionSchema], default: [], maxlength: 5 },
    components: { type: [comboComponentSchema], default: [], maxlength: 20 },
    weeklyDailyAllocations: {
      type: [
        {
          deliveryDate: { type: String, required: true },
          unitMerchandisePaise: { type: Number, required: true, validate: safePaise },
          merchandisePaise: { type: Number, required: true, validate: safePaise },
        },
      ],
      default: [],
      maxlength: 5,
    },
  },
  { _id: false, strict: 'throw' },
);

commercialLineSchema.pre('validate', function validateLineShape() {
  const daily =
    this.type !== 'daily' ||
    ((this.product || this.productRef) &&
      this.deliveryDate &&
      this.slot &&
      !this.deliveryWeek &&
      this.selections.length === 0 &&
      this.components.length === 0 &&
      !this.mealPeriod);
  const weekly =
    this.type !== 'weekly' ||
    (this.deliveryWeek &&
      this.mealPeriod &&
      this.selections.length === 5 &&
      this.selections.every((item) => !item.components) &&
      !this.product &&
      !this.productRef &&
      !this.deliveryDate &&
      !this.slot &&
      this.components.length === 0 &&
      this.weeklyDailyAllocations.length === 5);
  const combo =
    this.type !== 'combo' ||
    (this.product === undefined &&
      !this.productRef &&
      this.deliveryDate &&
      this.slot &&
      this.components.length > 0 &&
      !this.deliveryWeek &&
      this.selections.length === 0 &&
      this.weeklyDailyAllocations.length === 0);
  if (!daily || !weekly || !combo)
    this.invalidate('type', 'Commercial line fields do not match its offering type.');
  if (this.type !== 'weekly' && this.weeklyDailyAllocations.length !== 0)
    this.invalidate('weeklyDailyAllocations', 'Only weekly lines have daily allocations.');
  if (this.type === 'weekly' && this.weeklyDailyAllocations.length === 5) {
    const allocated = this.weeklyDailyAllocations.reduce(
      (sum, row) => sum + row.merchandisePaise,
      0,
    );
    const allocatedDates = this.weeklyDailyAllocations.map((row) => row.deliveryDate).sort();
    const selectedDates = this.selections.map((row) => row.deliveryDate).sort();
    if (
      !Number.isSafeInteger(allocated) ||
      allocated !== this.lineTotalPaise ||
      allocatedDates.join('|') !== selectedDates.join('|')
    )
      this.invalidate(
        'weeklyDailyAllocations',
        'Weekly financial allocation must reconcile to its five selected dates.',
      );
  }
});

const addressSnapshotSchema = new Schema(
  {
    addressId: { type: String, required: true, match: uuid },
    type: { type: String, enum: ['home', 'work', 'other'], required: true },
    recipientName: { type: String, required: true, maxlength: 100 },
    recipientMobile: { type: String, required: true, match: /^\+91[6-9]\d{9}$/u },
    houseBuilding: { type: String, required: true, maxlength: 150 },
    street: { type: String, maxlength: 150, default: '' },
    area: { type: String, required: true, maxlength: 100 },
    landmark: { type: String, maxlength: 150, default: '' },
    city: { type: String, required: true, maxlength: 100 },
    pinCode: { type: String, required: true, match: /^[1-9][0-9]{5}$/u },
    state: { type: String, required: true, maxlength: 100 },
    country: { type: String, required: true, enum: ['India'] },
    latitude: { type: Number, required: true, min: -90, max: 90 },
    longitude: { type: Number, required: true, min: -180, max: 180 },
    deliveryInstructions: { type: String, maxlength: 300, default: '' },
  },
  { _id: false, strict: 'throw' },
);

const customerSnapshotSchema = new Schema(
  {
    name: { type: String, required: true, maxlength: 100 },
    email: { type: String, required: true, maxlength: 254 },
    mobile: { type: String, maxlength: 16 },
  },
  { _id: false, strict: 'throw' },
);

const cartSelectionSchema = new Schema(
  {
    cartId: { type: String, required: true, match: uuid },
    version: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    selectionDigest: { type: String, required: true, match: digest },
    lineIds: { type: [{ type: String, match: uuid }], required: true, maxlength: MAX_ORDER_LINES },
  },
  { _id: false, strict: 'throw' },
);

const fulfillmentAllocationSchema = new Schema(
  {
    fulfillmentId: { type: String, required: true, match: uuid },
    suffix: { type: String, required: true, match: /^F\d{2,3}$/u },
    deliveryDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/u,
      validate: isBusinessDate,
    },
    slot: { type: String, required: true, enum: ORDER_SLOTS },
    merchandisePaise: { type: Number, required: true, validate: safePaise },
    deliveryFeePaise: {
      type: Number,
      required: true,
      validate: (value) => value === null || safePaise(value),
    },
    codDuePaise: {
      type: Number,
      required: true,
      validate: (value) => value === null || safePaise(value),
    },
  },
  { _id: false, strict: 'throw' },
);

const termsSnapshotSchema = new Schema(
  {
    compositionVersion: { type: Number, enum: [2] },
    customer: { type: customerSnapshotSchema, required: true },
    address: { type: addressSnapshotSchema, required: true },
    lines: { type: [commercialLineSchema], required: true, maxlength: MAX_ORDER_LINES },
    financial: {
      calculationVersion: { type: String, required: true, maxlength: 40 },
      currency: { type: String, required: true, enum: ['INR'] },
      taxTreatment: { type: String, required: true, enum: ['unresolved', 'configured'] },
      taxConfigurationVersion: { type: String, required: true, maxlength: 80 },
      merchandiseSubtotalPaise: { type: Number, required: true, validate: safePaise },
      deliveryTotalPaise: {
        type: Number,
        required: true,
        validate: (value) => value === null || safePaise(value),
      },
      totalPaise: {
        type: Number,
        required: true,
        validate: (value) => value === null || safePaise(value),
      },
      deliveryFeeStatus: { type: String, required: true, enum: ['verified', 'unknown'] },
      fulfillmentAllocations: {
        type: [fulfillmentAllocationSchema],
        required: true,
        maxlength: MAX_ORDER_FULFILLMENTS,
      },
    },
  },
  { _id: false, strict: 'throw' },
);

const orderSchema = new Schema(
  {
    orderId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: uuid,
    },
    orderNumber: {
      type: String,
      required: true,
      immutable: true,
      match: /^GM-\d{8}-\d{6}$/u,
      unique: true,
    },
    customerId: { type: Schema.Types.ObjectId, required: true, immutable: true, ref: 'User' },
    operationId: { type: String, required: true, immutable: true, match: uuid },
    checkoutConfirmationId: { type: String, required: true, immutable: true, match: uuid },
    activeCustomerId: { type: Schema.Types.ObjectId, default: null, ref: 'User' },
    cartSelection: { type: cartSelectionSchema, required: true, immutable: true },
    termsSnapshot: { type: termsSnapshotSchema, required: true, immutable: true },
    status: { type: String, required: true, enum: PARENT_ORDER_STATUSES },
    paymentMethod: { type: String, required: true, immutable: true, enum: ORDER_PAYMENT_METHODS },
    paymentState: {
      type: String,
      required: true,
      enum: [
        'pending',
        'captured',
        'failed',
        'reconciliation_required',
        'cod_due',
        'cod_collected',
      ],
    },
    expiryQueueState: {
      type: String,
      enum: ['pending', 'deferred'],
      default: 'pending',
    },
    expiryQueueNextAttemptAt: { type: Date, default: null },
    expiryQueueAttemptCount: {
      type: Number,
      default: 0,
      min: 0,
      max: 255,
      validate: Number.isSafeInteger,
    },
    expiryQueueDeferralClass: {
      type: String,
      enum: ['capacity_drift', 'transient_infrastructure', 'resolution_blocked', null],
      default: null,
    },
    expiryQueueReasonCode: { type: String, default: null, maxlength: 64 },
    expiryQueueDeferredAt: { type: Date, default: null },
    cancellationRevision: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: Number.isSafeInteger,
    },
    financialRevision: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: Number.isSafeInteger,
    },
    createdBusinessDate: {
      type: String,
      required: true,
      immutable: true,
      match: /^\d{4}-\d{2}-\d{2}$/u,
      validate: isBusinessDate,
    },
    acceptedAt: { type: Date, default: null },
    timestamps: {
      type: [
        {
          name: { type: String, required: true, maxlength: 40 },
          at: { type: Date, required: true },
        },
      ],
      default: [],
      maxlength: 40,
    },
  },
  {
    collection: 'orders',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
    minimize: false,
  },
);

orderSchema.index({ customerId: 1, createdAt: -1, _id: -1 }, { name: 'orders_customer_page' });
orderSchema.index({ createdAt: -1, orderId: -1 }, { name: 'orders_admin_created_keyset' });
orderSchema.index(
  { status: 1, paymentState: 1, createdAt: -1, orderId: -1 },
  { name: 'orders_admin_state_created_keyset' },
);
orderSchema.index(
  { 'termsSnapshot.customer.email': 1, createdAt: -1, orderId: -1 },
  { name: 'orders_admin_customer_email_keyset' },
);
orderSchema.index(
  { 'termsSnapshot.customer.mobile': 1, createdAt: -1, orderId: -1 },
  { name: 'orders_admin_customer_mobile_keyset' },
);
orderSchema.index(
  { customerId: 1, createdAt: -1, orderId: -1 },
  { name: 'orders_customer_history_keyset' },
);
orderSchema.index({ status: 1, createdAt: 1, _id: 1 }, { name: 'orders_status_queue' });
orderSchema.index(
  { status: 1, expiryQueueNextAttemptAt: 1, createdAt: 1, _id: 1 },
  { name: 'orders_expiry_eligibility_queue' },
);
orderSchema.index({ operationId: 1 }, { unique: true, name: 'orders_operation_unique' });
orderSchema.index(
  { checkoutConfirmationId: 1 },
  { unique: true, name: 'orders_checkout_confirmation_unique' },
);
orderSchema.index(
  { activeCustomerId: 1 },
  {
    unique: true,
    partialFilterExpression: { activeCustomerId: { $type: 'objectId' } },
    name: 'orders_one_active_purchase_per_customer',
  },
);
orderSchema.pre('save', async function protectAcceptedOrderSnapshot() {
  if (this.isNew) {
    consumeLifecycleWrite(this, {
      model: 'Order',
      session: this.$session(),
      modifiedPaths: [],
    });
    return;
  }
  const persisted = await this.constructor
    .findById(this._id)
    .select(
      'orderId orderNumber customerId operationId checkoutConfirmationId cartSelection termsSnapshot createdBusinessDate',
    )
    .session(this.$session())
    .lean();
  if (!persisted)
    throw new Error('Order identity and accepted terms cannot be changed after persistence.');
  const current = this.toObject({ depopulate: true, versionKey: false, transform: false });
  const immutableKeys = [
    'orderId',
    'orderNumber',
    'customerId',
    'operationId',
    'checkoutConfirmationId',
    'cartSelection',
    'termsSnapshot',
    'createdBusinessDate',
  ];
  const changedKeys = immutableKeys.filter(
    (key) => stableJson(current[key]) !== stableJson(persisted[key]),
  );
  if (changedKeys.length)
    throw new Error('Order identity, cart selection and accepted commercial terms are immutable.');
});
orderSchema.pre('validate', function validateOrderTotals() {
  for (const line of this.termsSnapshot?.lines ?? []) {
    const holders =
      line.type === 'daily' ? [line] : line.type === 'weekly' ? line.selections : line.components;
    const compact = this.termsSnapshot.compositionVersion === 2;
    if (
      holders.some((holder) =>
        compact ? !holder.productRef || holder.product : !holder.product || holder.productRef,
      )
    )
      this.invalidate(
        'termsSnapshot.lines',
        'Commercial product snapshot representation is inconsistent.',
      );
  }
  if (this.isNew && this.paymentMethod !== 'online')
    this.invalidate('paymentMethod', 'New purchases must be online prepaid.');
  if (this.isNew && (this.status !== 'pending_payment' || this.paymentState !== 'pending'))
    this.invalidate(
      'status',
      'New purchases must remain pending until trusted payment finalization.',
    );
  const lifecycleFields = [
    'status',
    'paymentMethod',
    'paymentState',
    'expiryQueueState',
    'expiryQueueNextAttemptAt',
    'expiryQueueAttemptCount',
    'expiryQueueDeferralClass',
    'expiryQueueReasonCode',
    'expiryQueueDeferredAt',
    'activeCustomerId',
    'acceptedAt',
    'timestamps',
    'cancellationRevision',
    'financialRevision',
    '__v',
  ];
  if (!this.isNew && lifecycleFields.some((field) => this.isModified(field)))
    consumeLifecycleWrite(this, {
      model: 'Order',
      session: this.$session(),
      modifiedPaths: this.modifiedPaths().map((path) => path.split('.')[0]),
    });
  if (new Set(this.cartSelection.lineIds).size !== this.cartSelection.lineIds.length)
    this.invalidate('cartSelection.lineIds', 'Purchased cart line identities must be unique.');
  if (this.termsSnapshot.lines.length === 0)
    this.invalidate('termsSnapshot.lines', 'An order requires at least one commercial line.');
  const finance = this.termsSnapshot.financial;
  if (finance.deliveryFeeStatus === 'verified') {
    if (
      finance.deliveryTotalPaise === null ||
      finance.totalPaise !== finance.merchandiseSubtotalPaise + finance.deliveryTotalPaise
    )
      this.invalidate(
        'termsSnapshot.financial.totalPaise',
        'Order financial totals do not reconcile.',
      );
  } else if (finance.deliveryTotalPaise !== null || finance.totalPaise !== null) {
    this.invalidate(
      'termsSnapshot.financial.totalPaise',
      'Unknown delivery fees must remain unknown.',
    );
  }
  if (this.paymentMethod === 'cod') {
    const allocationTotal = finance.fulfillmentAllocations.reduce(
      (total, row) => total + row.merchandisePaise + row.deliveryFeePaise,
      0,
    );
    if (!Number.isSafeInteger(allocationTotal) || allocationTotal !== finance.totalPaise)
      this.invalidate(
        'termsSnapshot.financial.fulfillmentAllocations',
        'COD fulfillment allocations must reconcile.',
      );
  } else if (finance.fulfillmentAllocations.some((row) => row.codDuePaise !== 0)) {
    this.invalidate(
      'termsSnapshot.financial.fulfillmentAllocations',
      'Online purchases cannot contain COD obligations.',
    );
  }
  if (
    finance.deliveryFeeStatus === 'unknown' &&
    finance.fulfillmentAllocations.some(
      (row) => row.deliveryFeePaise !== null || row.codDuePaise !== null,
    )
  )
    this.invalidate(
      'termsSnapshot.financial.fulfillmentAllocations',
      'Unknown delivery charges must not be represented as a payable amount.',
    );
  const serialized = this.toObject({ depopulate: true, versionKey: true, transform: false });
  if (mongoose.mongo.BSON.calculateObjectSize(serialized) > ORDER_BSON_MAX_BYTES)
    this.invalidate('termsSnapshot', 'Order exceeds the supported BSON size.');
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
  orderSchema.pre(operation, function blockUnversionedOrderWrite() {
    throw new Error(
      'Order changes require validated versioned document saves; orders cannot be deleted.',
    );
  });
}
orderSchema.pre('updateOne', { document: true, query: false }, function blockDocumentUpdate() {
  rejectProtectedDocumentWrite('Order', 'document updateOne');
});
orderSchema.pre('deleteOne', { document: true, query: false }, function blockDocumentDelete() {
  rejectProtectedDocumentWrite('Order', 'deletion');
});
orderSchema.pre('findOneAndRemove', function blockFindOneAndRemove() {
  rejectProtectedDocumentWrite('Order', 'deletion');
});
orderSchema.pre('insertMany', function blockUnscopedInsertMany() {
  rejectProtectedDocumentWrite('Order', 'insertMany');
});
orderSchema.pre('bulkWrite', function blockBulkOrderMutation(operations) {
  if ((operations ?? []).length)
    throw new Error('Order writes must use validated versioned document operations.');
});

const sequenceSchema = new Schema(
  {
    _id: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/u },
    nextSequence: {
      type: Number,
      required: true,
      min: 0,
      max: 999_999,
      validate: Number.isSafeInteger,
    },
  },
  { collection: 'orderSequences', strict: 'throw', versionKey: false },
);

export const Order = mongoose.models.Order ?? mongoose.model('Order', orderSchema);
export const OrderSequence =
  mongoose.models.OrderSequence ?? mongoose.model('OrderSequence', sequenceSchema);
export default Order;
