import mongoose from 'mongoose';
import {
  AUTH_AUDIT_EVENT,
  AUTH_CONTEXT,
  AUTH_ERROR_CODE,
  AUTH_POLICY,
  CHALLENGE_PURPOSE,
  CHALLENGE_STATE,
  PENDING_REGISTRATION_STATE,
  RATE_LIMIT_SCOPE,
  REFRESH_TOKEN_STATE,
  SESSION_STATE,
  USER_ROLE,
  USER_STATUS,
} from '../../constants/auth/auth.constants.js';
import { AppError } from '../../utils/AppError.js';
import {
  compareProtectedDigests,
  createCredentialBindingDigest,
  createProtectedDigest,
  deriveRateLimitCounterId,
  digestEmailOtp,
  digestOpaqueToken,
  generateEmailOtp,
  generateOpaqueToken,
} from '../../utils/auth/crypto.js';
import { isExpired } from '../../utils/auth/expiration.js';
import { getDummyPasswordHash, hashPassword, verifyPassword } from '../../utils/auth/password.js';
import {
  createPreauthCsrfToken,
  createSessionCsrfToken,
  signAccessToken,
} from '../../utils/auth/authTokens.js';
import AuthChallenge from '../../models/auth/AuthChallenge.js';
import AuthRateLimit from '../../models/auth/AuthRateLimit.js';
import AuthRefreshToken from '../../models/auth/AuthRefreshToken.js';
import AuthSession from '../../models/auth/AuthSession.js';
import PendingRegistration from '../../models/auth/PendingRegistration.js';
import User from '../../models/User.js';
import AuditLog from '../../models/AuditLog.js';
import { sendAuthEmail, sendRegistrationOtp } from '../../services/auth/email.service.js';
import { verifyGoogleIdentity as defaultGoogleVerifier } from '../../services/auth/googleIdentity.service.js';

const daySeconds = 24 * 60 * 60;
const auditRetentionSeconds = 365 * daySeconds;
const appError = (message, status, code) => new AppError(message, status, code);
const registrationUnavailable = () =>
  appError('Registration code is invalid or expired.', 400, 'CHALLENGE_INVALID');
const loginFailed = () => appError('Email or password is incorrect.', 401, 'AUTHENTICATION_FAILED');
const unavailable = () =>
  appError('Authentication is temporarily unavailable.', 503, 'AUTH_TEMPORARILY_UNAVAILABLE');

function publicUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    mobile: user.mobile ?? null,
    role: user.role,
    status: user.status,
    emailVerifiedAt: user.emailVerifiedAt,
  };
}

const roleForContext = (context) =>
  context === AUTH_CONTEXT.ADMIN ? USER_ROLE.ADMIN : USER_ROLE.CUSTOMER;
const registrationPurposeForContext = (context) =>
  context === AUTH_CONTEXT.ADMIN
    ? CHALLENGE_PURPOSE.ADMIN_EMAIL_VERIFICATION_OTP
    : CHALLENGE_PURPOSE.REGISTRATION_OTP;
const recoveryOtpPurposeForContext = (context) =>
  context === AUTH_CONTEXT.ADMIN
    ? CHALLENGE_PURPOSE.ADMIN_PASSWORD_RESET_OTP
    : CHALLENGE_PURPOSE.PASSWORD_RESET_OTP;

function expiry(now, seconds) {
  return new Date(now.getTime() + seconds * 1000);
}

function digestPreauthCookie(contextId, secret, configuration, context = AUTH_CONTEXT.CUSTOMER) {
  return createProtectedDigest({
    secret: configuration.auth.csrfSecret,
    purpose: `preauth-cookie-v1:${context}`,
    fields: [context, contextId, secret],
  });
}

function parsePreauthCookie(value) {
  if (typeof value !== 'string') return null;
  const parts = value.split('.');
  if (
    parts.length !== 2 ||
    !/^[A-Za-z0-9_-]{32,128}$/.test(parts[0]) ||
    !/^[A-Za-z0-9_-]{43,128}$/.test(parts[1])
  )
    return null;
  return { id: parts[0], secret: parts[1] };
}

function throwRateLimit(response, retryAfter) {
  response?.set('Retry-After', String(Math.max(1, retryAfter)));
  throw appError('Too many authentication attempts. Try again later.', 429, 'RATE_LIMIT_EXCEEDED');
}

async function withTransaction(callback) {
  const mongoSession = await mongoose.startSession();
  try {
    return await mongoSession.withTransaction(() => callback(mongoSession), {
      readPreference: 'primary',
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
      maxCommitTimeMS: 10000,
    });
  } finally {
    await mongoSession.endSession();
  }
}

function isUnknownCommit(error) {
  return (
    typeof error?.hasErrorLabel === 'function' &&
    error.hasErrorLabel('UnknownTransactionCommitResult')
  );
}

