import mongoose from 'mongoose';
import { RATE_LIMIT_SCOPE } from '../../constants/auth/auth.constants.js';

const schema = new mongoose.Schema(
  {
    counterId: { type: String, required: true, match: /^[A-Za-z0-9_-]{43}$/, select: false },
    scope: { type: String, enum: Object.values(RATE_LIMIT_SCOPE), required: true },
    action: { type: String, required: true, minlength: 1, maxlength: 64 },
    subjectDigest: { type: String, required: true, match: /^[A-Za-z0-9_-]{43}$/, select: false },
    attemptCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: Number.isSafeInteger,
    },
    windowStart: { type: Date, required: true, immutable: true },
    windowEnd: { type: Date, required: true, immutable: true },
    blockedUntil: { type: Date, default: null },
    purgeAt: { type: Date, required: true },
  },
  {
    collection: 'authRateLimits',
    timestamps: true,
    strict: 'throw',
    toJSON: {
      transform(_doc, ret) {
        delete ret.counterId;
        delete ret.subjectDigest;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.counterId;
        delete ret.subjectDigest;
        delete ret.__v;
        return ret;
      },
    },
  },
);

schema.index({ counterId: 1 }, { unique: true, name: 'auth_rate_limit_counter_unique' });
schema.index({ scope: 1, action: 1, windowEnd: 1 }, { name: 'auth_rate_limit_window_lookup' });
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'auth_rate_limit_purge_ttl' });
schema.pre('validate', function validateWindow() {
  if (this.windowEnd <= this.windowStart || this.purgeAt < this.windowEnd)
    throw new Error('Rate limit window or retention deadline is invalid.');
  if (this.blockedUntil && this.blockedUntil > this.purgeAt)
    throw new Error('Rate limit block cannot outlive its cleanup retention.');
});

const immutableCounterPaths = new Set([
  'counterId',
  'scope',
  'action',
  'subjectDigest',
  'windowStart',
  'windowEnd',
  'purgeAt',
]);
function hasCounterIdentityMutation(update) {
  if (!update || Array.isArray(update)) return true;
  if (Object.keys(update).some((path) => immutableCounterPaths.has(path))) return true;
  for (const [operator, value] of Object.entries(update)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
    if (Object.keys(value).some((path) => immutableCounterPaths.has(path))) return true;
    if (operator === '$inc') {
      if (Object.entries(value).some(([path, amount]) => path !== 'attemptCount' || amount !== 1))
        return true;
      continue;
    }
    if (operator !== '$set') return true;
    if (
      Object.entries(value).some(([path, fieldValue]) => {
        if (path === 'blockedUntil') return fieldValue !== null && !(fieldValue instanceof Date);
        if (path === 'updatedAt') return !(fieldValue instanceof Date);
        return true;
      })
    )
      return true;
  }
  return false;
}
for (const operation of ['updateOne', 'findOneAndUpdate']) {
  schema.pre(operation, function protectCounterIdentity() {
    if (this.getOptions().upsert || hasCounterIdentityMutation(this.getUpdate())) {
      throw new Error('Rate-limit counter identity and window are immutable.');
    }
  });
}
for (const operation of [
  'updateMany',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
]) {
  schema.pre(operation, function prohibitCounterBulkMutation() {
    throw new Error('Rate-limit counters require single-window atomic updates.');
  });
}
schema.pre('bulkWrite', function protectRateLimitBulkWrite(operations) {
  if ((operations ?? []).length > 0) {
    throw new Error('Rate-limit bulk writes are prohibited; use atomic window operations.');
  }
});

export const AuthRateLimit =
  mongoose.models.AuthRateLimit ?? mongoose.model('AuthRateLimit', schema);
export default AuthRateLimit;
