import mongoose from 'mongoose';
import {
  AUTH_CONTEXT,
  CHALLENGE_PURPOSE,
  CHALLENGE_STATE,
  EMAIL_OTP_PURPOSES,
  AUTH_POLICY,
} from '../../constants/auth/auth.constants.js';

const schema = new mongoose.Schema(
  {
    challengeId: { type: String, required: true, minlength: 32, maxlength: 128 },
    purpose: { type: String, enum: Object.values(CHALLENGE_PURPOSE), required: true },
    context: { type: String, enum: Object.values(AUTH_CONTEXT), default: null },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    emailNormalized: { type: String, lowercase: true, trim: true, maxlength: 254 },
    sessionId: { type: String, default: null, minlength: 32, maxlength: 128 },
    browserContextDigest: { type: String, select: false, match: /^[A-Za-z0-9_-]{43}$/ },
    parentChallengeId: { type: String, default: null, maxlength: 128 },
    pendingRegistrationId: { type: String, default: null, maxlength: 128 },
    registrationRevision: { type: Number, min: 0, validate: Number.isSafeInteger },
    pendingGoogleSubject: { type: String, select: false, maxlength: 255 },
    pendingGoogleEmail: { type: String, maxlength: 254 },
    pendingGoogleName: { type: String, maxlength: 100 },
    synthetic: { type: Boolean, default: false },
    credentialVersion: { type: Number, min: 0, validate: Number.isSafeInteger },
    authorizedOperation: {
      type: String,
      enum: ['link_google', 'unlink_google', 'set_password', 'change_password'],
    },
    secretDigest: { type: String, select: false, match: /^[A-Za-z0-9_-]{43}$/ },
    state: {
      type: String,
      enum: Object.values(CHALLENGE_STATE),
      default: CHALLENGE_STATE.ACTIVE,
      required: true,
    },
    attemptCount: {
      type: Number,
      default: 0,
      min: 0,
      max: AUTH_POLICY.OTP_MAX_ATTEMPTS,
      validate: Number.isSafeInteger,
    },
    maxAttempts: {
      type: Number,
      default: AUTH_POLICY.OTP_MAX_ATTEMPTS,
      min: 1,
      max: AUTH_POLICY.OTP_MAX_ATTEMPTS,
    },
    issuedAt: { type: Date, required: true, immutable: true },
    expiresAt: { type: Date, required: true, immutable: true },
    consumedAt: { type: Date, default: null },
    revision: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    purgeAt: { type: Date, required: true },
  },
  {
    collection: 'authChallenges',
    timestamps: true,
    strict: 'throw',
    toJSON: {
      transform(_doc, ret) {
        for (const field of ['secretDigest', 'browserContextDigest', 'pendingGoogleSubject']) {
          delete ret[field];
        }
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        for (const field of ['secretDigest', 'browserContextDigest', 'pendingGoogleSubject']) {
          delete ret[field];
        }
        delete ret.__v;
        return ret;
      },
    },
  },
);

schema.index({ challengeId: 1 }, { unique: true, name: 'auth_challenge_id_unique' });
schema.index(
  { purpose: 1, state: 1, expiresAt: 1 },
  { name: 'auth_challenge_purpose_state_expiry' },
);
schema.index({ userId: 1, purpose: 1, state: 1 }, { name: 'auth_challenge_user_purpose_state' });
schema.index(
  { parentChallengeId: 1, purpose: 1, state: 1 },
  { name: 'auth_challenge_parent_purpose_state' },
);
schema.index(
  { pendingRegistrationId: 1, registrationRevision: 1 },
  { name: 'auth_challenge_registration_revision' },
);
schema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'auth_challenge_purge_ttl' });