export function createAuthService({
  configuration,
  emailSender = sendRegistrationOtp,
  googleVerifier = defaultGoogleVerifier,
  clock = () => new Date(),
}) {
  const auth = configuration.auth;
  if (!auth?.enabled) throw new TypeError('Enabled authentication configuration is required.');

  async function consumeLimit({
    scope,
    action,
    subject,
    limit,
    windowSeconds,
    response,
    now = clock(),
  }) {
    const subjectDigest = createProtectedDigest({
      secret: auth.rateLimitHmacKey,
      purpose: 'auth-rate-limit-subject-v1',
      fields: [String(subject)],
    });
    const windowStartMs = Math.floor(now.getTime() / (windowSeconds * 1000)) * windowSeconds * 1000;
    const windowStart = new Date(windowStartMs);
    const windowEnd = new Date(windowStartMs + windowSeconds * 1000);
    const counterId = deriveRateLimitCounterId({
      secret: auth.rateLimitHmacKey,
      scope,
      action,
      subjectDigest,
      windowStart,
    });
    let count;
    try {
      try {
        const [created] = await AuthRateLimit.create([
          {
            counterId,
            scope,
            action,
            subjectDigest,
            attemptCount: 1,
            windowStart,
            windowEnd,
            purgeAt: expiry(windowEnd, daySeconds),
            createdAt: now,
            updatedAt: now,
          },
        ]);
        count = created.attemptCount;
      } catch (error) {
        if (error?.code !== 11000) throw error;
        const result = await AuthRateLimit.updateOne(
          { counterId, windowStart, windowEnd: { $gt: now }, attemptCount: { $lt: limit } },
          { $inc: { attemptCount: 1 }, $set: { updatedAt: now } },
        );
        if (result.modifiedCount === 1) {
          const counter = await AuthRateLimit.findOne({ counterId }).select('+counterId');
          count = counter?.attemptCount ?? limit;
        } else {
          throwRateLimit(response, Math.ceil((windowEnd.getTime() - now.getTime()) / 1000));
        }
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
    if (count > limit)
      throwRateLimit(response, Math.ceil((windowEnd.getTime() - now.getTime()) / 1000));
    return { count, windowStart, windowEnd };
  }

  async function consumeIpLimit(request, response, action, limit, windowSeconds) {
    await consumeLimit({
      scope: RATE_LIMIT_SCOPE.IP,
      action,
      subject: request.ip ?? 'unknown',
      limit,
      windowSeconds,
      response,
    });
  }

  async function saveAudit({
    actorId = null,
    eventName,
    targetType,
    targetId,
    result,
    reasonCode,
    requestId,
  }) {
    const now = clock();
    await AuditLog.create({
      actorId,
      eventName,
      targetType,
      targetId: String(targetId),
      result,
      ...(reasonCode ? { reasonCode } : {}),
      ...(requestId ? { requestId } : {}),
      occurredAt: now,
      purgeAt: expiry(now, auditRetentionSeconds),
    });
  }

  async function getOrCreatePreauth(
    cookieValue,
    request,
    response,
    context = AUTH_CONTEXT.CUSTOMER,
  ) {
    const now = clock();
    await consumeIpLimit(request, response, `csrf_bootstrap_${context}`, 60, 3600);
    const parsed = parsePreauthCookie(cookieValue);
    if (parsed) {
      const existing = await AuthChallenge.findOne({
        challengeId: parsed.id,
        purpose: CHALLENGE_PURPOSE.PRE_AUTH_CONTEXT,
        context,
        state: CHALLENGE_STATE.ACTIVE,
        expiresAt: { $gt: now },
      }).select('+secretDigest');
      if (
        existing &&
        compareProtectedDigests(
          existing.secretDigest,
          digestPreauthCookie(parsed.id, parsed.secret, configuration, context),
        )
      ) {
        return { id: parsed.id, value: cookieValue, expiresAt: existing.expiresAt };
      }
    }

    const id = generateOpaqueToken();
    const secret = generateOpaqueToken();
    const expiresAt = expiry(now, auth.preAuthTtlSeconds);
    const digest = digestPreauthCookie(id, secret, configuration, context);
    await AuthChallenge.create({
      challengeId: id,
      purpose: CHALLENGE_PURPOSE.PRE_AUTH_CONTEXT,
      context,
      secretDigest: digest,
      state: CHALLENGE_STATE.ACTIVE,
      issuedAt: now,
      expiresAt,
      purgeAt: expiry(expiresAt, daySeconds),
      createdAt: now,
      updatedAt: now,
    });
    return { id, value: `${id}.${secret}`, expiresAt };
  }

  function createOtpChallenge({
    challengeId,
    emailNormalized,
    browserContextDigest,
    now,
    parentExpiresAt,
    pendingRegistrationId,
    registrationRevision,
    context = AUTH_CONTEXT.CUSTOMER,
  }) {
    const otp = generateEmailOtp();
    const expiresAt = expiry(now, AUTH_POLICY.OTP_TTL_SECONDS);
    if (expiresAt.getTime() > parentExpiresAt.getTime()) {
      throw appError(
        'Registration challenge is too close to expiry. Start registration again.',
        400,
        'CHALLENGE_EXPIRED',
      );
    }
    return {
      otp,
      document: {
        challengeId,
        purpose: registrationPurposeForContext(context),
        context,
        emailNormalized,
        browserContextDigest,
        pendingRegistrationId,
        registrationRevision,
        secretDigest: digestEmailOtp({
          otp,
          purpose: registrationPurposeForContext(context),
          challengeId,
          secret: auth.otpHmacKey,
        }),
        state: CHALLENGE_STATE.ACTIVE,
        attemptCount: 0,
        maxAttempts: AUTH_POLICY.OTP_MAX_ATTEMPTS,
        issuedAt: now,
        expiresAt,
        purgeAt: expiry(parentExpiresAt, daySeconds),
        createdAt: now,
        updatedAt: now,
      },
    };
  }

  async function sendRegistrationMessage({ email, name, otp, expiresAt, context }) {
    if (context === AUTH_CONTEXT.ADMIN) {
      const message = {
        smtp: auth.smtp,
        to: email,
        name,
        otp,
        expiresAt,
        kind: 'admin_registration',
      };
      if (emailSender === sendRegistrationOtp) await sendAuthEmail(message);
      else await emailSender(message);
      return;
    }
    await emailSender({ smtp: auth.smtp, to: email, name, otp, expiresAt });
  }

  async function registrationRateLimits(request, response, emailNormalized) {
    await consumeIpLimit(request, response, 'registration', 20, 3600);
    await consumeLimit({
      scope: RATE_LIMIT_SCOPE.EMAIL,
      action: 'otp_send',
      subject: emailNormalized,
      limit: AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR,
      windowSeconds: 3600,
      response,
    });
  }

  function assertAdminRegistrationAllowed(emailNormalized) {
    if (!auth.adminAllowedEmails?.includes(emailNormalized)) {
      throw appError(
        'Administrator registration is not authorized.',
        403,
        'ADMIN_REGISTRATION_NOT_ALLOWED',
      );
    }
  }

  async function register({ input, preauth, request, response, context = AUTH_CONTEXT.CUSTOMER }) {
    const now = clock();
    if (context === AUTH_CONTEXT.ADMIN) {
      assertAdminRegistrationAllowed(input.emailNormalized);
      if (await User.exists({ emailNormalized: input.emailNormalized })) {
        throw appError('This email address is already registered.', 409, 'CONFLICT');
      }
    }
    await registrationRateLimits(request, response, input.emailNormalized);
    const passwordHash = await hashPassword(
      input.password,
      auth.bcryptCost,
      context === AUTH_CONTEXT.ADMIN ? 'admin' : 'customer',
    );
    const registrationId = generateOpaqueToken();
    const challengeId = generateOpaqueToken();
    const parentExpiresAt = expiry(now, AUTH_POLICY.PENDING_REGISTRATION_TTL_SECONDS);
    const binding = createCredentialBindingDigest({
      secret: auth.rateLimitHmacKey,
      registrationId,
      revision: 1,
      emailNormalized: input.emailNormalized,
      name: input.name,
      mobile: input.mobile ?? '',
      passwordHash,
      preAuthContextDigest: preauth.digest,
    });
    const otp = generateEmailOtp();
    const otpExpiresAt = expiry(now, AUTH_POLICY.OTP_TTL_SECONDS);
    const otpPurpose = registrationPurposeForContext(context);
    const otpDigest = digestEmailOtp({
      otp,
      purpose: otpPurpose,
      challengeId,
      secret: auth.otpHmacKey,
    });
    const alreadyRegistered = await User.exists({ emailNormalized: input.emailNormalized });

    try {
      await withTransaction(async (transaction) => {
        await PendingRegistration.create(
          [
            {
              registrationId,
              context,
              emailNormalized: input.emailNormalized,
              email: input.email,
              name: input.name,
              ...(input.mobile ? { mobile: input.mobile } : {}),
              passwordHash,
              credentialBindingDigest: binding,
              preAuthContextDigest: preauth.digest,
              currentChallengeId: challengeId,
              revision: 1,
              state: PENDING_REGISTRATION_STATE.PENDING,
              createdAt: now,
              expiresAt: parentExpiresAt,
              purgeAt: expiry(parentExpiresAt, daySeconds),
            },
          ],
          { session: transaction },
        );
        await AuthChallenge.create(
          [
            {
              challengeId,
              purpose: otpPurpose,
              context,
              emailNormalized: input.emailNormalized,
              browserContextDigest: preauth.digest,
              pendingRegistrationId: registrationId,
              registrationRevision: 1,
              secretDigest: otpDigest,
              state: CHALLENGE_STATE.ACTIVE,
              attemptCount: 0,
              maxAttempts: AUTH_POLICY.OTP_MAX_ATTEMPTS,
              issuedAt: now,
              expiresAt: otpExpiresAt,
              purgeAt: expiry(parentExpiresAt, daySeconds),
              createdAt: now,
              updatedAt: now,
            },
          ],
          { session: transaction },
        );
      });
    } catch (error) {
      if (isUnknownCommit(error)) {
        const [savedPending, savedChallenge] = await Promise.all([
          PendingRegistration.findOne({
            registrationId,
            state: PENDING_REGISTRATION_STATE.PENDING,
          }),
          AuthChallenge.findOne({
            challengeId,
            purpose: otpPurpose,
            state: CHALLENGE_STATE.ACTIVE,
          }),
        ]);
        if (!savedPending || !savedChallenge) throw unavailable();
      } else {
        throw unavailable();
      }
    }

    // Existing accounts receive the same challenge-shaped response, but no mail is sent.
    if (!alreadyRegistered)
      await sendRegistrationMessage({
        email: input.email,
        name: input.name,
        otp,
        expiresAt: otpExpiresAt,
        context,
      });
    return { challengeId, expiresAt: otpExpiresAt };
  }

  async function resendRegistration({
    challengeId,
    preauth,
    request,
    response,
    context = AUTH_CONTEXT.CUSTOMER,
  }) {
    const now = clock();
    await consumeIpLimit(request, response, 'registration_resend', 30, 3600);
    const requestedChallenge = await AuthChallenge.findOne({
      challengeId,
      purpose: registrationPurposeForContext(context),
      context,
      browserContextDigest: preauth.digest,
    });
    if (!requestedChallenge || isExpired(requestedChallenge.expiresAt, now))
      throw registrationUnavailable();
    const pending = await PendingRegistration.findOne({
      registrationId: requestedChallenge.pendingRegistrationId,
      revision: requestedChallenge.registrationRevision,
      state: PENDING_REGISTRATION_STATE.PENDING,
      context,
      preAuthContextDigest: preauth.digest,
      expiresAt: { $gt: now },
    }).select('+passwordHash');
    if (!pending) throw registrationUnavailable();
    if (context === AUTH_CONTEXT.ADMIN) assertAdminRegistrationAllowed(pending.emailNormalized);
    const current = await AuthChallenge.findOne({
      challengeId: pending.currentChallengeId,
      pendingRegistrationId: pending.registrationId,
      registrationRevision: pending.revision,
      purpose: registrationPurposeForContext(context),
      context,
      state: CHALLENGE_STATE.ACTIVE,
      browserContextDigest: preauth.digest,
      expiresAt: { $gt: now },
    });
    if (!current) throw registrationUnavailable();
    const latest = await AuthChallenge.findOne({
      pendingRegistrationId: pending.registrationId,
      purpose: registrationPurposeForContext(context),
    }).sort({ issuedAt: -1 });
    if (
      latest &&
      now.getTime() - latest.issuedAt.getTime() < AUTH_POLICY.OTP_RESEND_COOLDOWN_SECONDS * 1000
    ) {
      throwRateLimit(
        response,
        AUTH_POLICY.OTP_RESEND_COOLDOWN_SECONDS -
          Math.floor((now.getTime() - latest.issuedAt.getTime()) / 1000),
      );
    }
    await consumeLimit({
      scope: RATE_LIMIT_SCOPE.EMAIL,
      action: 'otp_send',
      subject: pending.emailNormalized,
      limit: AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR,
      windowSeconds: 3600,
      response,
      now,
    });
    const replacementId = generateOpaqueToken();
    const replacement = createOtpChallenge({
      challengeId: replacementId,
      emailNormalized: pending.emailNormalized,
      browserContextDigest: preauth.digest,
      now,
      parentExpiresAt: pending.expiresAt,
      pendingRegistrationId: pending.registrationId,
      registrationRevision: pending.revision,
      context,
    });
    try {
      await withTransaction(async (transaction) => {
        const invalidated = await AuthChallenge.updateOne(
          {
            _id: current._id,
            state: CHALLENGE_STATE.ACTIVE,
            expiresAt: { $gt: now },
            browserContextDigest: preauth.digest,
          },
          { $set: { state: CHALLENGE_STATE.INVALIDATED, updatedAt: now } },
          { session: transaction },
        );
        if (invalidated.modifiedCount !== 1) throw registrationUnavailable();
        const advanced = await PendingRegistration.updateOne(
          {
            _id: pending._id,
            state: PENDING_REGISTRATION_STATE.PENDING,
            currentChallengeId: challengeId,
            revision: pending.revision,
            expiresAt: { $gt: now },
          },
          { $set: { currentChallengeId: replacementId, updatedAt: now } },
          { session: transaction },
        );
        if (advanced.modifiedCount !== 1) throw registrationUnavailable();
        await AuthChallenge.create([replacement.document], { session: transaction });
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
    const registered = await User.exists({ emailNormalized: pending.emailNormalized });
    if (!registered) {
      await sendRegistrationMessage({
        email: pending.email,
        name: pending.name,
        otp: replacement.otp,
        expiresAt: replacement.document.expiresAt,
        context,
      });
    }
    return { challengeId: replacementId, expiresAt: replacement.document.expiresAt };
  }

  async function recordIncorrectOtp({ challenge, response, now }) {
    await consumeLimit({
      scope: RATE_LIMIT_SCOPE.EMAIL,
      action: 'otp_failed',
      subject: challenge.emailNormalized,
      limit: AUTH_POLICY.OTP_EMAIL_ATTEMPTS_PER_HOUR,
      windowSeconds: 3600,
      response,
      now,
    });
    const nextAttempt = challenge.attemptCount + 1;
    const update = { $inc: { attemptCount: 1 } };
    if (nextAttempt >= AUTH_POLICY.OTP_MAX_ATTEMPTS) {
      update.$set = { state: CHALLENGE_STATE.LOCKED, updatedAt: now };
    }
    const changed = await AuthChallenge.updateOne(
      {
        _id: challenge._id,
        state: CHALLENGE_STATE.ACTIVE,
        expiresAt: { $gt: now },
        browserContextDigest: challenge.browserContextDigest,
        attemptCount: { $lt: AUTH_POLICY.OTP_MAX_ATTEMPTS },
      },
      update,
    );
    if (changed.modifiedCount !== 1)
      throw appError(
        'Verification attempts are exhausted.',
        429,
        AUTH_ERROR_CODE.OTP_ATTEMPTS_EXHAUSTED,
      );
    // The challenge read above can be stale when two incorrect OTP requests race.
    // Re-read the atomically incremented counter so the request that reaches the
    // limit always leaves a terminal locked state, even if its stale snapshot
    // did not predict that this update would be the fifth attempt.
    const latest = await AuthChallenge.findById(challenge._id).select('attemptCount state');
    if (
      latest?.state === CHALLENGE_STATE.ACTIVE &&
      latest.attemptCount >= AUTH_POLICY.OTP_MAX_ATTEMPTS
    ) {
      await AuthChallenge.updateOne(
        {
          _id: challenge._id,
          state: CHALLENGE_STATE.ACTIVE,
          attemptCount: { $gte: AUTH_POLICY.OTP_MAX_ATTEMPTS },
        },
        { $set: { state: CHALLENGE_STATE.LOCKED, updatedAt: now } },
      );
    }
    if (
      nextAttempt >= AUTH_POLICY.OTP_MAX_ATTEMPTS ||
      latest?.attemptCount >= AUTH_POLICY.OTP_MAX_ATTEMPTS ||
      latest?.state === CHALLENGE_STATE.LOCKED
    ) {
      throw appError(
        'Verification attempts are exhausted.',
        429,
        AUTH_ERROR_CODE.OTP_ATTEMPTS_EXHAUSTED,
      );
    }
    throw appError('Verification code is invalid.', 400, AUTH_ERROR_CODE.OTP_INVALID);
  }

  async function persistSession({
    userId,
    credentialVersion,
    expectedAuthStateVersion,
    transaction,
    now,
    sessionId,
    refreshToken,
    refreshTokenId,
    context = AUTH_CONTEXT.CUSTOMER,
  }) {
    const user = await User.findOneAndUpdate(
      {
        _id: userId,
        role: roleForContext(context),
        status: USER_STATUS.ACTIVE,
        credentialVersion,
        authStateVersion: expectedAuthStateVersion,
        emailVerifiedAt: { $ne: null },
      },
      { $inc: { authStateVersion: 1 } },
      { returnDocument: 'after', session: transaction },
    );
    if (!user) throw loginFailed();
    const absoluteExpiresAt = expiry(
      now,
      context === AUTH_CONTEXT.ADMIN
        ? AUTH_POLICY.ADMIN_SESSION_MAX_AGE_SECONDS
        : AUTH_POLICY.CUSTOMER_SESSION_MAX_AGE_SECONDS,
    );
    const authSession = {
      sessionId,
      userId: user._id,
      context,
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt,
      state: SESSION_STATE.ACTIVE,
      credentialVersion,
      csrfVersion: 0,
      revokedAt: null,
      revocationReason: null,
      purgeAt: expiry(absoluteExpiresAt, daySeconds),
    };
    const [sessionDocument] = await AuthSession.create([authSession], { session: transaction });
    const refreshDigest = digestOpaqueToken(refreshToken, auth.refreshTokenHmacKey);
    await AuthRefreshToken.create(
      [
        {
          tokenId: refreshTokenId,
          sessionId,
          userId: user._id,
          tokenDigest: refreshDigest,
          issuedAt: now,
          expiresAt: absoluteExpiresAt,
          state: REFRESH_TOKEN_STATE.CURRENT,
          consumedAt: null,
          replacementTokenId: null,
          purgeAt: expiry(absoluteExpiresAt, daySeconds),
          createdAt: now,
          updatedAt: now,
        },
      ],
      { session: transaction },
    );
    return { user, session: sessionDocument, refreshDigest };
  }

  async function issueSession({ user, request, preauthId, context = AUTH_CONTEXT.CUSTOMER }) {
    const now = clock();
    const sessionId = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    const refreshTokenId = generateOpaqueToken();
    let records;
    try {
      records = await withTransaction(async (transaction) => {
        const records = await persistSession({
          userId: user._id,
          credentialVersion: user.credentialVersion,
          expectedAuthStateVersion: user.authStateVersion,
          transaction,
          now,
          sessionId,
          refreshToken,
          refreshTokenId,
          context,
        });
        if (preauthId) {
          const preauthInvalidated = await AuthChallenge.updateOne(
            {
              challengeId: preauthId,
              purpose: CHALLENGE_PURPOSE.PRE_AUTH_CONTEXT,
              context,
              state: CHALLENGE_STATE.ACTIVE,
              expiresAt: { $gt: now },
            },
            { $set: { state: CHALLENGE_STATE.INVALIDATED, updatedAt: now } },
            { session: transaction },
          );
          if (preauthInvalidated.modifiedCount !== 1) throw loginFailed();
        }
        await AuditLog.create(
          [
            {
              actorId: records.user._id,
              eventName:
                context === AUTH_CONTEXT.ADMIN
                  ? AUTH_AUDIT_EVENT.ADMIN_LOGIN_SUCCEEDED
                  : AUTH_AUDIT_EVENT.LOGIN_SUCCEEDED,
              targetType: 'user',
              targetId: String(records.user._id),
              result: 'success',
              requestId: request.id,
              occurredAt: now,
              purgeAt: expiry(now, auditRetentionSeconds),
            },
          ],
          { session: transaction },
        );
        return records;
      });
    } catch (error) {
      if (isUnknownCommit(error)) {
        const persisted = await AuthSession.findOne({
          sessionId,
          userId: user._id,
          context,
          state: SESSION_STATE.ACTIVE,
        });
        const refresh = await AuthRefreshToken.findOne({
          tokenId: refreshTokenId,
          sessionId,
          state: REFRESH_TOKEN_STATE.CURRENT,
        }).select('+tokenDigest');
        if (
          persisted &&
          refresh &&
          compareProtectedDigests(
            refresh.tokenDigest,
            digestOpaqueToken(refreshToken, auth.refreshTokenHmacKey),
          )
        ) {
          records = { user, session: persisted };
        } else {
          throw unavailable();
        }
      } else if (error instanceof AppError) {
        throw error;
      } else {
        throw unavailable();
      }
    }
    const accessToken = signAccessToken({
      user: records.user,
      session: records.session,
      configuration: auth,
      now,
    });
    return {
      accessToken,
      refreshToken,
      session: records.session,
      user: records.user,
      csrfToken: createSessionCsrfToken(records.session, auth),
    };
  }

  async function verifyRegistration({
    challengeId,
    otp,
    preauth,
    request,
    response,
    context = AUTH_CONTEXT.CUSTOMER,
  }) {
    const now = clock();
    const challenge = await AuthChallenge.findOne({
      challengeId,
      purpose: registrationPurposeForContext(context),
      context,
      state: CHALLENGE_STATE.ACTIVE,
      browserContextDigest: preauth.digest,
    }).select('+secretDigest +browserContextDigest');
    if (!challenge || isExpired(challenge.expiresAt, now)) throw registrationUnavailable();
    const pending = await PendingRegistration.findOne({
      registrationId: challenge.pendingRegistrationId,
      revision: challenge.registrationRevision,
      currentChallengeId: challengeId,
      state: PENDING_REGISTRATION_STATE.PENDING,
      context,
      preAuthContextDigest: preauth.digest,
      expiresAt: { $gt: now },
    }).select('+passwordHash +credentialBindingDigest +preAuthContextDigest');
    if (!pending) throw registrationUnavailable();
    const binding = createCredentialBindingDigest({
      secret: auth.rateLimitHmacKey,
      registrationId: pending.registrationId,
      revision: pending.revision,
      emailNormalized: pending.emailNormalized,
      name: pending.name,
      mobile: pending.mobile ?? '',
      passwordHash: pending.passwordHash,
      preAuthContextDigest: pending.preAuthContextDigest,
    });
    if (!compareProtectedDigests(binding, pending.credentialBindingDigest))
      throw registrationUnavailable();
    if (context === AUTH_CONTEXT.ADMIN) {
      assertAdminRegistrationAllowed(pending.emailNormalized);
      if (await User.exists({ emailNormalized: pending.emailNormalized })) {
        throw appError('This email address is already registered.', 409, 'CONFLICT');
      }
    }
    const suppliedDigest = digestEmailOtp({
      otp,
      purpose: challenge.purpose,
      challengeId,
      secret: auth.otpHmacKey,
    });
    if (!compareProtectedDigests(suppliedDigest, challenge.secretDigest)) {
      await recordIncorrectOtp({ challenge, response, now });
    }

    const userId = new mongoose.Types.ObjectId();
    const sessionId = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    const refreshTokenId = generateOpaqueToken();
    let records;
    await consumeIpLimit(request, response, 'registration_verify', 30, 3600);
    try {
      records = await withTransaction(async (transaction) => {
        const consumed = await AuthChallenge.updateOne(
          {
            _id: challenge._id,
            state: CHALLENGE_STATE.ACTIVE,
            expiresAt: { $gt: now },
            browserContextDigest: preauth.digest,
            pendingRegistrationId: pending.registrationId,
            registrationRevision: pending.revision,
            context,
          },
          { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
          { session: transaction },
        );
        if (consumed.modifiedCount !== 1) throw registrationUnavailable();
        const pendingConsumed = await PendingRegistration.updateOne(
          {
            _id: pending._id,
            state: PENDING_REGISTRATION_STATE.PENDING,
            currentChallengeId: challengeId,
            revision: pending.revision,
            context,
            preAuthContextDigest: preauth.digest,
            expiresAt: { $gt: now },
          },
          { $set: { state: PENDING_REGISTRATION_STATE.CONSUMED, updatedAt: now } },
          { session: transaction },
        );
        if (pendingConsumed.modifiedCount !== 1) throw registrationUnavailable();
        const [createdUser] = await User.create(
          [
            {
              _id: userId,
              name: pending.name,
              email: pending.email,
              emailNormalized: pending.emailNormalized,
              emailVerifiedAt: now,
              role: roleForContext(context),
              status: USER_STATUS.ACTIVE,
              credentialVersion: 0,
              authStateVersion: 0,
              authMethods: { password: { hash: pending.passwordHash } },
              ...(pending.mobile ? { mobile: pending.mobile } : {}),
              mobileVerifiedAt: null,
            },
          ],
          { session: transaction },
        );
        const sessionRecords = await persistSession({
          userId: createdUser._id,
          credentialVersion: createdUser.credentialVersion,
          expectedAuthStateVersion: createdUser.authStateVersion,
          transaction,
          now,
          sessionId,
          refreshToken,
          refreshTokenId,
          context,
        });
        const preauthInvalidated = await AuthChallenge.updateOne(
          {
            challengeId: preauth.id,
            purpose: CHALLENGE_PURPOSE.PRE_AUTH_CONTEXT,
            context,
            state: CHALLENGE_STATE.ACTIVE,
            expiresAt: { $gt: now },
          },
          { $set: { state: CHALLENGE_STATE.INVALIDATED, updatedAt: now } },
          { session: transaction },
        );
        if (preauthInvalidated.modifiedCount !== 1) throw registrationUnavailable();
        await AuditLog.create(
          [
            {
              actorId: createdUser._id,
              eventName:
                context === AUTH_CONTEXT.ADMIN
                  ? AUTH_AUDIT_EVENT.ADMIN_REGISTERED
                  : AUTH_AUDIT_EVENT.REGISTRATION_VERIFIED,
              targetType: 'user',
              targetId: String(createdUser._id),
              result: 'success',
              requestId: request.id,
              occurredAt: now,
              purgeAt: expiry(now, auditRetentionSeconds),
            },
          ],
          { session: transaction },
        );
        return sessionRecords;
      });
    } catch (error) {
      if (error?.code === 11000) throw registrationUnavailable();
      if (error instanceof AppError) throw error;
      if (isUnknownCommit(error)) {
        const persisted = await AuthSession.findOne({
          sessionId,
          userId,
          context,
          state: SESSION_STATE.ACTIVE,
        });
        const refresh = await AuthRefreshToken.findOne({
          tokenId: refreshTokenId,
          sessionId,
          state: REFRESH_TOKEN_STATE.CURRENT,
        }).select('+tokenDigest');
        const durableChallenge = await AuthChallenge.findOne({
          _id: challenge._id,
          state: CHALLENGE_STATE.CONSUMED,
        });
        if (
          persisted &&
          refresh &&
          durableChallenge &&
          compareProtectedDigests(
            refresh.tokenDigest,
            digestOpaqueToken(refreshToken, auth.refreshTokenHmacKey),
          )
        ) {
          const committedUser = await User.findById(userId);
          records = { user: committedUser, session: persisted };
        } else {
          throw unavailable();
        }
      } else {
        throw unavailable();
      }
    }
    const accessToken = signAccessToken({
      user: records.user,
      session: records.session,
      configuration: auth,
      now,
    });
    return {
      accessToken,
      refreshToken,
      session: records.session,
      user: records.user,
      csrfToken: createSessionCsrfToken(records.session, auth),
    };
  }

  async function login({ input, request, response, context = AUTH_CONTEXT.CUSTOMER }) {
    const now = clock();
    await consumeIpLimit(request, response, `login_${context}`, 60, 900);
    await consumeLimit({
      scope: RATE_LIMIT_SCOPE.EMAIL,
      action: `login_${context}`,
      subject: input.emailNormalized,
      limit: 30,
      windowSeconds: 900,
      response,
      now,
    });
    const user = await User.findOne({ emailNormalized: input.emailNormalized }).select(
      '+authMethods.password.hash +authMethods.google.subject',
    );
    const hash = user?.authMethods?.password?.hash;
    const dummyHash = await getDummyPasswordHash(auth.bcryptCost);
    const validPassword = await verifyPassword(input.password, hash ?? (await dummyHash));
    if (
      !user ||
      !validPassword ||
      user.role !== roleForContext(context) ||
      user.status !== USER_STATUS.ACTIVE ||
      !user.emailVerifiedAt ||
      !hash
    ) {
      try {
        await saveAudit({
          actorId: user?._id ?? null,
          eventName:
            context === AUTH_CONTEXT.ADMIN
              ? AUTH_AUDIT_EVENT.ADMIN_LOGIN_FAILED
              : AUTH_AUDIT_EVENT.LOGIN_FAILED,
          targetType: 'user',
          targetId: user?._id ?? 'unknown',
          result: 'failure',
          reasonCode: 'AUTHENTICATION_FAILED',
          requestId: request.id,
        });
      } catch {
        throw unavailable();
      }
      throw loginFailed();
    }
    const issued = await issueSession({
      user,
      request,
      preauthId: request.authPreauth?.id,
      context,
    });
    return { ...issued, user: publicUser(issued.user) };
  }

  async function sessionFromRefresh(rawToken, now) {
    if (typeof rawToken !== 'string')
      throw appError('Refresh token is invalid.', 401, 'INVALID_REFRESH_TOKEN');
    let digest;
    try {
      digest = digestOpaqueToken(rawToken, auth.refreshTokenHmacKey);
    } catch {
      throw appError('Refresh token is invalid.', 401, 'INVALID_REFRESH_TOKEN');
    }
    const record = await AuthRefreshToken.findOne({ tokenDigest: digest }).select('+tokenDigest');
    if (!record) throw appError('Refresh token is invalid.', 401, 'INVALID_REFRESH_TOKEN');
    return { record, digest };
  }

  async function revokeRefreshReuse(record, now) {
    await withTransaction(async (transaction) => {
      const revoked = await AuthSession.updateOne(
        { sessionId: record.sessionId, state: SESSION_STATE.ACTIVE },
        {
          $set: {
            state: SESSION_STATE.REVOKED,
            revokedAt: now,
            revocationReason: 'refresh_reuse',
            updatedAt: now,
          },
        },
        { session: transaction },
      );
      if (revoked.modifiedCount) {
        await AuthRefreshToken.updateOne(
          { sessionId: record.sessionId, state: REFRESH_TOKEN_STATE.CURRENT },
          { $set: { state: REFRESH_TOKEN_STATE.REVOKED, updatedAt: now } },
          { session: transaction },
        );
        await AuditLog.create(
          [
            {
              actorId: record.userId,
              eventName: AUTH_AUDIT_EVENT.REFRESH_REUSE_DETECTED,
              targetType: 'session',
              targetId: record.sessionId,
              result: 'denied',
              reasonCode: 'REFRESH_REUSE_DETECTED',
              occurredAt: now,
              purgeAt: expiry(now, auditRetentionSeconds),
            },
          ],
          { session: transaction },
        );
      }
    });
    throw appError('Refresh session was revoked.', 401, AUTH_ERROR_CODE.REFRESH_REUSE_DETECTED);
  }

  async function refresh({ rawToken, context = AUTH_CONTEXT.CUSTOMER }) {
    const now = clock();
    const { record, digest } = await sessionFromRefresh(rawToken, now);
    const recordedSession = await AuthSession.findOne({ sessionId: record.sessionId });
    if (!recordedSession || recordedSession.context !== context)
      throw appError('Refresh token is invalid.', 401, 'INVALID_REFRESH_TOKEN');
    if (record.state === REFRESH_TOKEN_STATE.CONSUMED) return revokeRefreshReuse(record, now);
    if (record.state !== REFRESH_TOKEN_STATE.CURRENT)
      throw appError('Refresh token is invalid.', 401, 'INVALID_REFRESH_TOKEN');
    const session = await AuthSession.findOne({
      sessionId: record.sessionId,
      context,
      state: SESSION_STATE.ACTIVE,
    });
    const user = await User.findById(record.userId).select(
      '+authMethods.password.hash +authMethods.google.subject',
    );
    if (
      !session ||
      !user ||
      session.absoluteExpiresAt.getTime() <= now.getTime() ||
      record.expiresAt.getTime() <= now.getTime()
    ) {
      throw appError('Session has expired.', 401, 'SESSION_EXPIRED');
    }
    if (Math.floor((session.absoluteExpiresAt.getTime() - now.getTime()) / 1000) <= 0) {
      throw appError('Session has expired.', 401, 'SESSION_EXPIRED');
    }
    if (
      user.status !== USER_STATUS.ACTIVE ||
      user.role !== roleForContext(context) ||
      user.credentialVersion !== session.credentialVersion
    ) {
      throw appError('Session is no longer valid.', 401, 'CREDENTIAL_VERSION_MISMATCH');
    }
    const nextRawToken = generateOpaqueToken();
    const nextTokenId = generateOpaqueToken();
    const nextDigest = digestOpaqueToken(nextRawToken, auth.refreshTokenHmacKey);
    let committed;
    try {
      committed = await withTransaction(async (transaction) => {
        const latestSession = await AuthSession.findOne({
          sessionId: session.sessionId,
          state: SESSION_STATE.ACTIVE,
          absoluteExpiresAt: { $gt: now },
        }).session(transaction);
        const latestUser = await User.findOneAndUpdate(
          {
            _id: user._id,
            role: roleForContext(context),
            status: USER_STATUS.ACTIVE,
            credentialVersion: session.credentialVersion,
            authStateVersion: user.authStateVersion,
          },
          { $inc: { authStateVersion: 1 } },
          { returnDocument: 'after', session: transaction },
        );
        if (!latestSession || !latestUser)
          throw appError('Session is no longer valid.', 401, 'SESSION_EXPIRED');
        const consumed = await AuthRefreshToken.updateOne(
          {
            _id: record._id,
            tokenDigest: digest,
            sessionId: session.sessionId,
            state: REFRESH_TOKEN_STATE.CURRENT,
            expiresAt: { $gt: now },
          },
          {
            $set: {
              state: REFRESH_TOKEN_STATE.CONSUMED,
              consumedAt: now,
              replacementTokenId: nextTokenId,
              updatedAt: now,
            },
          },
          { session: transaction },
        );
        if (consumed.modifiedCount !== 1)
          throw appError('Refresh token is no longer valid.', 401, 'INVALID_REFRESH_TOKEN');
        await AuthRefreshToken.create(
          [
            {
              tokenId: nextTokenId,
              sessionId: session.sessionId,
              userId: user._id,
              tokenDigest: nextDigest,
              issuedAt: now,
              expiresAt: session.absoluteExpiresAt,
              state: REFRESH_TOKEN_STATE.CURRENT,
              consumedAt: null,
              replacementTokenId: null,
              purgeAt: expiry(session.absoluteExpiresAt, daySeconds),
              createdAt: now,
              updatedAt: now,
            },
          ],
          { session: transaction },
        );
        return { session: latestSession, user: latestUser };
      });
    } catch (error) {
      const durableReplacement = await AuthRefreshToken.findOne({
        tokenId: nextTokenId,
        sessionId: session.sessionId,
        state: REFRESH_TOKEN_STATE.CURRENT,
      }).select('+tokenDigest');
      const durableSession = await AuthSession.findOne({
        sessionId: session.sessionId,
        state: SESSION_STATE.ACTIVE,
        absoluteExpiresAt: { $gt: now },
      });
      if (
        durableReplacement &&
        durableSession &&
        compareProtectedDigests(durableReplacement.tokenDigest, nextDigest)
      ) {
        const currentUser = await User.findById(user._id);
        committed = { session: durableSession, user: currentUser };
      }
      if (committed) {
        // The commit acknowledgment was lost, but the exact replacement is durable.
      } else {
        const latestOld = await AuthRefreshToken.findById(record._id).select('+tokenDigest');
        if (latestOld?.state === REFRESH_TOKEN_STATE.CONSUMED)
          return revokeRefreshReuse(latestOld, now);
        if (error instanceof AppError) throw error;
        if (isUnknownCommit(error)) {
          throw unavailable();
        } else throw unavailable();
      }
    }
    return {
      accessToken: signAccessToken({
        user: committed.user,
        session: committed.session,
        configuration: auth,
        now,
      }),
      refreshToken: nextRawToken,
      session: committed.session,
      user: publicUser(committed.user),
      csrfToken: createSessionCsrfToken(committed.session, auth),
    };
  }

  async function logoutCurrent({ authContext, request }) {
    const now = clock();
    const session = authContext.session;
    await withTransaction(async (transaction) => {
      const revoked = await AuthSession.updateOne(
        { _id: session._id, state: SESSION_STATE.ACTIVE },
        {
          $set: {
            state: SESSION_STATE.REVOKED,
            revokedAt: now,
            revocationReason: 'logout',
            updatedAt: now,
          },
        },
        { session: transaction },
      );
      if (revoked.modifiedCount) {
        await AuthRefreshToken.updateOne(
          { sessionId: session.sessionId, state: REFRESH_TOKEN_STATE.CURRENT },
          { $set: { state: REFRESH_TOKEN_STATE.REVOKED, updatedAt: now } },
          { session: transaction },
        );
        await AuditLog.create(
          [
            {
              actorId: authContext.user._id,
              eventName: AUTH_AUDIT_EVENT.SESSION_REVOKED,
              targetType: 'session',
              targetId: session.sessionId,
              result: 'success',
              reasonCode: 'LOGOUT',
              requestId: request.id,
              occurredAt: now,
              purgeAt: expiry(now, auditRetentionSeconds),
            },
          ],
          { session: transaction },
        );
      }
    });
  }

  async function logoutAll({ authContext, request }) {
    const now = clock();
    const context = authContext.context;
    await withTransaction(async (transaction) => {
      const fenced = await User.updateOne(
        {
          _id: authContext.user._id,
          role: roleForContext(context),
          status: USER_STATUS.ACTIVE,
          credentialVersion: authContext.user.credentialVersion,
          authStateVersion: authContext.user.authStateVersion,
        },
        { $inc: { authStateVersion: 1 } },
        { session: transaction },
      );
      if (fenced.modifiedCount !== 1)
        throw appError(
          'Authentication state changed. Sign in again.',
          401,
          'CREDENTIAL_VERSION_MISMATCH',
        );
      const activeSessions = await AuthSession.find({
        userId: authContext.user._id,
        context,
        state: SESSION_STATE.ACTIVE,
      }).session(transaction);
      await AuthSession.updateMany(
        {
          userId: authContext.user._id,
          context,
          state: SESSION_STATE.ACTIVE,
        },
        {
          $set: {
            state: SESSION_STATE.REVOKED,
            revokedAt: now,
            revocationReason: 'logout_all',
            updatedAt: now,
          },
        },
        { session: transaction },
      );
      for (const session of activeSessions) {
        await AuthRefreshToken.updateOne(
          { sessionId: session.sessionId, state: REFRESH_TOKEN_STATE.CURRENT },
          { $set: { state: REFRESH_TOKEN_STATE.REVOKED, updatedAt: now } },
          { session: transaction },
        );
      }
      await AuditLog.create(
        [
          {
            actorId: authContext.user._id,
            eventName: AUTH_AUDIT_EVENT.SESSION_REVOKED,
            targetType: 'user',
            targetId: String(authContext.user._id),
            result: 'success',
            reasonCode: 'LOGOUT_ALL',
            requestId: request.id,
            occurredAt: now,
            purgeAt: expiry(now, auditRetentionSeconds),
          },
        ],
        { session: transaction },
      );
    });
  }

  function mail(message) {
    if (emailSender === sendRegistrationOtp) {
      return sendAuthEmail({ smtp: auth.smtp, ...message });
    }
    return emailSender({ smtp: auth.smtp, ...message });
  }

  async function forgotPassword({
    email,
    preauth,
    request,
    response,
    context = AUTH_CONTEXT.CUSTOMER,
  }) {
    const now = clock();
    await consumeIpLimit(request, response, `password_recovery_${context}`, 20, 3600);
    await consumeLimit({
      scope: RATE_LIMIT_SCOPE.EMAIL,
      action: 'otp_send',
      subject: email.emailNormalized,
      limit: AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR,
      windowSeconds: 3600,
      response,
      now,
    });
    const user = await User.findOne({
      emailNormalized: email.emailNormalized,
      role: roleForContext(context),
      status: USER_STATUS.ACTIVE,
      emailVerifiedAt: { $ne: null },
    }).select('+authMethods.password.hash +authMethods.google.subject');
    const eligible = Boolean(
      user?.authMethods?.password?.hash || user?.authMethods?.google?.subject,
    );
    const parentId = generateOpaqueToken();
    const otpId = generateOpaqueToken();
    const otpPurpose = recoveryOtpPurposeForContext(context);
    const parentExpiry = expiry(now, AUTH_POLICY.RECOVERY_PARENT_TTL_SECONDS);
    const otp = generateEmailOtp();
    const otpExpiry = expiry(now, AUTH_POLICY.OTP_TTL_SECONDS);
    const parentChallenge = {
      challengeId: parentId,
      purpose: CHALLENGE_PURPOSE.RECOVERY_PARENT,
      context,
      ...(eligible ? { userId: user._id, credentialVersion: user.credentialVersion } : {}),
      emailNormalized: email.emailNormalized,
      browserContextDigest: preauth.digest,
      synthetic: !eligible,
      state: CHALLENGE_STATE.ACTIVE,
      issuedAt: now,
      expiresAt: parentExpiry,
      purgeAt: expiry(parentExpiry, daySeconds),
      createdAt: now,
      updatedAt: now,
    };
    const code = {
      challengeId: otpId,
      purpose: otpPurpose,
      context,
      ...(eligible ? { userId: user._id, credentialVersion: user.credentialVersion } : {}),
      emailNormalized: email.emailNormalized,
      browserContextDigest: preauth.digest,
      parentChallengeId: parentId,
      synthetic: !eligible,
      secretDigest: digestEmailOtp({
        otp,
        purpose: otpPurpose,
        challengeId: otpId,
        secret: auth.otpHmacKey,
      }),
      state: CHALLENGE_STATE.ACTIVE,
      attemptCount: 0,
      maxAttempts: AUTH_POLICY.OTP_MAX_ATTEMPTS,
      issuedAt: now,
      expiresAt: otpExpiry,
      purgeAt: expiry(parentExpiry, daySeconds),
      createdAt: now,
      updatedAt: now,
    };
    await withTransaction(async (transaction) => {
      await AuthChallenge.create([parentChallenge], { session: transaction });
      await AuthChallenge.create([code], { session: transaction });
    });
    if (eligible) {
      try {
        void mail({
          to: user.email,
          name: user.name,
          otp,
          expiresAt: otpExpiry,
          kind: context === AUTH_CONTEXT.ADMIN ? 'admin_password_reset' : 'password_reset',
        }).catch(() => undefined);
      } catch {
        /* public recovery response remains identical */
      }
    }
    return { recoveryChallengeId: parentId, expiresAt: parentExpiry };
  }

  async function resendPasswordReset({
    recoveryChallengeId,
    preauth,
    request,
    response,
    context = AUTH_CONTEXT.CUSTOMER,
  }) {
    const now = clock();
    await consumeIpLimit(request, response, `password_recovery_resend_${context}`, 30, 3600);
    const parent = await AuthChallenge.findOne({
      challengeId: recoveryChallengeId,
      purpose: CHALLENGE_PURPOSE.RECOVERY_PARENT,
      context,
      browserContextDigest: preauth.digest,
      state: CHALLENGE_STATE.ACTIVE,
      expiresAt: { $gt: now },
    });
    if (!parent) throw registrationUnavailable();
    const previous = await AuthChallenge.findOne({
      parentChallengeId: recoveryChallengeId,
      purpose: recoveryOtpPurposeForContext(context),
      state: CHALLENGE_STATE.ACTIVE,
    }).sort({ issuedAt: -1 });
    if (
      previous &&
      now.getTime() - previous.issuedAt.getTime() < AUTH_POLICY.OTP_RESEND_COOLDOWN_SECONDS * 1000
    ) {
      throwRateLimit(
        response,
        Math.ceil(
          (AUTH_POLICY.OTP_RESEND_COOLDOWN_SECONDS * 1000 -
            (now.getTime() - previous.issuedAt.getTime())) /
            1000,
        ),
      );
    }
    await consumeLimit({
      scope: RATE_LIMIT_SCOPE.EMAIL,
      action: 'otp_send',
      subject: parent.emailNormalized,
      limit: AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR,
      windowSeconds: 3600,
      response,
      now,
    });
    const expiresAt = expiry(now, AUTH_POLICY.OTP_TTL_SECONDS);
    if (expiresAt.getTime() > parent.expiresAt.getTime()) throw registrationUnavailable();
    const eligible = !parent.synthetic && parent.userId;
    const user = eligible
      ? await User.findOne({
          _id: parent.userId,
          credentialVersion: parent.credentialVersion,
          status: USER_STATUS.ACTIVE,
          role: roleForContext(context),
          emailVerifiedAt: { $ne: null },
        })
      : null;
    const otp = generateEmailOtp();
    const challengeId = generateOpaqueToken();
    const otpPurpose = recoveryOtpPurposeForContext(context);
    const replacement = {
      challengeId,
      purpose: otpPurpose,
      context,
      ...(user ? { userId: user._id, credentialVersion: user.credentialVersion } : {}),
      emailNormalized: parent.emailNormalized,
      browserContextDigest: preauth.digest,
      parentChallengeId: recoveryChallengeId,
      synthetic: !user,
      secretDigest: digestEmailOtp({
        otp,
        purpose: otpPurpose,
        challengeId,
        secret: auth.otpHmacKey,
      }),
      state: CHALLENGE_STATE.ACTIVE,
      attemptCount: 0,
      maxAttempts: AUTH_POLICY.OTP_MAX_ATTEMPTS,
      issuedAt: now,
      expiresAt,
      purgeAt: expiry(parent.expiresAt, daySeconds),
      createdAt: now,
      updatedAt: now,
    };
    await withTransaction(async (transaction) => {
      if (previous) {
        const invalidated = await AuthChallenge.updateOne(
          { _id: previous._id, state: CHALLENGE_STATE.ACTIVE },
          { $set: { state: CHALLENGE_STATE.INVALIDATED, updatedAt: now } },
          { session: transaction },
        );
        if (invalidated.modifiedCount !== 1) throw registrationUnavailable();
      }
      await AuthChallenge.create([replacement], { session: transaction });
    });
    if (user) {
      try {
        void mail({
          to: user.email,
          name: user.name,
          otp,
          expiresAt,
          kind: context === AUTH_CONTEXT.ADMIN ? 'admin_password_reset' : 'password_reset',
        }).catch(() => undefined);
      } catch {
        /* replacement is final; keep the public response generic */
      }
    }
    return { recoveryChallengeId, otpExpiresAt: expiresAt, parentExpiresAt: parent.expiresAt };
  }

  async function verifyPasswordResetOtp({
    recoveryChallengeId,
    otp,
    preauth,
    request,
    response,
    context = AUTH_CONTEXT.CUSTOMER,
  }) {
    const now = clock();
    await consumeIpLimit(request, response, `password_reset_verify_${context}`, 30, 3600);
    const parent = await AuthChallenge.findOne({
      challengeId: recoveryChallengeId,
      purpose: CHALLENGE_PURPOSE.RECOVERY_PARENT,
      context,
      browserContextDigest: preauth.digest,
      state: CHALLENGE_STATE.ACTIVE,
      expiresAt: { $gt: now },
    });
    const challenge =
      parent &&
      (await AuthChallenge.findOne({
        parentChallengeId: recoveryChallengeId,
        purpose: recoveryOtpPurposeForContext(context),
        state: CHALLENGE_STATE.ACTIVE,
        browserContextDigest: preauth.digest,
      })
        .select('+secretDigest +browserContextDigest')
        .sort({ issuedAt: -1 }));
    if (!parent || !challenge || isExpired(challenge.expiresAt, now))
      throw registrationUnavailable();
    const digest = digestEmailOtp({
      otp,
      purpose: challenge.purpose,
      challengeId: challenge.challengeId,
      secret: auth.otpHmacKey,
    });
    if (!compareProtectedDigests(digest, challenge.secretDigest)) {
      await recordIncorrectOtp({ challenge, response, now });
    }
    if (parent.synthetic || challenge.synthetic || !parent.userId || !challenge.userId) {
      await AuthChallenge.updateOne(
        { _id: challenge._id, state: CHALLENGE_STATE.ACTIVE, expiresAt: { $gt: now } },
        { $set: { state: CHALLENGE_STATE.INVALIDATED, updatedAt: now } },
      );
      const expiresAt = new Date(
        Math.min(
          now.getTime() + AUTH_POLICY.RESET_AUTHORIZATION_TTL_SECONDS * 1000,
          parent.expiresAt.getTime(),
        ),
      );
      return {
        authorized: true,
        token: `${generateOpaqueToken()}.${generateOpaqueToken()}`,
        expiresAt,
      };
    }
    const user = await User.findOne({
      _id: parent.userId,
      role: roleForContext(context),
      status: USER_STATUS.ACTIVE,
      emailVerifiedAt: { $ne: null },
      credentialVersion: parent.credentialVersion,
    });
    if (!user || String(user._id) !== String(challenge.userId)) throw registrationUnavailable();
    const resetToken = generateOpaqueToken();
    const resetId = generateOpaqueToken();
    const resetExpiry = new Date(
      Math.min(
        now.getTime() + AUTH_POLICY.RESET_AUTHORIZATION_TTL_SECONDS * 1000,
        parent.expiresAt.getTime(),
      ),
    );
    if (resetExpiry <= now) throw registrationUnavailable();
    const resetGrant = {
      challengeId: resetId,
      purpose: CHALLENGE_PURPOSE.RESET_AUTHORIZATION,
      context,
      userId: user._id,
      credentialVersion: user.credentialVersion,
      emailNormalized: user.emailNormalized,
      browserContextDigest: preauth.digest,
      parentChallengeId: recoveryChallengeId,
      secretDigest: createProtectedDigest({
        secret: auth.refreshTokenHmacKey,
        purpose: 'password-reset-authorization-v1',
        fields: [resetToken],
      }),
      state: CHALLENGE_STATE.ACTIVE,
      issuedAt: now,
      expiresAt: resetExpiry,
      purgeAt: expiry(resetExpiry, daySeconds),
      createdAt: now,
      updatedAt: now,
    };
    await withTransaction(async (transaction) => {
      const consumed = await AuthChallenge.updateOne(
        {
          _id: challenge._id,
          state: CHALLENGE_STATE.ACTIVE,
          expiresAt: { $gt: now },
          browserContextDigest: preauth.digest,
        },
        { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
        { session: transaction },
      );
      if (consumed.modifiedCount !== 1) throw registrationUnavailable();
      await AuthChallenge.create([resetGrant], { session: transaction });
    });
    return { authorized: true, token: `${resetId}.${resetToken}`, expiresAt: resetExpiry };
  }

  async function updateCustomerPassword({
    authContext,
    preauth,
    resetCookie,
    newPassword,
    currentPassword,
    operation,
    context: requestedContext,
    request,
    response,
  }) {
    const now = clock();
    const context = requestedContext ?? authContext?.context ?? AUTH_CONTEXT.CUSTOMER;
    if (request) await consumeIpLimit(request, response, `password_${operation}`, 20, 3600);
    const resetParts = typeof resetCookie === 'string' ? resetCookie.split('.') : [];
    const resetFlow = operation === 'password_reset';
    const directAdminChange =
      context === AUTH_CONTEXT.ADMIN && operation === 'admin_password_change';
    const reauthCookie = request.authReauthCookie;
    const parts = directAdminChange
      ? []
      : resetFlow
        ? resetParts
        : typeof reauthCookie === 'string'
          ? reauthCookie.split('.')
          : [];
    if (!directAdminChange && parts.length !== 2)
      throw appError('Recent authorization is required.', 401, 'AUTHENTICATION_FAILED');
    const authorization = directAdminChange
      ? null
      : await AuthChallenge.findOne({
          challengeId: parts[0],
          purpose: resetFlow
            ? CHALLENGE_PURPOSE.RESET_AUTHORIZATION
            : CHALLENGE_PURPOSE.RECENT_REAUTHENTICATION,
          context,
          state: CHALLENGE_STATE.ACTIVE,
          expiresAt: { $gt: now },
          ...(resetFlow
            ? { browserContextDigest: preauth.digest }
            : {
                userId: authContext.user._id,
                sessionId: authContext.session.sessionId,
                authorizedOperation: operation,
                credentialVersion: authContext.user.credentialVersion,
              }),
        }).select('+secretDigest +browserContextDigest');
    const expectedDigest = directAdminChange
      ? null
      : resetFlow
        ? createProtectedDigest({
            secret: auth.refreshTokenHmacKey,
            purpose: 'password-reset-authorization-v1',
            fields: [parts[1]],
          })
        : createProtectedDigest({
            secret: auth.refreshTokenHmacKey,
            purpose: 'recent-reauthentication-v1',
            fields: [parts[1]],
          });
    if (
      !directAdminChange &&
      (!authorization || !compareProtectedDigests(authorization.secretDigest, expectedDigest))
    )
      throw appError('Recent authorization is invalid or expired.', 401, 'AUTHENTICATION_FAILED');
    const user = await User.findById(
      directAdminChange ? authContext.user._id : authorization.userId,
    ).select('+authMethods.password.hash +authMethods.google.subject');
    if (
      !user ||
      user.role !== roleForContext(context) ||
      user.status !== USER_STATUS.ACTIVE ||
      user.credentialVersion !==
        (authorization?.credentialVersion ?? authContext.user.credentialVersion)
    )
      throw loginFailed();
    if (
      directAdminChange &&
      (!user.authMethods?.password?.hash ||
        !(await verifyPassword(currentPassword, user.authMethods.password.hash)))
    )
      throw loginFailed();
    if (!resetFlow && operation === 'change_password' && !user.authMethods?.password?.hash)
      throw loginFailed();
    if (!resetFlow && operation === 'set_password' && user.authMethods?.password?.hash)
      throw appError('Password is already configured.', 409, 'CONFLICT');
    if (resetFlow && String(user._id) !== String(authorization.userId))
      throw registrationUnavailable();
    const passwordHash = await hashPassword(
      newPassword,
      auth.bcryptCost,
      context === AUTH_CONTEXT.ADMIN ? 'admin' : 'customer',
    );
    try {
      await withTransaction(async (transaction) => {
        const fenced = await User.updateOne(
          {
            _id: user._id,
            credentialVersion: user.credentialVersion,
            authStateVersion: user.authStateVersion,
            role: roleForContext(context),
            status: USER_STATUS.ACTIVE,
          },
          { $inc: { authStateVersion: 1 } },
          { session: transaction },
        );
        if (fenced.modifiedCount !== 1) throw loginFailed();
        const fresh = await User.findById(user._id)
          .select('+authMethods.password.hash +authMethods.google.subject')
          .session(transaction);
        fresh.authMethods = {
          ...(fresh.authMethods?.toObject?.() ?? fresh.authMethods ?? {}),
          password: { hash: passwordHash },
        };
        fresh.credentialVersion += 1;
        fresh.passwordChangedAt = now;
        await fresh.save({ session: transaction });
        const consumed =
          authorization &&
          (await AuthChallenge.updateOne(
            {
              _id: authorization._id,
              state: CHALLENGE_STATE.ACTIVE,
              expiresAt: { $gt: now },
              credentialVersion: user.credentialVersion,
            },
            { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
            { session: transaction },
          ));
        if (authorization && consumed.modifiedCount !== 1)
          throw appError('Authorization has already been used.', 401, 'AUTHENTICATION_FAILED');
        await AuthSession.updateMany(
          { userId: user._id, context, state: SESSION_STATE.ACTIVE },
          {
            $set: {
              state: SESSION_STATE.REVOKED,
              revokedAt: now,
              revocationReason: resetFlow ? 'password_reset' : 'password_change',
              updatedAt: now,
            },
          },
          { session: transaction },
        );
        const currentTokens = await AuthRefreshToken.find({
          userId: user._id,
          state: REFRESH_TOKEN_STATE.CURRENT,
        }).session(transaction);
        for (const token of currentTokens) {
          await AuthRefreshToken.updateOne(
            { _id: token._id, state: REFRESH_TOKEN_STATE.CURRENT },
            { $set: { state: REFRESH_TOKEN_STATE.REVOKED, updatedAt: now } },
            { session: transaction },
          );
        }
        await AuditLog.create(
          [
            {
              actorId: user._id,
              eventName: AUTH_AUDIT_EVENT.PASSWORD_RESET_SUCCEEDED,
              targetType: 'user',
              targetId: String(user._id),
              result: 'success',
              reasonCode: resetFlow
                ? 'PASSWORD_RESET'
                : operation === 'set_password'
                  ? 'PASSWORD_SET'
                  : 'PASSWORD_CHANGED',
              requestId: request.id,
              occurredAt: now,
              purgeAt: expiry(now, auditRetentionSeconds),
            },
          ],
          { session: transaction },
        );
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
    const notificationKind =
      context === AUTH_CONTEXT.ADMIN
        ? resetFlow
          ? 'admin_password_reset_notice'
          : 'admin_password_change_notice'
        : resetFlow
          ? 'password_reset_notice'
          : 'password_change_notice';
    try {
      await mail({ to: user.email, name: user.name, kind: notificationKind });
    } catch {
      /* committed change remains authoritative */
    }
    return { changed: true };
  }

  async function reauthenticatePassword({ authContext, password, operation, request, response }) {
    await consumeIpLimit(request, response, 'reauth_password', 20, 3600);
    const user = await User.findById(authContext.user._id).select('+authMethods.password.hash');
    if (
      !user?.authMethods?.password?.hash ||
      !(await verifyPassword(password, user.authMethods.password.hash))
    )
      throw loginFailed();
    const token = generateOpaqueToken();
    const challengeId = generateOpaqueToken();
    const now = clock();
    const expiresAt = expiry(now, AUTH_POLICY.RECENT_REAUTHORIZATION_TTL_SECONDS);
    const browserContextDigest = createProtectedDigest({
      secret: auth.csrfSecret,
      purpose: 'reauth-session-binding-v1',
      fields: [authContext.session.sessionId],
    });
    await AuthChallenge.create({
      challengeId,
      purpose: CHALLENGE_PURPOSE.RECENT_REAUTHENTICATION,
      context: AUTH_CONTEXT.CUSTOMER,
      userId: user._id,
      sessionId: authContext.session.sessionId,
      browserContextDigest,
      credentialVersion: user.credentialVersion,
      authorizedOperation: operation,
      secretDigest: createProtectedDigest({
        secret: auth.refreshTokenHmacKey,
        purpose: 'recent-reauthentication-v1',
        fields: [token],
      }),
      state: CHALLENGE_STATE.ACTIVE,
      issuedAt: now,
      expiresAt,
      purgeAt: expiry(expiresAt, daySeconds),
      createdAt: now,
      updatedAt: now,
    });
    return { token: `${challengeId}.${token}`, expiresAt };
  }

  async function createGoogleChallenge({
    preauth,
    authContext,
    request,
    response,
    purpose = 'login',
    reauthCookie,
  }) {
    if (!auth.google?.enabled)
      throw appError('Google sign-in is unavailable.', 503, 'AUTH_TEMPORARILY_UNAVAILABLE');
    if (purpose === 'link_google' && authContext)
      await consumeRecentAuthorization(reauthCookie, authContext, 'link_google', clock());
    await consumeIpLimit(request, response, `google_${purpose}_challenge`, 30, 3600);
    const now = clock();
    const challengeId = generateOpaqueToken();
    const nonce = generateOpaqueToken();
    const expiresAt = expiry(now, AUTH_POLICY.GOOGLE_NONCE_TTL_SECONDS);
    const browserContextDigest = authContext
      ? createProtectedDigest({
          secret: auth.csrfSecret,
          purpose: 'google-session-binding-v1',
          fields: [authContext.session.sessionId],
        })
      : preauth.digest;
    await AuthChallenge.create({
      challengeId,
      purpose: CHALLENGE_PURPOSE.GOOGLE_NONCE,
      context: AUTH_CONTEXT.CUSTOMER,
      ...(purpose !== 'login' ? { authorizedOperation: purpose } : {}),
      ...(authContext
        ? {
            userId: authContext.user._id,
            sessionId: authContext.session.sessionId,
            credentialVersion: authContext.user.credentialVersion,
          }
        : {}),
      browserContextDigest,
      secretDigest: createProtectedDigest({
        secret: auth.refreshTokenHmacKey,
        purpose: 'google-id-token-nonce-v1',
        fields: [nonce],
      }),
      state: CHALLENGE_STATE.ACTIVE,
      issuedAt: now,
      expiresAt,
      purgeAt: expiry(expiresAt, daySeconds),
      createdAt: now,
      updatedAt: now,
    });
    return { challengeId, nonce, expiresAt };
  }

  async function verifyGoogleToken(idToken, nonceChallenge, { operation } = {}) {
    let identity;
    try {
      identity = await googleVerifier(idToken, undefined, auth.google);
    } catch {
      throw appError('Google identity could not be verified.', 401, 'AUTHENTICATION_FAILED');
    }
    if (operation !== undefined && nonceChallenge.authorizedOperation !== operation)
      throw registrationUnavailable();
    if (operation === undefined && nonceChallenge.authorizedOperation)
      throw registrationUnavailable();
    const expected = createProtectedDigest({
      secret: auth.refreshTokenHmacKey,
      purpose: 'google-id-token-nonce-v1',
      fields: [identity.nonce],
    });
    const nonceDigest =
      nonceChallenge.secretDigest ??
      (await AuthChallenge.findById(nonceChallenge._id).select('+secretDigest')).secretDigest;
    if (!compareProtectedDigests(expected, nonceDigest))
      throw appError('Google identity could not be verified.', 401, 'AUTHENTICATION_FAILED');
    return identity;
  }

  async function consumeGoogleNonce(challenge, browserContextDigest, now, transaction) {
    const consumed = await AuthChallenge.updateOne(
      {
        _id: challenge._id,
        purpose: CHALLENGE_PURPOSE.GOOGLE_NONCE,
        state: CHALLENGE_STATE.ACTIVE,
        expiresAt: { $gt: now },
        browserContextDigest,
      },
      { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
      { session: transaction },
    );
    if (consumed.modifiedCount !== 1) throw registrationUnavailable();
  }

  async function googleAuthenticate({ challengeId, idToken, preauth, request, response }) {
    if (!auth.google?.enabled)
      throw appError('Google sign-in is unavailable.', 503, 'AUTH_TEMPORARILY_UNAVAILABLE');
    await consumeIpLimit(request, response, 'google_authentication', 30, 3600);
    const now = clock();
    const nonceChallenge = await AuthChallenge.findOne({
      challengeId,
      purpose: CHALLENGE_PURPOSE.GOOGLE_NONCE,
      context: AUTH_CONTEXT.CUSTOMER,
      state: CHALLENGE_STATE.ACTIVE,
      expiresAt: { $gt: now },
      browserContextDigest: preauth.digest,
      authorizedOperation: { $exists: false },
    }).select('+secretDigest');
    if (!nonceChallenge) throw registrationUnavailable();
    const identity = await verifyGoogleToken(idToken, nonceChallenge);
    const linked = await User.findOne({ 'authMethods.google.subject': identity.subject }).select(
      '+authMethods.google.subject',
    );
    if (linked) {
      if (
        linked.role !== USER_ROLE.CUSTOMER ||
        linked.status !== USER_STATUS.ACTIVE ||
        !linked.emailVerifiedAt
      )
        throw loginFailed();
      const sessionId = generateOpaqueToken();
      const refreshToken = generateOpaqueToken();
      const refreshTokenId = generateOpaqueToken();
      let records;
      await withTransaction(async (transaction) => {
        await consumeGoogleNonce(nonceChallenge, preauth.digest, now, transaction);
        records = await persistSession({
          userId: linked._id,
          credentialVersion: linked.credentialVersion,
          expectedAuthStateVersion: linked.authStateVersion,
          transaction,
          now,
          sessionId,
          refreshToken,
          refreshTokenId,
        });
        await invalidatePreauth(preauth.id, now, transaction);
        await AuditLog.create(
          [
            {
              actorId: linked._id,
              eventName: AUTH_AUDIT_EVENT.LOGIN_SUCCEEDED,
              targetType: 'user',
              targetId: String(linked._id),
              result: 'success',
              reasonCode: 'GOOGLE',
              requestId: request.id,
              occurredAt: now,
              purgeAt: expiry(now, auditRetentionSeconds),
            },
          ],
          { session: transaction },
        );
      });
      return {
        ...(await issueSessionResult(records, refreshToken, now)),
        user: publicUser(records.user),
      };
    }

    const collision = await User.findOne({ emailNormalized: identity.emailNormalized }).select(
      '_id role status',
    );
    if (collision) {
      await withTransaction((transaction) =>
        consumeGoogleNonce(nonceChallenge, preauth.digest, now, transaction),
      );
      throw appError(
        'This email is already associated with another sign-in method.',
        409,
        'ACCOUNT_LINK_REQUIRED',
      );
    }

    if (!identity.authoritativeEmail) {
      const parentId = generateOpaqueToken();
      const otpId = generateOpaqueToken();
      const parentExpiry = expiry(now, AUTH_POLICY.RECOVERY_PARENT_TTL_SECONDS);
      const otpExpiry = expiry(now, AUTH_POLICY.OTP_TTL_SECONDS);
      const otp = generateEmailOtp();
      await consumeLimit({
        scope: RATE_LIMIT_SCOPE.EMAIL,
        action: 'otp_send',
        subject: identity.emailNormalized,
        limit: AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR,
        windowSeconds: 3600,
        response,
        now,
      });
      const pending = {
        challengeId: parentId,
        purpose: CHALLENGE_PURPOSE.PENDING_GOOGLE_IDENTITY,
        context: AUTH_CONTEXT.CUSTOMER,
        pendingGoogleSubject: identity.subject,
        pendingGoogleEmail: identity.email,
        pendingGoogleName: identity.name,
        emailNormalized: identity.emailNormalized,
        browserContextDigest: preauth.digest,
        state: CHALLENGE_STATE.ACTIVE,
        issuedAt: now,
        expiresAt: parentExpiry,
        purgeAt: expiry(parentExpiry, daySeconds),
        createdAt: now,
        updatedAt: now,
      };
      const otpChallenge = {
        challengeId: otpId,
        purpose: CHALLENGE_PURPOSE.GOOGLE_EMAIL_VERIFICATION_OTP,
        context: AUTH_CONTEXT.CUSTOMER,
        emailNormalized: identity.emailNormalized,
        browserContextDigest: preauth.digest,
        parentChallengeId: parentId,
        secretDigest: digestEmailOtp({
          otp,
          purpose: CHALLENGE_PURPOSE.GOOGLE_EMAIL_VERIFICATION_OTP,
          challengeId: otpId,
          secret: auth.otpHmacKey,
        }),
        state: CHALLENGE_STATE.ACTIVE,
        attemptCount: 0,
        maxAttempts: AUTH_POLICY.OTP_MAX_ATTEMPTS,
        issuedAt: now,
        expiresAt: otpExpiry,
        purgeAt: expiry(parentExpiry, daySeconds),
        createdAt: now,
        updatedAt: now,
      };
      await withTransaction(async (transaction) => {
        await consumeGoogleNonce(nonceChallenge, preauth.digest, now, transaction);
        await AuthChallenge.create([pending], { session: transaction });
        await AuthChallenge.create([otpChallenge], { session: transaction });
      });
      try {
        await mail({
          to: identity.email,
          name: identity.name,
          otp,
          expiresAt: otpExpiry,
          kind: 'google_email_verification',
        });
      } catch {
        /* the pending state is durable; no token or provider detail is exposed */
      }
      return {
        verificationRequired: true,
        verificationChallengeId: parentId,
        expiresAt: parentExpiry,
      };
    }

    const userId = new mongoose.Types.ObjectId();
    const sessionId = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    const refreshTokenId = generateOpaqueToken();
    let records;
    try {
      await withTransaction(async (transaction) => {
        await consumeGoogleNonce(nonceChallenge, preauth.digest, now, transaction);
        const [user] = await User.create(
          [
            {
              _id: userId,
              name: identity.name,
              email: identity.email,
              emailNormalized: identity.emailNormalized,
              emailVerifiedAt: now,
              role: USER_ROLE.CUSTOMER,
              status: USER_STATUS.ACTIVE,
              credentialVersion: 0,
              authStateVersion: 0,
              authMethods: { google: { subject: identity.subject } },
            },
          ],
          { session: transaction },
        );
        records = await persistSession({
          userId: user._id,
          credentialVersion: user.credentialVersion,
          expectedAuthStateVersion: user.authStateVersion,
          transaction,
          now,
          sessionId,
          refreshToken,
          refreshTokenId,
        });
        await invalidatePreauth(preauth.id, now, transaction);
      });
    } catch (error) {
      if (error?.code === 11000)
        throw appError(
          'This email is already associated with another sign-in method.',
          409,
          'ACCOUNT_LINK_REQUIRED',
        );
      throw error instanceof AppError ? error : unavailable();
    }
    return {
      ...(await issueSessionResult(records, refreshToken, now)),
      user: publicUser(records.user),
    };
  }

  async function issueSessionResult(records, refreshToken, now) {
    const session = records.session;
    return {
      accessToken: signAccessToken({ user: records.user, session, configuration: auth, now }),
      refreshToken,
      session,
      user: records.user,
      csrfToken: createSessionCsrfToken(session, auth),
    };
  }

  async function invalidatePreauth(contextId, now, transaction) {
    const result = await AuthChallenge.updateOne(
      {
        challengeId: contextId,
        purpose: CHALLENGE_PURPOSE.PRE_AUTH_CONTEXT,
        context: AUTH_CONTEXT.CUSTOMER,
        state: CHALLENGE_STATE.ACTIVE,
        expiresAt: { $gt: now },
      },
      { $set: { state: CHALLENGE_STATE.INVALIDATED, updatedAt: now } },
      { session: transaction },
    );
    if (result.modifiedCount !== 1) throw registrationUnavailable();
  }

  async function resendGoogleEmail({ verificationChallengeId, preauth, request, response }) {
    const now = clock();
    await consumeIpLimit(request, response, 'google_email_resend', 30, 3600);
    const parent = await AuthChallenge.findOne({
      challengeId: verificationChallengeId,
      purpose: CHALLENGE_PURPOSE.PENDING_GOOGLE_IDENTITY,
      context: AUTH_CONTEXT.CUSTOMER,
      browserContextDigest: preauth.digest,
      state: CHALLENGE_STATE.ACTIVE,
      expiresAt: { $gt: now },
    }).select('+pendingGoogleSubject');
    if (!parent) throw registrationUnavailable();
    const previous = await AuthChallenge.findOne({
      parentChallengeId: verificationChallengeId,
      purpose: CHALLENGE_PURPOSE.GOOGLE_EMAIL_VERIFICATION_OTP,
      state: CHALLENGE_STATE.ACTIVE,
    }).sort({ issuedAt: -1 });
    if (
      previous &&
      now.getTime() - previous.issuedAt.getTime() < AUTH_POLICY.OTP_RESEND_COOLDOWN_SECONDS * 1000
    )
      throwRateLimit(
        response,
        AUTH_POLICY.OTP_RESEND_COOLDOWN_SECONDS -
          Math.floor((now.getTime() - previous.issuedAt.getTime()) / 1000),
      );
    await consumeLimit({
      scope: RATE_LIMIT_SCOPE.EMAIL,
      action: 'otp_send',
      subject: parent.emailNormalized,
      limit: AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR,
      windowSeconds: 3600,
      response,
      now,
    });
    const expiresAt = expiry(now, AUTH_POLICY.OTP_TTL_SECONDS);
    if (expiresAt > parent.expiresAt) throw registrationUnavailable();
    const otp = generateEmailOtp();
    const challengeId = generateOpaqueToken();
    await withTransaction(async (transaction) => {
      if (previous) {
        const changed = await AuthChallenge.updateOne(
          { _id: previous._id, state: CHALLENGE_STATE.ACTIVE },
          { $set: { state: CHALLENGE_STATE.INVALIDATED, updatedAt: now } },
          { session: transaction },
        );
        if (changed.modifiedCount !== 1) throw registrationUnavailable();
      }
      await AuthChallenge.create(
        [
          {
            challengeId,
            purpose: CHALLENGE_PURPOSE.GOOGLE_EMAIL_VERIFICATION_OTP,
            context: AUTH_CONTEXT.CUSTOMER,
            emailNormalized: parent.emailNormalized,
            browserContextDigest: preauth.digest,
            parentChallengeId: verificationChallengeId,
            secretDigest: digestEmailOtp({
              otp,
              purpose: CHALLENGE_PURPOSE.GOOGLE_EMAIL_VERIFICATION_OTP,
              challengeId,
              secret: auth.otpHmacKey,
            }),
            state: CHALLENGE_STATE.ACTIVE,
            attemptCount: 0,
            maxAttempts: AUTH_POLICY.OTP_MAX_ATTEMPTS,
            issuedAt: now,
            expiresAt,
            purgeAt: expiry(parent.expiresAt, daySeconds),
            createdAt: now,
            updatedAt: now,
          },
        ],
        { session: transaction },
      );
    });
    try {
      await mail({
        to: parent.pendingGoogleEmail,
        name: parent.pendingGoogleName,
        otp,
        expiresAt,
        kind: 'google_email_verification',
      });
    } catch {
      /* replacement is final; keep delivery details out of public errors */
    }
    return { verificationChallengeId, expiresAt };
  }

  async function verifyGoogleEmail({ verificationChallengeId, otp, preauth, request, response }) {
    const now = clock();
    await consumeIpLimit(request, response, 'google_email_verify', 30, 3600);
    const parent = await AuthChallenge.findOne({
      challengeId: verificationChallengeId,
      purpose: CHALLENGE_PURPOSE.PENDING_GOOGLE_IDENTITY,
      context: AUTH_CONTEXT.CUSTOMER,
      browserContextDigest: preauth.digest,
      state: CHALLENGE_STATE.ACTIVE,
      expiresAt: { $gt: now },
    }).select('+pendingGoogleSubject');
    const challenge =
      parent &&
      (await AuthChallenge.findOne({
        parentChallengeId: verificationChallengeId,
        purpose: CHALLENGE_PURPOSE.GOOGLE_EMAIL_VERIFICATION_OTP,
        state: CHALLENGE_STATE.ACTIVE,
        browserContextDigest: preauth.digest,
      })
        .select('+secretDigest')
        .sort({ issuedAt: -1 }));
    if (!parent || !challenge || isExpired(challenge.expiresAt, now))
      throw registrationUnavailable();
    const digest = digestEmailOtp({
      otp,
      purpose: challenge.purpose,
      challengeId: challenge.challengeId,
      secret: auth.otpHmacKey,
    });
    if (!compareProtectedDigests(digest, challenge.secretDigest)) {
      await recordIncorrectOtp({ challenge, response, now });
    }
    const userId = new mongoose.Types.ObjectId();
    const sessionId = generateOpaqueToken();
    const refreshToken = generateOpaqueToken();
    const refreshTokenId = generateOpaqueToken();
    let records;
    try {
      await withTransaction(async (transaction) => {
        const consumed = await AuthChallenge.updateOne(
          {
            _id: challenge._id,
            state: CHALLENGE_STATE.ACTIVE,
            expiresAt: { $gt: now },
            browserContextDigest: preauth.digest,
          },
          { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
          { session: transaction },
        );
        const parentConsumed = await AuthChallenge.updateOne(
          { _id: parent._id, state: CHALLENGE_STATE.ACTIVE, expiresAt: { $gt: now } },
          { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
          { session: transaction },
        );
        if (consumed.modifiedCount !== 1 || parentConsumed.modifiedCount !== 1)
          throw registrationUnavailable();
        if (await User.exists({ emailNormalized: parent.emailNormalized }).session(transaction))
          throw appError(
            'This email is already associated with another sign-in method.',
            409,
            'ACCOUNT_LINK_REQUIRED',
          );
        const [user] = await User.create(
          [
            {
              _id: userId,
              name: parent.pendingGoogleName,
              email: parent.pendingGoogleEmail,
              emailNormalized: parent.emailNormalized,
              emailVerifiedAt: now,
              role: USER_ROLE.CUSTOMER,
              status: USER_STATUS.ACTIVE,
              credentialVersion: 0,
              authStateVersion: 0,
              authMethods: { google: { subject: parent.pendingGoogleSubject } },
            },
          ],
          { session: transaction },
        );
        records = await persistSession({
          userId: user._id,
          credentialVersion: user.credentialVersion,
          expectedAuthStateVersion: user.authStateVersion,
          transaction,
          now,
          sessionId,
          refreshToken,
          refreshTokenId,
        });
        await invalidatePreauth(preauth.id, now, transaction);
      });
    } catch (error) {
      if (error?.code === 11000)
        throw appError(
          'This email is already associated with another sign-in method.',
          409,
          'ACCOUNT_LINK_REQUIRED',
        );
      throw error instanceof AppError ? error : unavailable();
    }
    return {
      ...(await issueSessionResult(records, refreshToken, now)),
      user: publicUser(records.user),
    };
  }

  async function verifyGoogleReauthentication({
    challengeId,
    idToken,
    authContext,
    request,
    response,
  }) {
    await consumeIpLimit(request, response, 'reauth_google_verify', 20, 3600);
    if (!auth.google?.enabled)
      throw appError('Google sign-in is unavailable.', 503, 'AUTH_TEMPORARILY_UNAVAILABLE');
    const now = clock();
    const browserContextDigest = createProtectedDigest({
      secret: auth.csrfSecret,
      purpose: 'google-session-binding-v1',
      fields: [authContext.session.sessionId],
    });
    const challenge = await AuthChallenge.findOne({
      challengeId,
      purpose: CHALLENGE_PURPOSE.GOOGLE_NONCE,
      context: AUTH_CONTEXT.CUSTOMER,
      userId: authContext.user._id,
      sessionId: authContext.session.sessionId,
      credentialVersion: authContext.user.credentialVersion,
      authorizedOperation: {
        $in: ['change_password', 'set_password', 'link_google', 'unlink_google'],
      },
      browserContextDigest,
      state: CHALLENGE_STATE.ACTIVE,
      expiresAt: { $gt: now },
    }).select('+secretDigest');
    if (!challenge) throw registrationUnavailable();
    const operation = challenge.authorizedOperation;
    const identity = await verifyGoogleToken(idToken, challenge, { operation });
    const user = await User.findById(authContext.user._id).select('+authMethods.google.subject');
    if (!user?.authMethods?.google?.subject || user.authMethods.google.subject !== identity.subject)
      throw loginFailed();
    const token = generateOpaqueToken();
    const reauthId = generateOpaqueToken();
    const expiresAt = expiry(now, AUTH_POLICY.RECENT_REAUTHORIZATION_TTL_SECONDS);
    const reauth = {
      challengeId: reauthId,
      purpose: CHALLENGE_PURPOSE.RECENT_REAUTHENTICATION,
      context: AUTH_CONTEXT.CUSTOMER,
      userId: user._id,
      sessionId: authContext.session.sessionId,
      browserContextDigest,
      credentialVersion: user.credentialVersion,
      authorizedOperation: operation,
      secretDigest: createProtectedDigest({
        secret: auth.refreshTokenHmacKey,
        purpose: 'recent-reauthentication-v1',
        fields: [token],
      }),
      state: CHALLENGE_STATE.ACTIVE,
      issuedAt: now,
      expiresAt,
      purgeAt: expiry(expiresAt, daySeconds),
      createdAt: now,
      updatedAt: now,
    };
    await withTransaction(async (transaction) => {
      await consumeGoogleNonce(challenge, browserContextDigest, now, transaction);
      await AuthChallenge.create([reauth], { session: transaction });
    });
    return { token: `${reauthId}.${token}`, expiresAt };
  }

  async function consumeRecentAuthorization(cookie, authContext, operation, now) {
    const parts = typeof cookie === 'string' ? cookie.split('.') : [];
    if (parts.length !== 2)
      throw appError('Recent authentication is required.', 401, 'AUTHENTICATION_FAILED');
    const grant = await AuthChallenge.findOne({
      challengeId: parts[0],
      purpose: CHALLENGE_PURPOSE.RECENT_REAUTHENTICATION,
      context: AUTH_CONTEXT.CUSTOMER,
      userId: authContext.user._id,
      sessionId: authContext.session.sessionId,
      credentialVersion: authContext.user.credentialVersion,
      authorizedOperation: operation,
      state: CHALLENGE_STATE.ACTIVE,
      expiresAt: { $gt: now },
    }).select('+secretDigest');
    if (
      !grant ||
      !compareProtectedDigests(
        grant.secretDigest,
        createProtectedDigest({
          secret: auth.refreshTokenHmacKey,
          purpose: 'recent-reauthentication-v1',
          fields: [parts[1]],
        }),
      )
    )
      throw appError('Recent authentication is invalid or expired.', 401, 'AUTHENTICATION_FAILED');
    return grant;
  }

  async function googleLink({
    challengeId,
    idToken,
    authContext,
    reauthCookie,
    request,
    response,
  }) {
    const now = clock();
    await consumeIpLimit(request, response, 'google_link', 20, 3600);
    const grant = await consumeRecentAuthorization(reauthCookie, authContext, 'link_google', now);
    const binding = createProtectedDigest({
      secret: auth.csrfSecret,
      purpose: 'google-session-binding-v1',
      fields: [authContext.session.sessionId],
    });
    const challenge = await AuthChallenge.findOne({
      challengeId,
      purpose: CHALLENGE_PURPOSE.GOOGLE_NONCE,
      context: AUTH_CONTEXT.CUSTOMER,
      userId: authContext.user._id,
      sessionId: authContext.session.sessionId,
      credentialVersion: authContext.user.credentialVersion,
      authorizedOperation: 'link_google',
      browserContextDigest: binding,
      state: CHALLENGE_STATE.ACTIVE,
      expiresAt: { $gt: now },
    }).select('+secretDigest');
    if (!challenge) throw registrationUnavailable();
    const identity = await verifyGoogleToken(idToken, challenge, { operation: 'link_google' });
    if (identity.emailNormalized !== authContext.user.emailNormalized)
      throw appError(
        'Google email must match the verified account email.',
        409,
        'LINK_EMAIL_MISMATCH',
      );
    const subjectOwner = await User.findOne({ 'authMethods.google.subject': identity.subject });
    if (subjectOwner && String(subjectOwner._id) !== String(authContext.user._id))
      throw appError(
        'This Google identity is already linked.',
        409,
        'GOOGLE_SUBJECT_ALREADY_LINKED',
      );
    try {
      await withTransaction(async (transaction) => {
        const fenced = await User.updateOne(
          {
            _id: authContext.user._id,
            credentialVersion: authContext.user.credentialVersion,
            authStateVersion: authContext.user.authStateVersion,
            status: USER_STATUS.ACTIVE,
          },
          { $inc: { authStateVersion: 1 } },
          { session: transaction },
        );
        if (fenced.modifiedCount !== 1) throw loginFailed();
        const nonceConsumed = await AuthChallenge.updateOne(
          {
            _id: challenge._id,
            state: CHALLENGE_STATE.ACTIVE,
            expiresAt: { $gt: now },
            browserContextDigest: binding,
          },
          { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
          { session: transaction },
        );
        const grantConsumed = await AuthChallenge.updateOne(
          {
            _id: grant._id,
            state: CHALLENGE_STATE.ACTIVE,
            expiresAt: { $gt: now },
            credentialVersion: authContext.user.credentialVersion,
          },
          { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
          { session: transaction },
        );
        if (nonceConsumed.modifiedCount !== 1 || grantConsumed.modifiedCount !== 1)
          throw loginFailed();
        const user = await User.findById(authContext.user._id)
          .select('+authMethods.password.hash +authMethods.google.subject')
          .session(transaction);
        if (user.authMethods?.google?.subject)
          throw appError('A Google identity is already linked.', 409, 'CONFLICT');
        user.authMethods = {
          ...(user.authMethods?.toObject?.() ?? user.authMethods ?? {}),
          google: { subject: identity.subject },
        };
        user.credentialVersion += 1;
        await user.save({ session: transaction });
        await revokeCustomerSessions(user._id, now, 'credential_change', transaction);
        await AuditLog.create(
          [
            {
              actorId: user._id,
              eventName: AUTH_AUDIT_EVENT.ACCOUNT_LINKED,
              targetType: 'user',
              targetId: String(user._id),
              result: 'success',
              reasonCode: 'GOOGLE_LINKED',
              requestId: request.id,
              occurredAt: now,
              purgeAt: expiry(now, auditRetentionSeconds),
            },
          ],
          { session: transaction },
        );
      });
    } catch (error) {
      if (error?.code === 11000)
        throw appError(
          'This Google identity is already linked.',
          409,
          'GOOGLE_SUBJECT_ALREADY_LINKED',
        );
      throw error instanceof AppError ? error : unavailable();
    }
    return { linked: true };
  }

  async function revokeCustomerSessions(userId, now, reason, transaction) {
    await AuthSession.updateMany(
      { userId, context: AUTH_CONTEXT.CUSTOMER, state: SESSION_STATE.ACTIVE },
      {
        $set: {
          state: SESSION_STATE.REVOKED,
          revokedAt: now,
          revocationReason: reason,
          updatedAt: now,
        },
      },
      { session: transaction },
    );
    const tokens = await AuthRefreshToken.find({
      userId,
      state: REFRESH_TOKEN_STATE.CURRENT,
    }).session(transaction);
    for (const token of tokens)
      await AuthRefreshToken.updateOne(
        { _id: token._id, state: REFRESH_TOKEN_STATE.CURRENT },
        { $set: { state: REFRESH_TOKEN_STATE.REVOKED, updatedAt: now } },
        { session: transaction },
      );
  }

  async function googleUnlink({ authContext, reauthCookie, request, response }) {
    const now = clock();
    await consumeIpLimit(request, response, 'google_unlink', 20, 3600);
    const grant = await consumeRecentAuthorization(reauthCookie, authContext, 'unlink_google', now);
    const user = await User.findById(authContext.user._id).select(
      '+authMethods.password.hash +authMethods.google.subject',
    );
    if (!user?.authMethods?.google?.subject)
      throw appError('Google is not linked.', 409, 'CONFLICT');
    if (!user.authMethods?.password?.hash)
      throw appError('At least one sign-in method must remain.', 409, 'LAST_AUTH_METHOD');
    await withTransaction(async (transaction) => {
      const fenced = await User.updateOne(
        {
          _id: user._id,
          credentialVersion: user.credentialVersion,
          authStateVersion: user.authStateVersion,
          status: USER_STATUS.ACTIVE,
        },
        { $inc: { authStateVersion: 1 } },
        { session: transaction },
      );
      if (fenced.modifiedCount !== 1) throw loginFailed();
      const consumed = await AuthChallenge.updateOne(
        { _id: grant._id, state: CHALLENGE_STATE.ACTIVE, expiresAt: { $gt: now } },
        { $set: { state: CHALLENGE_STATE.CONSUMED, consumedAt: now, updatedAt: now } },
        { session: transaction },
      );
      if (consumed.modifiedCount !== 1) throw loginFailed();
      const fresh = await User.findById(user._id)
        .select('+authMethods.password.hash +authMethods.google.subject')
        .session(transaction);
      fresh.authMethods = { password: fresh.authMethods.password };
      fresh.credentialVersion += 1;
      await fresh.save({ session: transaction });
      await revokeCustomerSessions(user._id, now, 'credential_change', transaction);
      await AuditLog.create(
        [
          {
            actorId: user._id,
            eventName: AUTH_AUDIT_EVENT.ACCOUNT_UNLINKED,
            targetType: 'user',
            targetId: String(user._id),
            result: 'success',
            reasonCode: 'GOOGLE_UNLINKED',
            requestId: request.id,
            occurredAt: now,
            purgeAt: expiry(now, auditRetentionSeconds),
          },
        ],
        { session: transaction },
      );
    });
    return { unlinked: true };
  }

  function safeProfile(user) {
    return {
      id: String(user._id),
      name: user.name,
      email: user.email,
      mobile: user.mobile ?? null,
    };
  }

  async function readProfile(userId, context) {
    const user = await User.findOne({
      _id: userId,
      role: roleForContext(context),
      status: USER_STATUS.ACTIVE,
    });
    if (!user) throw loginFailed();
    return safeProfile(user);
  }

  async function updateProfile(userId, context, changes, request) {
    const user = await User.findOne({
      _id: userId,
      role: roleForContext(context),
      status: USER_STATUS.ACTIVE,
    });
    if (!user) throw loginFailed();
    if (typeof changes.name === 'string') user.name = changes.name;
    if (context === AUTH_CONTEXT.CUSTOMER && typeof changes.mobile === 'string') {
      if (changes.mobile !== user.mobile) user.mobileVerifiedAt = null;
      user.mobile = changes.mobile;
    }
    await user.save();
    await saveAudit({
      actorId: user._id,
      eventName: AUTH_AUDIT_EVENT.PROFILE_UPDATED,
      targetType: 'user',
      targetId: String(user._id),
      result: 'success',
      reasonCode: context === AUTH_CONTEXT.ADMIN ? 'ADMIN_PROFILE_UPDATED' : 'PROFILE_UPDATED',
      requestId: request?.id,
    });
    return safeProfile(user);
  }

  return {
    getOrCreatePreauth,
    register,
    resendRegistration,
    verifyRegistration,
    login,
    refresh,
    logoutCurrent,
    logoutAll,
    forgotPassword,
    resendPasswordReset,
    verifyPasswordResetOtp,
    updateCustomerPassword,
    reauthenticatePassword,
    createGoogleChallenge,
    googleAuthenticate,
    resendGoogleEmail,
    verifyGoogleEmail,
    verifyGoogleReauthentication,
    googleLink,
    googleUnlink,
    readProfile,
    updateProfile,
    createCustomerSession: issueSession,
    consumeLimit,
    withTransaction,
    mail,
    publicUser,
    createSessionCsrfToken: (session) => createSessionCsrfToken(session, auth),
    createPreauthCsrfToken: (contextId, context = AUTH_CONTEXT.CUSTOMER) =>
      createPreauthCsrfToken(contextId, auth, context),
    configuration,
  };
}
