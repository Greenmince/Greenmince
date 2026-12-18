import mongoose from 'mongoose';
import { RECOVERY_BSON_MAX_BYTES } from '../constants/order.constants.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const schema = new mongoose.Schema(
  {
    confirmationId: { type: String, required: true, immutable: true, unique: true, match: uuid },
    tokenDigest: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      match: /^[a-f0-9]{64}$/u,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: 'User',
    },
    cartId: { type: String, required: true, immutable: true, match: uuid },
    cartVersion: {
      type: Number,
      required: true,
      immutable: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    selectionDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/u },
    contextDigest: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/u },
    paymentMethod: { type: String, required: true, immutable: true, enum: ['online', 'cod'] },
    addressId: { type: String, required: true, immutable: true, match: uuid },
    addressBookVersion: {
      type: Number,
      required: true,
      immutable: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    deliveryConfigurationVersion: {
      type: Number,
      required: true,
      immutable: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    paymentPolicyVersion: {
      type: Number,
      required: true,
      immutable: true,
      min: 0,
      validate: Number.isSafeInteger,
    },
    earliestDeadlineAt: { type: Date, required: true, immutable: true },
    issuedAt: { type: Date, required: true, immutable: true },
    expiresAt: { type: Date, required: true, immutable: true },
    state: {
      type: String,
      required: true,
      enum: ['issued', 'consumed', 'invalidated'],
      default: 'issued',
    },
    consumedAt: { type: Date, default: null },
    orderId: { type: String, default: null, match: uuid },
  },
  { collection: 'checkoutConfirmations', timestamps: true, strict: 'throw' },
);
schema.index({ customerId: 1, expiresAt: 1 }, { name: 'checkout_confirmation_customer_expiry' });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'checkout_confirmation_expiry_ttl' });
schema.pre('validate', function validateLifetime() {
  if (this.isNew && this.paymentMethod !== 'online')
    this.invalidate('paymentMethod', 'New checkout confirmations must be online prepaid.');
  if (this.expiresAt > new Date(this.issuedAt.getTime() + 5 * 60 * 1000))
    this.invalidate('expiresAt', 'Checkout confirmations cannot exceed five minutes.');
  if (
    mongoose.mongo.BSON.calculateObjectSize(this.toObject({ versionKey: true, transform: false })) >
    RECOVERY_BSON_MAX_BYTES
  )
    this.invalidate('confirmationId', 'Checkout confirmation exceeds its BSON bound.');
});

export const CheckoutConfirmation =
  mongoose.models.CheckoutConfirmation ?? mongoose.model('CheckoutConfirmation', schema);
export default CheckoutConfirmation;