schema.pre('validate', function validatePurposeFields() {
  if (!this.issuedAt || !this.expiresAt) {
    throw new Error('Authentication challenges require issuance and expiry timestamps.');
  }
  if (this.issuedAt && this.expiresAt && this.expiresAt <= this.issuedAt) {
    throw new Error('Challenge expiry must be later than issuance.');
  }
  if (this.purgeAt && this.expiresAt && this.purgeAt < this.expiresAt) {
    throw new Error('Challenge cleanup cannot precede logical expiry.');
  }
  const otp = EMAIL_OTP_PURPOSES.includes(this.purpose);
  if (this.state === CHALLENGE_STATE.CONSUMED && !this.consumedAt) {
    throw new Error('Consumed challenges require a consumption timestamp.');
  }
  if (this.state !== CHALLENGE_STATE.CONSUMED && this.consumedAt) {
    throw new Error('Only consumed challenges may have a consumption timestamp.');
  }
  if (this.attemptCount > this.maxAttempts) {
    throw new Error('Challenge attempts cannot exceed its configured maximum.');
  }
  if (this.state === CHALLENGE_STATE.LOCKED && this.attemptCount < this.maxAttempts) {
    throw new Error('Locked challenges must have exhausted their attempts.');
  }
  if (otp && (!this.emailNormalized || !this.secretDigest || !this.browserContextDigest))
    throw new Error('Email OTP challenge requires email, protected digest and browser binding.');
  if (
    otp &&
    this.expiresAt.getTime() - this.issuedAt.getTime() !== AUTH_POLICY.OTP_TTL_SECONDS * 1000
  )
    throw new Error('Email OTP lifetime must be exactly 300 seconds.');
  if (
    [CHALLENGE_PURPOSE.REGISTRATION_OTP, CHALLENGE_PURPOSE.ADMIN_EMAIL_VERIFICATION_OTP].includes(
      this.purpose,
    ) &&
    (!this.pendingRegistrationId || !Number.isSafeInteger(this.registrationRevision))
  )
    throw new Error('Registration OTP requires exact registration revision binding.');
  if (this.purpose === CHALLENGE_PURPOSE.REGISTRATION_OTP && this.context !== AUTH_CONTEXT.CUSTOMER)
    throw new Error('Registration OTP must use customer context.');
  if (
    this.purpose === CHALLENGE_PURPOSE.ADMIN_EMAIL_VERIFICATION_OTP &&
    this.context !== AUTH_CONTEXT.ADMIN
  ) {
    throw new Error('Administrator registration OTP must use administrator context.');
  }
  if (
    this.purpose === CHALLENGE_PURPOSE.GOOGLE_EMAIL_VERIFICATION_OTP &&
    (this.context !== AUTH_CONTEXT.CUSTOMER || !this.parentChallengeId)
  )
    throw new Error('Google email verification OTP requires a customer pending-identity parent.');
  if (
    this.purpose === CHALLENGE_PURPOSE.PASSWORD_RESET_OTP &&
    this.context !== AUTH_CONTEXT.CUSTOMER
  )
    throw new Error('Customer password reset OTP must use customer context.');
  if (
    [CHALLENGE_PURPOSE.PASSWORD_RESET_OTP, CHALLENGE_PURPOSE.ADMIN_PASSWORD_RESET_OTP].includes(
      this.purpose,
    ) &&
    (!this.parentChallengeId || (!this.userId && !this.synthetic))
  )
    throw new Error('Recovery OTP requires an account and parent recovery challenge.');
  if (
    this.purpose === CHALLENGE_PURPOSE.PENDING_GOOGLE_IDENTITY &&
    (!this.pendingGoogleSubject ||
      !this.pendingGoogleEmail ||
      !this.pendingGoogleName ||
      !this.browserContextDigest ||
      this.context !== AUTH_CONTEXT.CUSTOMER)
  )
    throw new Error('Pending Google identity requires verified identity and browser binding.');
  if (
    this.purpose === CHALLENGE_PURPOSE.PENDING_GOOGLE_IDENTITY &&
    this.expiresAt.getTime() - this.issuedAt.getTime() !==
      AUTH_POLICY.RECOVERY_PARENT_TTL_SECONDS * 1000
  )
    throw new Error('Pending Google identity lifetime must be 30 minutes.');
  if (
    this.purpose === CHALLENGE_PURPOSE.RECOVERY_PARENT &&
    (!this.emailNormalized || !this.browserContextDigest || !this.context)
  )
    throw new Error('Recovery parent requires normalized email, browser binding and expiry.');
  if (
    this.purpose === CHALLENGE_PURPOSE.RECOVERY_PARENT &&
    ![AUTH_CONTEXT.CUSTOMER, AUTH_CONTEXT.ADMIN].includes(this.context)
  )
    throw new Error('Recovery parent requires an explicit authentication context.');
  if (
    this.purpose === CHALLENGE_PURPOSE.ACCOUNT_LINK &&
    !Number.isSafeInteger(this.credentialVersion)
  )
    throw new Error('Account linking requires credential-version binding.');
  if (this.synthetic && this.userId)
    throw new Error('Synthetic recovery contexts cannot reference a user.');
  if (
    this.synthetic &&
    ![
      CHALLENGE_PURPOSE.RECOVERY_PARENT,
      CHALLENGE_PURPOSE.PASSWORD_RESET_OTP,
      CHALLENGE_PURPOSE.ADMIN_PASSWORD_RESET_OTP,
    ].includes(this.purpose)
  )
    throw new Error('Only recovery parent challenges may be synthetic.');
  if (
    this.purpose === CHALLENGE_PURPOSE.RESET_AUTHORIZATION &&
    (!this.userId ||
      !this.parentChallengeId ||
      !this.browserContextDigest ||
      !this.context ||
      !Number.isSafeInteger(this.credentialVersion))
  )
    throw new Error('Reset authorization requires user, parent and credential version.');
  if (
    this.purpose === CHALLENGE_PURPOSE.RESET_AUTHORIZATION &&
    this.expiresAt.getTime() - this.issuedAt.getTime() >
      AUTH_POLICY.RESET_AUTHORIZATION_TTL_SECONDS * 1000
  )
    throw new Error('Reset authorization cannot exceed 15 minutes.');
  if (
    this.purpose === CHALLENGE_PURPOSE.RECENT_REAUTHENTICATION &&
    (!this.userId ||
      !this.sessionId ||
      !this.browserContextDigest ||
      !this.context ||
      !this.authorizedOperation ||
      !Number.isSafeInteger(this.credentialVersion))
  )
    throw new Error('Reauthentication requires user, session, operation and credential version.');
  if (
    this.purpose === CHALLENGE_PURPOSE.ACCOUNT_LINK &&
    (!this.userId ||
      !this.sessionId ||
      !this.authorizedOperation ||
      !this.browserContextDigest ||
      !Number.isSafeInteger(this.credentialVersion) ||
      this.context !== AUTH_CONTEXT.CUSTOMER ||
      !['link_google', 'unlink_google'].includes(this.authorizedOperation))
  )
    throw new Error('Account linking requires user, session, operation and browser binding.');
  if (
    this.purpose === CHALLENGE_PURPOSE.GOOGLE_NONCE &&
    (!this.browserContextDigest || !this.secretDigest || this.context !== AUTH_CONTEXT.CUSTOMER)
  )
    throw new Error('Google nonce requires browser binding and protected nonce digest.');
  if (
    this.purpose === CHALLENGE_PURPOSE.GOOGLE_NONCE &&
    this.expiresAt.getTime() - this.issuedAt.getTime() !==
      AUTH_POLICY.GOOGLE_NONCE_TTL_SECONDS * 1000
  )
    throw new Error('Google nonce lifetime must be five minutes.');
  if (
    this.purpose === CHALLENGE_PURPOSE.PRE_AUTH_CONTEXT &&
    (!this.secretDigest || !this.context || !this.expiresAt || !this.issuedAt)
  )
    throw new Error('Pre-authentication context requires a protected cookie binding and expiry.');
  if (
    [CHALLENGE_PURPOSE.PRE_AUTH_CONTEXT, CHALLENGE_PURPOSE.RECOVERY_PARENT].includes(
      this.purpose,
    ) &&
    this.expiresAt.getTime() - this.issuedAt.getTime() !==
      AUTH_POLICY.PRE_AUTH_CONTEXT_TTL_SECONDS * 1000
  )
    throw new Error('Pre-authentication and recovery contexts must expire after 30 minutes.');
  if (
    this.purpose === CHALLENGE_PURPOSE.RECENT_REAUTHENTICATION &&
    this.expiresAt.getTime() - this.issuedAt.getTime() !==
      AUTH_POLICY.RECENT_REAUTHORIZATION_TTL_SECONDS * 1000
  )
    throw new Error('Recent reauthentication lifetime must be five minutes.');
  if (
    this.purpose === CHALLENGE_PURPOSE.ADMIN_PASSWORD_RESET_OTP &&
    this.context !== AUTH_CONTEXT.ADMIN
  )
    throw new Error('Administrator recovery OTP must use administrator context.');
  if (
    this.purpose === CHALLENGE_PURPOSE.ADMIN_EMAIL_VERIFICATION_OTP &&
    (this.context !== AUTH_CONTEXT.ADMIN || !this.pendingRegistrationId)
  )
    throw new Error('Administrator registration OTP must bind a pending registration.');
});

