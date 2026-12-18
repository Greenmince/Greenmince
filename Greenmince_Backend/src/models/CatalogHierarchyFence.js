import mongoose from 'mongoose';

const catalogHierarchyFenceSchema = new mongoose.Schema(
  {
    _id: { type: String, enum: ['category-hierarchy'], required: true },
    version: { type: Number, min: 0, default: 0, validate: Number.isSafeInteger },
    checkoutFence: { type: Number, min: 0, default: 0, validate: Number.isSafeInteger },
  },
  { collection: 'catalogHierarchyFences', strict: 'throw', versionKey: false },
);

export const CatalogHierarchyFence =
  mongoose.models.CatalogHierarchyFence ??
  mongoose.model('CatalogHierarchyFence', catalogHierarchyFenceSchema);
export default CatalogHierarchyFence;
