import mongoose from 'mongoose';

const catalogMediaSchema = new mongoose.Schema(
  {
    assetId: {
      type: String,
      required: true,
      immutable: true,
      unique: true,
      match: /^gm_[0-9a-f-]{36}$/iu,
    },
    provider: { type: String, enum: ['local'], required: true, immutable: true },
    storageKey: { type: String, required: true, maxlength: 512 },
    contentType: { type: String, enum: ['image/webp'], required: true, immutable: true },
    sizeBytes: { type: Number, required: true, min: 1, max: 20 * 1024 * 1024 },
    width: { type: Number, required: true, min: 1, max: 12000, validate: Number.isSafeInteger },
    height: { type: Number, required: true, min: 1, max: 12000, validate: Number.isSafeInteger },
    uploaderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    status: {
      type: String,
      enum: ['staged', 'attached', 'deleting'],
      required: true,
      default: 'staged',
    },
    resourceType: { type: String, enum: ['category', 'product'], default: null },
    resourceId: { type: mongoose.Schema.Types.ObjectId, default: null },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 24 * 60 * 60 * 1000) },
  },
  { collection: 'catalog_media', timestamps: true, strict: 'throw' },
);

catalogMediaSchema.index({ resourceType: 1, resourceId: 1, status: 1 });

export const CatalogMedia =
  mongoose.models.CatalogMedia ?? mongoose.model('CatalogMedia', catalogMediaSchema);
export default CatalogMedia;