const mutableChallengePaths = new Set([
  'state',
  'attemptCount',
  'consumedAt',
  'revision',
  'updatedAt',
]);
function isBoundedChallengeTransition(update) {
  if (!update || Array.isArray(update)) return false;
  for (const [operator, values] of Object.entries(update)) {
    if (!['$set', '$inc'].includes(operator) || !values || typeof values !== 'object') return false;
    if (Object.keys(values).some((path) => !mutableChallengePaths.has(path))) return false;
    if (
      operator === '$inc' &&
      Object.entries(values).some(
        ([path, value]) => !['attemptCount', 'revision'].includes(path) || value !== 1,
      )
    )
      return false;
    if (
      operator === '$set' &&
      Object.entries(values).some(([path, value]) => {
        if (path === 'updatedAt') return !(value instanceof Date);
        if (path === 'state') {
          return ![
            CHALLENGE_STATE.CONSUMED,
            CHALLENGE_STATE.INVALIDATED,
            CHALLENGE_STATE.LOCKED,
            CHALLENGE_STATE.EXPIRED,
          ].includes(value);
        }
        if (path === 'consumedAt') return !(value instanceof Date);
        return path === 'attemptCount' || path === 'revision';
      })
    )
      return false;
  }
  if (
    update.$set?.state === CHALLENGE_STATE.CONSUMED &&
    !(update.$set.consumedAt instanceof Date)
  ) {
    return false;
  }
  if (update.$set?.consumedAt instanceof Date && update.$set.state !== CHALLENGE_STATE.CONSUMED) {
    return false;
  }
  return true;
}
for (const operation of ['updateOne', 'findOneAndUpdate']) {
  schema.pre(operation, function protectChallengeBinding() {
    if (this.getOptions().upsert || !isBoundedChallengeTransition(this.getUpdate())) {
      throw new Error('Challenge identity and credential bindings are immutable.');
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
  schema.pre(operation, function prohibitChallengeBulkMutation() {
    throw new Error('Challenges require single-record conditional state transitions.');
  });
}
schema.pre('bulkWrite', function protectChallengeBulkWrite(operations) {
  if ((operations ?? []).length > 0) {
    throw new Error('Challenge bulk writes are prohibited; use validated conditional transitions.');
  }
});

export const AuthChallenge =
  mongoose.models.AuthChallenge ?? mongoose.model('AuthChallenge', schema);
export default AuthChallenge;
