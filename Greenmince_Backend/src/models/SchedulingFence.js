import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    _id: { type: String, enum: ['scheduling'], required: true },
    version: { type: Number, min: 0, default: 0, validate: Number.isSafeInteger },
    checkoutFence: { type: Number, min: 0, default: 0, validate: Number.isSafeInteger },
  },
  { collection: 'schedulingFences', strict: 'throw', versionKey: false },
);

export const SchedulingFence =
  mongoose.models.SchedulingFence ?? mongoose.model('SchedulingFence', schema);
export default SchedulingFence;
