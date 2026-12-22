export const AUTH_CONTEXT = Object.freeze({
  CUSTOMER: 'customer',
  ADMIN: 'admin',
});

export const USER_ROLE = Object.freeze({
  CUSTOMER: 'customer',
  ADMIN: 'admin',
});

export const USER_STATUS = Object.freeze({
  PENDING_ACTIVATION: 'pending_activation',
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  DEACTIVATED: 'deactivated',
});

export const AUTH_METHOD = Object.freeze({
  PASSWORD: 'password',
  GOOGLE: 'google',
});

export const CHALLENGE_PURPOSE = Object.freeze({
  REGISTRATION_OTP: 'registration_otp',
  PASSWORD_RESET_OTP: 'password_reset_otp',
  GOOGLE_EMAIL_VERIFICATION_OTP: 'google_email_verification_otp',
  ADMIN_EMAIL_VERIFICATION_OTP: 'admin_email_verification_otp',
  ADMIN_PASSWORD_RESET_OTP: 'admin_password_reset_otp',
  PRE_AUTH_CONTEXT: 'pre_auth_context',
  RECOVERY_PARENT: 'recovery_parent',
  PENDING_GOOGLE_IDENTITY: 'pending_google_identity',
  GOOGLE_NONCE: 'google_nonce',
  ACCOUNT_LINK: 'account_link',
  RESET_AUTHORIZATION: 'reset_authorization',
  RECENT_REAUTHENTICATION: 'recent_reauthentication',
});

export const EMAIL_OTP_PURPOSES = Object.freeze([
  CHALLENGE_PURPOSE.REGISTRATION_OTP,
  CHALLENGE_PURPOSE.PASSWORD_RESET_OTP,
  CHALLENGE_PURPOSE.GOOGLE_EMAIL_VERIFICATION_OTP,
  CHALLENGE_PURPOSE.ADMIN_EMAIL_VERIFICATION_OTP,
  CHALLENGE_PURPOSE.ADMIN_PASSWORD_RESET_OTP,
]);

export const CHALLENGE_STATE = Object.freeze({
  ACTIVE: 'active',
  CONSUMED: 'consumed',
  INVALIDATED: 'invalidated',
  LOCKED: 'locked',
  EXPIRED: 'expired',
});

export const PENDING_REGISTRATION_STATE = Object.freeze({
  PENDING: 'pending',
  CONSUMED: 'consumed',
  EXPIRED: 'expired',
});

export const SESSION_STATE = Object.freeze({
  ACTIVE: 'active',
  REVOKED: 'revoked',
  EXPIRED: 'expired',
});

export const REFRESH_TOKEN_STATE = Object.freeze({
  CURRENT: 'current',
  CONSUMED: 'consumed',
  REVOKED: 'revoked',
});

export const RATE_LIMIT_SCOPE = Object.freeze({
  IP: 'ip',
  EMAIL: 'email',
  CHALLENGE: 'challenge',
  SESSION: 'session',
});

export const AUTH_POLICY = Object.freeze({
  CUSTOMER_SESSION_MAX_AGE_SECONDS: 30 * 24 * 60 * 60,
  ADMIN_SESSION_MAX_AGE_SECONDS: 24 * 60 * 60,
  ACCESS_TOKEN_TTL_SECONDS: 15 * 60,
  OTP_TTL_SECONDS: 5 * 60,
  OTP_LENGTH: 6,
  OTP_MAX_ATTEMPTS: 5,
  OTP_EMAIL_ATTEMPTS_PER_HOUR: 10,
  OTP_EMAIL_SENDS_PER_HOUR: 5,
  OTP_RESEND_COOLDOWN_SECONDS: 60,
  PENDING_REGISTRATION_TTL_SECONDS: 30 * 60,
  RECOVERY_PARENT_TTL_SECONDS: 30 * 60,
  RESET_AUTHORIZATION_TTL_SECONDS: 15 * 60,
  GOOGLE_NONCE_TTL_SECONDS: 5 * 60,
  RECENT_REAUTHORIZATION_TTL_SECONDS: 5 * 60,
  PRE_AUTH_CONTEXT_TTL_SECONDS: 30 * 60,
  REFRESH_TOKEN_BYTES: 32,
  JWT_SECRET_MIN_BYTES: 32,
  TOKEN_HMAC_SECRET_MIN_BYTES: 32,
  PASSWORD_MIN_CODE_POINTS: 8,
  ADMIN_PASSWORD_MIN_CODE_POINTS: 15,
  PASSWORD_MAX_UTF8_BYTES: 72,
  BCRYPT_COST: 12,
  TEST_BCRYPT_COST: 4,
});

export const AUTH_ERROR_CODE = Object.freeze({
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  AUTHENTICATION_FAILED: 'AUTHENTICATION_FAILED',
  CREDENTIALS_INVALID: 'CREDENTIALS_INVALID',
  AUTH_CONTEXT_INVALID: 'AUTH_CONTEXT_INVALID',
  CHALLENGE_INVALID: 'CHALLENGE_INVALID',
  CHALLENGE_EXPIRED: 'CHALLENGE_EXPIRED',
  OTP_INVALID: 'OTP_INVALID',
  OTP_EXPIRED: 'OTP_EXPIRED',
  OTP_ATTEMPTS_EXHAUSTED: 'OTP_ATTEMPTS_EXHAUSTED',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  SESSION_REVOKED: 'SESSION_REVOKED',
  REFRESH_REUSE_DETECTED: 'REFRESH_REUSE_DETECTED',
  EMAIL_IMMUTABLE: 'EMAIL_IMMUTABLE',
  LAST_AUTH_METHOD: 'LAST_AUTH_METHOD',
});

export const AUTH_AUDIT_EVENT = Object.freeze({
  LOGIN_SUCCEEDED: 'auth.login.succeeded',
  LOGIN_FAILED: 'auth.login.failed',
  SESSION_CREATED: 'auth.session.created',
  SESSION_REVOKED: 'auth.session.revoked',
  REFRESH_REUSE_DETECTED: 'auth.refresh.reuse_detected',
  REGISTRATION_VERIFIED: 'auth.registration.verified',
  PASSWORD_RESET_SUCCEEDED: 'auth.password_reset.succeeded',
  PASSWORD_CHANGED: 'auth.password.changed',
  RECOVERY_REQUESTED: 'auth.password_recovery.requested',
  ACCOUNT_LINKED: 'auth.account.linked',
  ACCOUNT_UNLINKED: 'auth.account.unlinked',
  PROFILE_UPDATED: 'auth.profile.updated',
  ADMIN_REGISTERED: 'auth.admin.registered',
  ADMIN_LOGIN_SUCCEEDED: 'auth.admin.login.succeeded',
  ADMIN_LOGIN_FAILED: 'auth.admin.login.failed',
});
