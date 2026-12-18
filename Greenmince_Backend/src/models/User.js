import mongoose from 'mongoose';
import { USER_ROLE, USER_STATUS } from '../constants/auth/auth.constants.js';
import { normalizeEmail } from '../utils/auth/identityNormalization.js';

const { Schema } = mongoose;
const BCRYPT_HASH_PATTERN = /^\$2[aby]\$(0[4-9]|1[0-5])\$[./A-Za-z0-9]{53}$/;
const passwordMethodSchema = new Schema(
  {
    hash: {
      type: String,
      select: false,
      validate: {
        validator: (value) => BCRYPT_HASH_PATTERN.test(value),
        message: 'Password credential must use a supported bcrypt hash format.',
      },
    },
  },
  { _id: false },
);
const googleMethodSchema = new Schema(
  {
    subject: { type: String, trim: true, minlength: 1, maxlength: 255, select: false },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 100 },
    email: { type: String, required: true, trim: true, maxlength: 254, immutable: true },
    emailNormalized: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
      immutable: true,
    },
    emailVerifiedAt: { type: Date, default: null },
    passwordChangedAt: { type: Date, default: null },
    role: {
      type: String,
      enum: Object.values(USER_ROLE),
      default: USER_ROLE.CUSTOMER,
      required: true,
    },
    status: {
      type: String,
      enum: Object.values(USER_STATUS),
      default: USER_STATUS.PENDING_ACTIVATION,
      required: true,
    },
    credentialVersion: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    authStateVersion: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    purchaseFence: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    authMethods: {
      password: { type: passwordMethodSchema, default: undefined },
      google: { type: googleMethodSchema, default: undefined },
    },
    mobile: { type: String, trim: true, match: /^\+91[6-9]\d{9}$/ },
    mobileVerifiedAt: { type: Date, default: null },
  },
  {
    collection: 'users',
    timestamps: true,
    strict: 'throw',
    toJSON: {
      transform(_doc, ret) {
        delete ret.authMethods;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.authMethods;
        delete ret.__v;
        return ret;
      },
    },
  },
);

userSchema.index({ emailNormalized: 1 }, { unique: true, name: 'users_email_normalized_unique' });
userSchema.index(
  { 'authMethods.google.subject': 1 },
  {
    unique: true,
    partialFilterExpression: { 'authMethods.google.subject': { $type: 'string', $gt: '' } },
    name: 'users_google_subject_unique',
  },
);
userSchema.index({ role: 1, status: 1 });

function validateUserInvariant(user) {
  if (user.emailNormalized !== normalizeEmail(user.email))
    throw new Error('Normalized email must match email.');
  const securityStateChanged =
    user.isNew ||
    ['emailVerifiedAt', 'role', 'status', 'credentialVersion', 'authMethods'].some((field) =>
      user.isModified(field),
    );
  if (!securityStateChanged) return;

  if (
    !user.emailVerifiedAt &&
    [USER_STATUS.ACTIVE].includes(user.status) &&
    user.role === USER_ROLE.CUSTOMER
  ) {
    throw new Error('Customer activation requires verified email.');
  }
  if (user.status === USER_STATUS.ACTIVE) {
    const hasPassword = Boolean(user.authMethods?.password?.hash);
    const hasGoogle = Boolean(user.authMethods?.google?.subject);
    if (!hasPassword && !hasGoogle)
      throw new Error('Active accounts require a usable authentication method.');
    if (!user.emailVerifiedAt) throw new Error('Active accounts require verified email.');
  }
}

function containsEmailMutation(update) {
  if (!update || Array.isArray(update)) return true;
  const protectedPath = (path) =>
    path === 'email' ||
    path.startsWith('email.') ||
    path === 'emailNormalized' ||
    path.startsWith('emailNormalized.');
  if (Object.keys(update).some(protectedPath)) return true;
  return Object.entries(update).some(([operator, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    if (Object.keys(value).some(protectedPath)) return true;
    return operator === '$rename' && Object.values(value).some(protectedPath);
  });
}

const protectedSecurityPath = (path) =>
  [
    'role',
    'status',
    'emailVerifiedAt',
    'credentialVersion',
    'authStateVersion',
    'authMethods',
    'mobileVerifiedAt',
  ].some((protectedPath) => path === protectedPath || path.startsWith(`${protectedPath}.`));

function isAuthStateFenceOnly(update) {
  if (!update || Array.isArray(update)) return false;
  const operators = Object.keys(update);
  if (operators.some((operator) => !['$inc', '$set'].includes(operator))) return false;
  const increment = update.$inc;
  const timestamp = update.$set;
  return (
    increment &&
    typeof increment === 'object' &&
    Object.keys(increment).length === 1 &&
    increment.authStateVersion === 1 &&
    (!timestamp ||
      (typeof timestamp === 'object' &&
        Object.keys(timestamp).length === 1 &&
        timestamp.updatedAt instanceof Date))
  );
}

function containsSecurityMutation(update) {
  if (!update || Array.isArray(update)) return true;
  if (Object.keys(update).some(protectedSecurityPath)) return true;
  return Object.entries(update).some(([operator, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    if (Object.keys(value).some(protectedSecurityPath)) return true;
    return operator === '$rename' && Object.values(value).some(protectedSecurityPath);
  });
}

userSchema.pre('validate', function validateUser() {
  validateUserInvariant(this);
});
userSchema.pre('save', function protectIdentity() {
  if (this.isNew) return;
  if (this.isModified('email') || this.isModified('emailNormalized'))
    throw new Error('Verified email identity is immutable.');
});
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
]) {
  userSchema.pre(operation, function protectQueryUpdate() {
    const update = this.getUpdate();
    if (this.getOptions().upsert) throw new Error('User upserts are prohibited.');
    if (
      operation.includes('Replace') ||
      operation === 'replaceOne' ||
      containsEmailMutation(update)
    ) {
      throw new Error('User identity updates are prohibited through query mutation.');
    }
    if (Array.isArray(update)) throw new Error('User update pipelines are prohibited.');
    if (containsSecurityMutation(update) && !isAuthStateFenceOnly(update)) {
      throw new Error('Security-sensitive user state requires validated document persistence.');
    }
  });
}
for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete', 'findOneAndRemove']) {
  userSchema.pre(operation, function prohibitUserDeletion() {
    throw new Error('User deletion is prohibited; use an audited account-state transition.');
  });
}
userSchema.pre('bulkWrite', function protectBulkWrite(operations) {
  if ((operations ?? []).length > 0) {
    throw new Error('User bulk writes are prohibited; use validated document persistence.');
  }
});

export const User = mongoose.models.User ?? mongoose.model('User', userSchema);
export default User;
