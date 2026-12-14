import mongoose from 'mongoose';
import { MEAL_PERIODS, SCHEDULING_SLOTS } from '../constants/scheduling.constants.js';
import { isBusinessDate } from '../utils/scheduling/businessTime.js';

const schema = new mongoose.Schema(
  {
    controlKey: { type: String, required: true, maxlength: 300, unique: true, immutable: true },
    scope: {
      type: String,
      required: true,
      enum: [
        'kitchen',
        'new_orders',
        'meal_period',
        'delivery_date',
        'meals_date',
        'meal_date',
        'regular_date',
        'delivery_slot',
        'date_category',
        'date_product',
        'date_variant',
        'weekend_exception',
      ],
    },
    deliveryDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/u, validate: isBusinessDate },
    mealPeriod: { type: String, enum: MEAL_PERIODS },
    slot: { type: String, enum: SCHEDULING_SLOTS },
    targetId: { type: String, maxlength: 64 },
    open: { type: Boolean, required: true, default: true },
    active: { type: Boolean, required: true, default: true },
    internalReason: { type: String, trim: true, maxlength: 240, select: false },
    customerMessage: { type: String, trim: true, maxlength: 160 },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  {
    collection: 'orderingControls',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
  },
);

schema.index(
  { scope: 1, deliveryDate: 1, mealPeriod: 1, slot: 1, targetId: 1 },
  { name: 'ordering_control_scope_lookup' },
);

schema.pre('validate', function validateScope() {
  const needsDate = [
    'delivery_date',
    'meals_date',
    'meal_date',
    'regular_date',
    'delivery_slot',
    'date_category',
    'date_product',
    'date_variant',
    'weekend_exception',
  ].includes(this.scope);
  if (needsDate !== (this.deliveryDate !== undefined))
    this.invalidate('deliveryDate', 'Control date does not match its scope.');
  if (
    (this.scope === 'meal_period' ||
      this.scope === 'meal_date' ||
      this.scope === 'weekend_exception') !==
    (this.mealPeriod !== undefined)
  ) {
    this.invalidate('mealPeriod', 'Control meal period does not match its scope.');
  }
  if ((this.scope === 'delivery_slot') !== (this.slot !== undefined))
    this.invalidate('slot', 'Control slot does not match its scope.');
  if (
    ['date_category', 'date_product', 'date_variant'].includes(this.scope) !==
    (this.targetId !== undefined)
  ) {
    this.invalidate('targetId', 'Control target does not match its scope.');
  }
  if (this.scope === 'weekend_exception' && this.open !== true)
    this.invalidate('open', 'Weekend exceptions can only enable a meal period.');
});

export const OrderingControl =
  mongoose.models.OrderingControl ?? mongoose.model('OrderingControl', schema);
export default OrderingControl;
