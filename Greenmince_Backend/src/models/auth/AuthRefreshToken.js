import mongoose from 'mongoose';
import { REFRESH_TOKEN_STATE } from '../../constants/auth/auth.constants.js';

const schema = new mongoose.Schema(
  {
    tokenId: { type: String, required: true, minlength: 32, maxlength: 128 },
    sessionId: { type: String, required: true, minlength: 32, maxlength: 128 },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    tokenDigest: {
      type: String,
      required: true,
      select: false,
      match: /^[A-Za-z0-9_-]{43}$/,
    },
    issuedAt: { type: Date, required: true, immutable: true },
    expiresAt: { type: Date, required: true, immutable: true },
    state: { type: String, enum: Object.values(REFRESH_TOKEN_STATE), required: true },
    consumedAt: { type: Date, default: null },
    replacementTokenId: { type: String, default: null, maxlength: 128 },
    purgeAt: { type: Date, required: true },
  },
  {
    collection: 'authRefreshTokens',
    timestamps: true,
    strict: 'throw',
    toJSON: {
      transform(_doc, ret) {
        delete ret.tokenDigest;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.tokenDigest;
        delete ret.__v;
        return ret;
      },
    },
  },
);

schema.index({ tokenId: 1 }, { unique: true, name: 'auth_refresh_token_id_unique' });
schema.index({ tokenDigest: 1 }, { unique: true, name: 'auth_refresh_digest_unique' });
schema.index(
  { sessionId: 1, state: 1 },
  {
    unique: true,
    partialFilterExpression: { state: 'current' },
    name: 'auth_refresh_one_current_per_session',
  },
);
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'auth_refresh_purge_ttl' });
schema.pre('validate', function validateRetention() {
  if (this.issuedAt && this.expiresAt && this.expiresAt <= this.issuedAt)
    throw new Error('Refresh-token expiry must be later than issuance.');
  if (this.purgeAt && this.expiresAt && this.purgeAt < this.expiresAt) {
    throw new Error('Refresh token cleanup cannot precede logical expiry.');
  }
  if (this.state === REFRESH_TOKEN_STATE.CURRENT && this.consumedAt)
    throw new Error('Current refresh tokens cannot be marked consumed.');
  if (this.state === REFRESH_TOKEN_STATE.CURRENT && this.replacementTokenId)
    throw new Error('Current refresh tokens cannot have a replacement token.');
  if (this.state === REFRESH_TOKEN_STATE.CONSUMED && !this.consumedAt)
    throw new Error('Consumed refresh tokens require a consumption timestamp.');
  if (this.state === REFRESH_TOKEN_STATE.CONSUMED && !this.replacementTokenId)
    throw new Error('Consumed refresh tokens require a replacement reference.');
});

const immutableRefreshPaths = new Set([
  'tokenId',
  'sessionId',
  'userId',
  'tokenDigest',
  'issuedAt',
  'expiresAt',
]);
function hasImmutableRefreshMutation(update) {
  if (!update || Array.isArray(update)) return true;
  if (
    Object.keys(update).some((path) =>
      [...immutableRefreshPaths].some((field) => path === field || path.startsWith(`${field}.`)),
    )
  )
    return true;
  for (const [operator, value] of Object.entries(update)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
    if (
      Object.keys(value).some((path) =>
        [...immutableRefreshPaths].some((field) => path === field || path.startsWith(`${field}.`)),
      )
    )
      return true;
    if (operator !== '$set') return true;
    const mutable = new Set(['state', 'consumedAt', 'replacementTokenId', 'updatedAt']);
    if (Object.keys(value).some((path) => !mutable.has(path))) return true;
    if (
      Object.entries(value).some(([path, fieldValue]) => {
        if (path === 'state')
          return ![REFRESH_TOKEN_STATE.CONSUMED, REFRESH_TOKEN_STATE.REVOKED].includes(fieldValue);
        if (path === 'consumedAt') return !(fieldValue instanceof Date);
        if (path === 'replacementTokenId') return typeof fieldValue !== 'string';
        return path === 'updatedAt' && !(fieldValue instanceof Date);
      })
    )
      return true;
    if (
      value.state === REFRESH_TOKEN_STATE.CONSUMED &&
      (!(value.consumedAt instanceof Date) || !value.replacementTokenId)
    )
      return true;
  }
  return false;
}
for (const operation of ['updateOne', 'findOneAndUpdate']) {
  schema.pre(operation, function protectRefreshBinding() {
    if (this.getOptions().upsert || hasImmutableRefreshMutation(this.getUpdate())) {
      throw new Error('Refresh-token identity, digest and lifetime are immutable.');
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
  schema.pre(operation, function prohibitRefreshHistoryMutation() {
    throw new Error('Refresh-token history requires single-record state transitions.');
  });
}
schema.pre('bulkWrite', function protectRefreshBulkWrite(operations) {
  if ((operations ?? []).length > 0) {
    throw new Error(
      'Refresh-token bulk writes are prohibited; use single-record atomic transitions.',
    );
  }
});

export const AuthRefreshToken =
  mongoose.models.AuthRefreshToken ?? mongoose.model('AuthRefreshToken', schema);
export default AuthRefreshToken;
