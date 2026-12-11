import mongoose from 'mongoose';
import {
  AUTH_CONTEXT,
  AUTH_POLICY,
  PENDING_REGISTRATION_STATE,
} from '../../constants/auth/auth.constants.js';

const schema = new mongoose.Schema(
  {
    registrationId: { type: String, required: true, minlength: 32, maxlength: 128 },
    context: {
      type: String,
      enum: Object.values(AUTH_CONTEXT),
      default: AUTH_CONTEXT.CUSTOMER,
      immutable: true,
    },
    emailNormalized: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
      immutable: true,
    },
    email: { type: String, required: true, trim: true, maxlength: 254, immutable: true },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
      immutable: true,
    },
    mobile: { type: String, match: /^\+91[6-9]\d{9}$/, immutable: true },
    passwordHash: {
      type: String,
      required: true,
      select: false,
      match: /^\$2[aby]\$(0[4-9]|1[0-5])\$[./A-Za-z0-9]{53}$/,
      immutable: true,
    },
    credentialBindingDigest: {
      type: String,
      required: true,
      select: false,
      match: /^[A-Za-z0-9_-]{43}$/,
      immutable: true,
    },
    preAuthContextDigest: {
      type: String,
      required: true,
      select: false,
      match: /^[A-Za-z0-9_-]{43}$/,
      immutable: true,
    },
    currentChallengeId: { type: String, required: true, minlength: 32, maxlength: 128 },
    revision: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger,
      immutable: true,
    },
    state: {
      type: String,
      enum: Object.values(PENDING_REGISTRATION_STATE),
      default: PENDING_REGISTRATION_STATE.PENDING,
      required: true,
    },
    expiresAt: { type: Date, required: true, immutable: true },
    purgeAt: { type: Date, required: true },
  },
  {
    collection: 'pendingRegistrations',
    timestamps: true,
    strict: 'throw',
    toJSON: {
      transform(_doc, ret) {
        for (const field of ['passwordHash', 'credentialBindingDigest', 'preAuthContextDigest']) {
          delete ret[field];
        }
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        for (const field of ['passwordHash', 'credentialBindingDigest', 'preAuthContextDigest']) {
          delete ret[field];
        }
        delete ret.__v;
        return ret;
      },
    },
  },
);

schema.index({ registrationId: 1 }, { unique: true, name: 'pending_registration_id_unique' });
schema.index(
  { preAuthContextDigest: 1, state: 1, expiresAt: 1 },
  { name: 'pending_registration_context_state' },
);
schema.index({ emailNormalized: 1, createdAt: -1 }, { name: 'pending_registration_email_lookup' });
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'pending_registration_purge_ttl' });
schema.pre('validate', function validateLifetime() {
  if (this.context === AUTH_CONTEXT.CUSTOMER && !this.mobile) {
    throw new Error('Customer pending registration requires a mobile number.');
  }
  if (this.isNew && this.expiresAt && this.createdAt) {
    const lifetime = this.expiresAt.getTime() - this.createdAt.getTime();
    if (lifetime !== AUTH_POLICY.PENDING_REGISTRATION_TTL_SECONDS * 1000) {
      throw new Error('Pending registration must expire exactly 30 minutes after creation.');
    }
    if (this.state !== PENDING_REGISTRATION_STATE.PENDING)
      throw new Error('New pending registrations must begin in pending state.');
  }
  if (this.expiresAt && this.purgeAt && this.purgeAt < this.expiresAt) {
    throw new Error('Pending registration cleanup cannot precede logical expiry.');
  }
});
schema.pre('save', function protectRegistrationBinding() {
  if (
    !this.isNew &&
    [
      'emailNormalized',
      'context',
      'email',
      'name',
      'mobile',
      'passwordHash',
      'credentialBindingDigest',
      'preAuthContextDigest',
      'revision',
      'expiresAt',
    ].some((field) => this.isModified(field))
  ) {
    throw new Error('Pending registration credentials and parent deadline are immutable.');
  }
});

const mutablePendingRegistrationPaths = new Set(['currentChallengeId', 'state', 'updatedAt']);
function isSafePendingTransition(update) {
  if (!update || Array.isArray(update)) return false;
  const validShape = Object.entries(update).every(
    ([operator, value]) =>
      operator === '$set' &&
      value &&
      typeof value === 'object' &&
      Object.entries(value).every(([path, fieldValue]) => {
        if (!mutablePendingRegistrationPaths.has(path)) return false;
        if (path === 'state') {
          return [PENDING_REGISTRATION_STATE.CONSUMED, PENDING_REGISTRATION_STATE.EXPIRED].includes(
            fieldValue,
          );
        }
        if (path === 'currentChallengeId') return /^[A-Za-z0-9_-]{32,128}$/.test(fieldValue);
        return path === 'updatedAt' && fieldValue instanceof Date;
      }),
  );
  return validShape;
}
for (const operation of ['updateOne', 'findOneAndUpdate']) {
  schema.pre(operation, function protectRegistrationBinding() {
    if (this.getOptions().upsert || !isSafePendingTransition(this.getUpdate())) {
      throw new Error('Pending registration credentials and parent expiry are immutable.');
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
  schema.pre(operation, function prohibitRegistrationReplacement() {
    throw new Error('Pending registration changes require a single-record conditional transition.');
  });
}
schema.pre('bulkWrite', function protectRegistrationBulkWrite(operations) {
  if ((operations ?? []).length > 0) {
    throw new Error('Pending registration bulk writes are prohibited; use validated documents.');
  }
});

export const PendingRegistration =
  mongoose.models.PendingRegistration ?? mongoose.model('PendingRegistration', schema);
export default PendingRegistration;
