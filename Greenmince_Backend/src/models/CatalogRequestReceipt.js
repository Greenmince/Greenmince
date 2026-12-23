import mongoose from 'mongoose';

const catalogRequestReceiptSchema = new mongoose.Schema(
  {
    administratorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    operation: { type: String, required: true, immutable: true },
    keyDigest: { type: String, required: true, immutable: true, match: /^[a-f\d]{64}$/u },
    intentDigest: { type: String, required: true, immutable: true, match: /^[a-f\d]{64}$/u },
    resourceId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
    outcome: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'catalog_request_receipts', timestamps: true, strict: 'throw' },
);

catalogRequestReceiptSchema.index(
  { administratorId: 1, operation: 1, keyDigest: 1 },
  { unique: true, name: 'catalog_request_receipt_identity' },
);
catalogRequestReceiptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const CatalogRequestReceipt =
  mongoose.models.CatalogRequestReceipt ??
  mongoose.model('CatalogRequestReceipt', catalogRequestReceiptSchema);
export default CatalogRequestReceipt;
