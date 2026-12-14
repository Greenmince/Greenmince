import mongoose from 'mongoose';
import { MEAL_PERIODS } from '../constants/scheduling.constants.js';
import { isBusinessDate } from '../utils/scheduling/businessTime.js';

const offeringSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    variantId: { type: String, required: true, maxlength: 64 },
    displayOrder: {
      type: Number,
      required: true,
      min: 0,
      max: 1000,
      validate: Number.isSafeInteger,
    },
  },
  { _id: false, strict: 'throw' },
);

const schema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['recurring', 'date'], required: true },
    weekday: { type: Number, min: 0, max: 6, validate: Number.isSafeInteger },
    deliveryDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/u, validate: isBusinessDate },
    mealPeriod: { type: String, enum: MEAL_PERIODS, required: true },
    status: {
      type: String,
      enum: ['draft', 'published', 'withdrawn', 'superseded'],
      required: true,
    },
    effective: { type: Boolean, required: true, default: false },
    offerings: {
      type: [offeringSchema],
      required: true,
      default: [],
      validate: (items) => items.length <= 30,
    },
    internalReason: { type: String, trim: true, maxlength: 240, select: false },
    customerMessage: { type: String, trim: true, maxlength: 160 },
    publishedAt: { type: Date, default: null },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { collection: 'menuSchedules', timestamps: true, strict: 'throw', optimisticConcurrency: true },
);

schema.index(
  { kind: 1, weekday: 1, deliveryDate: 1, mealPeriod: 1 },
  {
    unique: true,
    partialFilterExpression: { effective: true },
    name: 'menu_one_effective_selection_per_target',
  },
);
schema.index(
  { kind: 1, deliveryDate: 1, mealPeriod: 1, status: 1, effective: 1 },
  { name: 'menu_date_resolution' },
);
schema.index(
  { kind: 1, weekday: 1, mealPeriod: 1, status: 1, effective: 1 },
  { name: 'menu_weekday_resolution' },
);

schema.pre('validate', function validateTarget() {
  if (
    this.kind === 'recurring' &&
    (this.weekday === undefined || this.deliveryDate !== undefined)
  ) {
    this.invalidate(
      'weekday',
      'Recurring menus require a weekday and cannot have a delivery date.',
    );
  }
  if (this.kind === 'date' && (this.deliveryDate === undefined || this.weekday !== undefined)) {
    this.invalidate(
      'deliveryDate',
      'Date menus require a delivery date and cannot have a weekday.',
    );
  }
  const shouldBeEffective =
    this.status === 'published' || (this.status === 'withdrawn' && Boolean(this.publishedAt));
  if (this.effective !== shouldBeEffective) {
    this.invalidate('effective', 'Only published or withdrawn menus can be effective.');
  }
  const refs = this.offerings.map((item) => `${item.productId}:${item.variantId}`);
  if (new Set(refs).size !== refs.length)
    this.invalidate('offerings', 'Menu selections must be unique.');
});

export const MenuSchedule = mongoose.models.MenuSchedule ?? mongoose.model('MenuSchedule', schema);
export default MenuSchedule;
