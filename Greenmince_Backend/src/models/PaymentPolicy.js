import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    _id: { type: String, required: true, enum: ['primary'] },
    configured: { type: Boolean, required: true, default: false },
    onlineEnabled: { type: Boolean, required: true, default: false },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    checkoutFence: { type: Number, required: true, default: 0, validate: Number.isSafeInteger },
  },
  {
    collection: 'paymentPolicies',
    timestamps: true,
    strict: 'throw',
    optimisticConcurrency: true,
  },
);

schema.pre('validate', function validatePolicy() {
  if (!this.configured && this.onlineEnabled)
    this.invalidate('configured', 'Unconfigured payment policy cannot enable payment methods.');
});
for (const operation of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne'])
  schema.pre(operation, function requirePaymentPolicyTransaction() {
    if (!this.getOptions().session?.inTransaction())
      throw new Error('Payment policy changes require a MongoDB transaction.');
  });

export const PaymentPolicy =
  mongoose.models.PaymentPolicy ?? mongoose.model('PaymentPolicy', schema);
export default PaymentPolicy;
