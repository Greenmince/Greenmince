import mongoose from 'mongoose';
import { AUTH_AUDIT_EVENT } from '../constants/auth/auth.constants.js';
import { CATALOG_AUDIT_EVENTS, CATALOG_AUDIT_FIELDS } from '../constants/catalog.constants.js';

const allowedEvents = new Set([...Object.values(AUTH_AUDIT_EVENT), ...CATALOG_AUDIT_EVENTS]);
const safeReasonCode = (value) => /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
const deliveryAddressSchema = new mongoose.Schema(
  {
    houseBuilding: { type: String, required: true, maxlength: 150 },
    street: { type: String, maxlength: 150 },
    area: { type: String, required: true, maxlength: 100 },
    landmark: { type: String, maxlength: 150 },
    city: { type: String, required: true, maxlength: 100 },
    pinCode: { type: String, required: true, match: /^[1-9][0-9]{5}$/ },
    state: { type: String, required: true, maxlength: 100 },
    country: { type: String, enum: ['India'], required: true },
  },
  { _id: false, strict: 'throw' },
);
const deliverySlabSchema = new mongoose.Schema(
  {
    upToDistanceMeters: {
      type: Number,
      required: true,
      min: 1,
      max: 100_000,
      validate: Number.isSafeInteger,
    },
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
const deliveryConfigurationStateSchema = new mongoose.Schema(
  {
    version: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    hubId: { type: String, required: true, maxlength: 36 },
    hubName: { type: String, required: true, maxlength: 100 },
    hubAddress: { type: deliveryAddressSchema, required: true },
    latitude: { type: Number, required: true, min: -90, max: 90 },
    longitude: { type: Number, required: true, min: -180, max: 180 },
    deliveryEnabled: { type: Boolean, required: true },
    supportedPinCodes: {
      type: [{ type: String, match: /^[1-9][0-9]{5}$/ }],
      required: true,
      maxlength: 500,
    },
    maximumDeliveryDistanceMeters: {
      type: Number,
      required: true,
      min: 1,
      max: 100_000,
      validate: Number.isSafeInteger,
    },
    pricingSlabs: { type: [deliverySlabSchema], required: true, maxlength: 50 },
  },
  { _id: false, strict: 'throw' },
);
const metadataSchema = new mongoose.Schema(
  {
    context: { type: String, enum: ['customer', 'admin'] },
    method: { type: String, enum: ['password', 'google', 'otp', 'totp'] },
    reasonCode: { type: String, maxlength: 64, validate: safeReasonCode },
    count: { type: Number, min: 0, max: 1000000, validate: Number.isSafeInteger },
    capacityReserved: {
      type: Number,
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      validate: Number.isSafeInteger,
    },
    capacityConsumed: {
      type: Number,
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      validate: Number.isSafeInteger,
    },
    capacityCommitted: {
      type: Number,
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      validate: Number.isSafeInteger,
    },
    capacityOverallocated: {
      type: Number,
      min: 0,
      max: Number.MAX_SAFE_INTEGER,
      validate: Number.isSafeInteger,
    },
    capacityAuthorityVersion: { type: Number, min: 0, validate: Number.isSafeInteger },
    overallocatedConfirmation: { type: Boolean },
    credentialVersion: { type: Number, min: 0, validate: Number.isSafeInteger },
    changedFields: {
      type: [{ type: String, enum: CATALOG_AUDIT_FIELDS }],
      validate: (fields) => fields.length <= 20 && new Set(fields).size === fields.length,
    },
    affectedScope: { type: String, maxlength: 300 },
    previousState: { type: String, maxlength: 32 },
    newState: { type: String, maxlength: 32 },
    internalReason: { type: String, maxlength: 240 },
    administrativeNote: { type: String, maxlength: 500 },
    operationId: { type: String, match: /^[0-9a-f-]{36}$/iu },
    deliveryConfigurationBefore: { type: deliveryConfigurationStateSchema, default: undefined },
    deliveryConfigurationAfter: { type: deliveryConfigurationStateSchema, default: undefined },
  },
  { _id: false, strict: 'throw' },
);

const schema = new mongoose.Schema(
  {
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    eventName: {
      type: String,
      required: true,
      maxlength: 100,
      validate: (value) =>
        allowedEvents.has(value) || /^(order|payment|admin|system)\.[a-z0-9_.]+$/.test(value),
    },
    targetType: {
      type: String,
      required: true,
      enum: [
        'user',
        'session',
        'challenge',
        'refresh_token',
        'admin',
        'order',
        'fulfillment',
        'payment',
        'category',
        'ingredient',
        'product',
        'product_variant',
        'menu_schedule',
        'ordering_control',
        'weekend_exception',
        'weekly_meal_package',
        'special_day',
        'combo_offer',
        'variant_capacity_limit',
        'delivery_configuration',
      ],
    },
    targetId: { type: String, maxlength: 128, match: /^[A-Za-z0-9_-]+$/ },
    result: { type: String, required: true, enum: ['success', 'failure', 'denied'] },
    reasonCode: { type: String, maxlength: 64, validate: safeReasonCode },
    requestId: { type: String, maxlength: 128, match: /^[A-Za-z0-9_-]+$/ },
    occurredAt: { type: Date, required: true, default: Date.now, immutable: true },
    metadata: { type: metadataSchema, default: undefined },
    purgeAt: { type: Date, required: true },
  },
  { collection: 'auditLogs', timestamps: false, strict: 'throw' },
);

schema.index({ actorId: 1, occurredAt: -1 }, { name: 'audit_actor_time' });
schema.index({ eventName: 1, occurredAt: -1 }, { name: 'audit_event_time' });
schema.index({ targetType: 1, targetId: 1, occurredAt: -1 }, { name: 'audit_target_time' });
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'audit_purge_ttl' });
schema.pre('validate', function validateRetention() {
  if (this.purgeAt && this.occurredAt && this.purgeAt < this.occurredAt) {
    throw new Error('Audit cleanup cannot precede event time.');
  }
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
]) {
  schema.pre(operation, function prohibitAuditMutation() {
    throw new Error('Audit records are append-only and retention-managed.');
  });
}
schema.pre('bulkWrite', function prohibitAuditBulkMutation(operations) {
  if ((operations ?? []).length > 0) {
    throw new Error('Audit bulk writes are prohibited; use validated append operations.');
  }
});

export const AuditLog = mongoose.models.AuditLog ?? mongoose.model('AuditLog', schema);
export default AuditLog;
