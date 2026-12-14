import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MEAL_PERIODS, WEEKLY_PACKAGE_LIMITS } from '../constants/scheduling.constants.js';

const schema = new mongoose.Schema(
  {
    packageId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      default: randomUUID,
      match: /^[0-9a-f-]{36}$/iu,
    },
    mealPeriod: { type: String, enum: MEAL_PERIODS, required: true, immutable: true },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: WEEKLY_PACKAGE_LIMITS.name,
    },
    description: {
      type: String,
      trim: true,
      maxlength: WEEKLY_PACKAGE_LIMITS.description,
      default: '',
    },
    pricePaise: {
      type: Number,
      required: true,
      min: 1,
      max: WEEKLY_PACKAGE_LIMITS.pricePaise,
      validate: Number.isSafeInteger,
    },
    status: {
      type: String,
      enum: ['draft', 'active', 'archived'],
      required: true,
      default: 'draft',
    },
    available: { type: Boolean, required: true, default: true },
    archivedAt: { type: Date, default: null },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  {
    collection: 'weeklyMealPackages',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
  },
);
schema.index({ status: 1, mealPeriod: 1 }, { name: 'weekly_package_public_lookup' });
schema.index(
  { mealPeriod: 1 },
  {
    unique: true,
    partialFilterExpression: { archivedAt: null },
    name: 'weekly_packages_one_nonarchived_per_period',
  },
);
schema.pre('validate', function validateArchive() {
  if (this.status === 'archived' && this.available)
    this.invalidate('available', 'Archived packages cannot be available.');
  if (this.status === 'archived' && !this.archivedAt) this.archivedAt = new Date();
  if (this.status !== 'archived' && this.archivedAt)
    this.invalidate('status', 'Archived packages cannot be reactivated.');
});
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
]) {
  schema.pre(operation, function requireValidatedDocumentSave() {
    throw new Error(
      'Weekly package mutations require validated document saves with optimistic concurrency.',
    );
  });
}
for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  schema.pre(operation, function prohibitDeletion() {
    throw new Error('Weekly packages are archived and cannot be physically deleted.');
  });
}

export const WeeklyMealPackage =
  mongoose.models.WeeklyMealPackage ?? mongoose.model('WeeklyMealPackage', schema);
export default WeeklyMealPackage;
