import mongoose from 'mongoose';
import { AUTH_CONTEXT, AUTH_POLICY, SESSION_STATE } from '../../constants/auth/auth.constants.js';

const schema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, minlength: 32, maxlength: 128 },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    context: { type: String, enum: Object.values(AUTH_CONTEXT), required: true },
    createdAt: { type: Date, required: true, immutable: true },
    lastAuthenticatedAt: { type: Date, required: true },
    absoluteExpiresAt: { type: Date, required: true, immutable: true },
    state: {
      type: String,
      enum: Object.values(SESSION_STATE),
      default: SESSION_STATE.ACTIVE,
      required: true,
    },
    credentialVersion: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    csrfVersion: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    revokedAt: { type: Date, default: null },
    revocationReason: {
      type: String,
      enum: [
        'logout',
        'logout_all',
        'password_change',
        'password_reset',
        'account_suspended',
        'credential_change',
        'refresh_reuse',
        'admin_action',
        null,
      ],
      default: null,
    },
    purgeAt: { type: Date, required: true },
  },
  { collection: 'authSessions', timestamps: true, strict: 'throw' },
);

schema.index({ sessionId: 1 }, { unique: true, name: 'auth_session_id_unique' });
schema.index({ userId: 1, context: 1, state: 1 }, { name: 'auth_session_user_context_state' });
schema.index({ absoluteExpiresAt: 1 }, { name: 'auth_session_absolute_expiry' });
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'auth_session_purge_ttl' });
schema.pre('validate', function validateDeadline() {
  if (!this.createdAt || !this.absoluteExpiresAt) return;
  const max =
    (this.context === AUTH_CONTEXT.ADMIN
      ? AUTH_POLICY.ADMIN_SESSION_MAX_AGE_SECONDS
      : AUTH_POLICY.CUSTOMER_SESSION_MAX_AGE_SECONDS) * 1000;
  if (this.absoluteExpiresAt.getTime() - this.createdAt.getTime() !== max)
    throw new Error('Session absolute lifetime violates policy.');
  if (this.purgeAt < this.absoluteExpiresAt)
    throw new Error('Session cleanup cannot precede absolute expiry.');
  if (this.state === SESSION_STATE.REVOKED && !this.revokedAt)
    throw new Error('Revoked sessions require a revocation timestamp.');
  if (this.state !== SESSION_STATE.REVOKED && this.revokedAt)
    throw new Error('Only revoked sessions may have a revocation timestamp.');
  if (this.state === SESSION_STATE.REVOKED && !this.revocationReason)
    throw new Error('Revoked sessions require a safe reason code.');
  if (this.state !== SESSION_STATE.REVOKED && this.revocationReason)
    throw new Error('Only revoked sessions may have a revocation reason.');
});

const immutableSessionPaths = new Set([
  'sessionId',
  'userId',
  'context',
  'createdAt',
  'absoluteExpiresAt',
  'credentialVersion',
]);
const mutableSessionPaths = new Set([
  'state',
  'revokedAt',
  'revocationReason',
  'lastAuthenticatedAt',
  'updatedAt',
]);
function rejectImmutableSessionMutation(update) {
  if (!update || Array.isArray(update)) return true;
  if (
    Object.keys(update).some((path) =>
      [...immutableSessionPaths].some((field) => path === field || path.startsWith(`${field}.`)),
    )
  )
    return true;
  return Object.entries(update).some(([operator, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
    if (
      Object.keys(value).some((path) =>
        [...immutableSessionPaths].some((field) => path === field || path.startsWith(`${field}.`)),
      )
    )
      return true;
    if (operator === '$rename') return true;
    if (operator !== '$set' || Object.keys(value).some((path) => !mutableSessionPaths.has(path))) {
      return true;
    }
    if (
      Object.entries(value).some(([path, fieldValue]) => {
        if (path === 'state')
          return ![SESSION_STATE.REVOKED, SESSION_STATE.EXPIRED].includes(fieldValue);
        if (path === 'revokedAt') return fieldValue !== null && !(fieldValue instanceof Date);
        if (path === 'lastAuthenticatedAt' || path === 'updatedAt')
          return !(fieldValue instanceof Date);
        return path === 'revocationReason' && typeof fieldValue !== 'string';
      })
    )
      return true;
    if (
      value.state === SESSION_STATE.REVOKED &&
      (!(value.revokedAt instanceof Date) || !value.revocationReason)
    ) {
      return true;
    }
    if (
      value.state === SESSION_STATE.EXPIRED &&
      (value.revokedAt instanceof Date ||
        (value.revocationReason && value.revocationReason !== null))
    )
      return true;
    return false;
  });
}
for (const operation of ['updateOne', 'updateMany', 'findOneAndUpdate']) {
  schema.pre(operation, function protectSessionDeadline() {
    if (this.getOptions().upsert || rejectImmutableSessionMutation(this.getUpdate())) {
      throw new Error('Authentication session identity and absolute deadline are immutable.');
    }
  });
}
for (const operation of [
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
]) {
  schema.pre(operation, function prohibitSessionReplacementOrDeletion() {
    throw new Error('Authentication sessions cannot be replaced or deleted through queries.');
  });
}
schema.pre('bulkWrite', function protectSessionBulkWrite(operations) {
  if ((operations ?? []).length > 0) {
    throw new Error('Authentication session bulk writes are prohibited.');
  }
});

export const AuthSession = mongoose.models.AuthSession ?? mongoose.model('AuthSession', schema);
export default AuthSession;
