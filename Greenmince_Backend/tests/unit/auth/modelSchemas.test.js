import { describe, expect, it } from 'vitest';
import bcrypt from 'bcrypt';
import User from '../../../src/models/User.js';
import PendingRegistration from '../../../src/models/auth/PendingRegistration.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import AuthRefreshToken from '../../../src/models/auth/AuthRefreshToken.js';
import AuthChallenge from '../../../src/models/auth/AuthChallenge.js';
import AuthRateLimit from '../../../src/models/auth/AuthRateLimit.js';
import AuditLog from '../../../src/models/AuditLog.js';

describe('authentication persistence schema contracts', () => {
  it('uses canonical collections and creates no device tracking fields', () => {
    expect(User.collection.collectionName).toBe('users');
    expect(PendingRegistration.collection.collectionName).toBe('pendingRegistrations');
    expect(AuthSession.collection.collectionName).toBe('authSessions');
    expect(AuthRefreshToken.collection.collectionName).toBe('authRefreshTokens');
    expect(AuthChallenge.collection.collectionName).toBe('authChallenges');
    expect(AuthRateLimit.collection.collectionName).toBe('authRateLimits');
    expect(AuditLog.collection.collectionName).toBe('auditLogs');
    for (const field of [
      'deviceId',
      'deviceName',
      'userAgent',
      'browser',
      'operatingSystem',
      'fingerprint',
      'location',
      'ipAddress',
    ]) {
      expect(AuthSession.schema.path(field)).toBeUndefined();
    }
  });
  it('declares unique normalized email and partial Google subject indexes', () => {
    const indexes = User.schema.indexes();
    expect(indexes.some(([keys, options]) => keys.emailNormalized === 1 && options.unique)).toBe(
      true,
    );
    expect(
      indexes.some(
        ([keys, options]) =>
          keys['authMethods.google.subject'] === 1 &&
          options.unique &&
          options.partialFilterExpression,
      ),
    ).toBe(true);
  });
  it('permits an email-verified active administrator without MFA under the approved initial policy', async () => {
    const user = new User({
      name: 'Admin Person',
      email: 'admin@example.test',
      emailNormalized: 'admin@example.test',
      emailVerifiedAt: new Date(),
      role: 'admin',
      status: 'active',
      authMethods: { password: { hash: await bcrypt.hash('synthetic-admin-password', 4) } },
    });
    await expect(user.validate()).resolves.toBeUndefined();
  });
  it('enforces session absolute deadline and OTP lifetime in schema validation', async () => {
    const now = new Date();
    const session = new AuthSession({
      sessionId: 's'.repeat(32),
      userId: '665000000000000000000001',
      context: 'admin',
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + 86400000),
      credentialVersion: 0,
      purgeAt: new Date(now.getTime() + 86400000),
    });
    await expect(session.validate()).resolves.toBeUndefined();
    session.absoluteExpiresAt = new Date(now.getTime() + 86401000);
    await expect(session.validate()).rejects.toThrow(/absolute lifetime/);
    const otp = new AuthChallenge({
      challengeId: 'c'.repeat(32),
      purpose: 'registration_otp',
      context: 'customer',
      emailNormalized: 'a@example.com',
      browserContextDigest: 'x'.repeat(43),
      pendingRegistrationId: 'r'.repeat(32),
      registrationRevision: 1,
      secretDigest: 'd'.repeat(43),
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 600000),
      purgeAt: new Date(now.getTime() + 3600000),
    });
    await expect(otp.validate()).rejects.toThrow(/exactly 300 seconds/);
  });
  it('enforces revocation field consistency and the exact pending-registration parent lifetime', async () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const session = new AuthSession({
      sessionId: 's'.repeat(32),
      userId: '665000000000000000000001',
      context: 'customer',
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + 30 * 86400000),
      state: 'revoked',
      credentialVersion: 0,
      revokedAt: now,
      purgeAt: new Date(now.getTime() + 31 * 86400000),
    });
    await expect(session.validate()).rejects.toThrow(/safe reason code/);
    session.revocationReason = 'logout';
    await expect(session.validate()).resolves.toBeUndefined();

    const pending = new PendingRegistration({
      registrationId: 'r'.repeat(32),
      emailNormalized: 'person@example.in',
      email: 'person@example.in',
      name: 'Person Name',
      mobile: '+919876543210',
      passwordHash: `$2b$04$${'a'.repeat(53)}`,
      credentialBindingDigest: 'b'.repeat(43),
      preAuthContextDigest: 'c'.repeat(43),
      currentChallengeId: 'd'.repeat(32),
      revision: 1,
      state: 'pending',
      createdAt: now,
      expiresAt: new Date(now.getTime() + 1800000),
      purgeAt: new Date(now.getTime() + 3600000),
    });
    await expect(pending.validate()).resolves.toBeUndefined();
    pending.expiresAt = new Date(now.getTime() + 1799999);
    await expect(pending.validate()).rejects.toThrow(/exactly 30 minutes/);
  });
  it('requires refresh digests to be canonical protected 32-byte HMAC encodings', async () => {
    const token = new AuthRefreshToken({
      tokenId: 't'.repeat(32),
      sessionId: 's'.repeat(32),
      userId: '665000000000000000000001',
      tokenDigest: '!'.repeat(43),
      issuedAt: new Date('2026-01-01T00:00:00Z'),
      expiresAt: new Date('2026-01-02T00:00:00Z'),
      state: 'current',
      purgeAt: new Date('2026-01-03T00:00:00Z'),
    });
    await expect(token.validate()).rejects.toThrow(/tokenDigest/);
    token.tokenDigest = 'A'.repeat(43);
    await expect(token.validate()).resolves.toBeUndefined();
  });
  it.each([
    [
      'registration_otp',
      { context: 'customer', pendingRegistrationId: 'r'.repeat(32), registrationRevision: 1 },
    ],
    [
      'password_reset_otp',
      {
        context: 'customer',
        userId: '665000000000000000000001',
        parentChallengeId: 'p'.repeat(32),
      },
    ],
    ['google_email_verification_otp', { context: 'customer', parentChallengeId: 'g'.repeat(32) }],
    [
      'admin_email_verification_otp',
      { context: 'admin', pendingRegistrationId: 'r'.repeat(32), registrationRevision: 1 },
    ],
    [
      'admin_password_reset_otp',
      { context: 'admin', userId: '665000000000000000000001', parentChallengeId: 'p'.repeat(32) },
    ],
  ])('accepts valid %s challenge persistence', async (purpose, binding) => {
    const issuedAt = new Date('2026-01-01T00:00:00Z');
    const challenge = new AuthChallenge({
      challengeId: 'c'.repeat(32),
      purpose,
      emailNormalized: 'person@example.in',
      browserContextDigest: 'b'.repeat(43),
      secretDigest: 's'.repeat(43),
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 300000),
      purgeAt: new Date(issuedAt.getTime() + 3600000),
      ...binding,
    });
    await expect(challenge.validate()).resolves.toBeUndefined();
  });
  it.each([
    ['pre_auth_context', { context: 'customer', secretDigest: 's'.repeat(43) }, 1800000],
    [
      'recovery_parent',
      {
        context: 'customer',
        emailNormalized: 'person@example.in',
        browserContextDigest: 'b'.repeat(43),
      },
      1800000,
    ],
    [
      'pending_google_identity',
      {
        context: 'customer',
        pendingGoogleSubject: 'google-subject',
        pendingGoogleEmail: 'person@example.in',
        pendingGoogleName: 'Person Name',
        browserContextDigest: 'b'.repeat(43),
      },
      1800000,
    ],
    [
      'google_nonce',
      { context: 'customer', secretDigest: 's'.repeat(43), browserContextDigest: 'b'.repeat(43) },
      300000,
    ],
    [
      'account_link',
      {
        context: 'customer',
        userId: '665000000000000000000001',
        sessionId: 's'.repeat(32),
        browserContextDigest: 'b'.repeat(43),
        credentialVersion: 0,
        authorizedOperation: 'link_google',
      },
      300000,
    ],
    [
      'reset_authorization',
      {
        context: 'customer',
        userId: '665000000000000000000001',
        parentChallengeId: 'p'.repeat(32),
        browserContextDigest: 'b'.repeat(43),
        credentialVersion: 0,
      },
      900000,
    ],
    [
      'recent_reauthentication',
      {
        context: 'customer',
        userId: '665000000000000000000001',
        sessionId: 's'.repeat(32),
        browserContextDigest: 'b'.repeat(43),
        credentialVersion: 0,
        authorizedOperation: 'link_google',
      },
      300000,
    ],
  ])('accepts valid %s security-context persistence', async (purpose, binding, lifetime) => {
    const issuedAt = new Date('2026-01-01T00:00:00Z');
    const challenge = new AuthChallenge({
      challengeId: 'c'.repeat(32),
      purpose,
      secretDigest: 's'.repeat(43),
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + lifetime),
      purgeAt: new Date(issuedAt.getTime() + lifetime + 1000),
      ...binding,
    });
    await expect(challenge.validate()).resolves.toBeUndefined();
  });
  it('rejects inconsistent challenge states, malformed digests and invalid purpose bindings', async () => {
    const issuedAt = new Date('2026-01-01T00:00:00Z');
    const base = {
      challengeId: 'c'.repeat(32),
      purpose: 'pre_auth_context',
      context: 'customer',
      secretDigest: 's'.repeat(43),
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 1800000),
      purgeAt: new Date(issuedAt.getTime() + 1800000),
    };
    await expect(new AuthChallenge({ ...base, state: 'consumed' }).validate()).rejects.toThrow(
      /consumption timestamp/,
    );
    await expect(
      new AuthChallenge({ ...base, state: 'locked', attemptCount: 1 }).validate(),
    ).rejects.toThrow(/exhausted their attempts/);
    await expect(
      new AuthChallenge({ ...base, browserContextDigest: 'bad-digest' }).validate(),
    ).rejects.toThrow(/browserContextDigest/);
    await expect(
      new AuthChallenge({ ...base, expiresAt: issuedAt, purgeAt: issuedAt }).validate(),
    ).rejects.toThrow(/later than issuance/);
    await expect(
      new AuthChallenge({
        ...base,
        purpose: 'google_email_verification_otp',
        context: 'customer',
        emailNormalized: 'person@example.in',
        browserContextDigest: 'b'.repeat(43),
        expiresAt: new Date(issuedAt.getTime() + 300000),
        parentChallengeId: undefined,
      }).validate(),
    ).rejects.toThrow(/pending-identity parent/);
    await expect(
      new AuthChallenge({
        ...base,
        purpose: 'recovery_parent',
        context: 'unknown',
        emailNormalized: 'person@example.in',
        browserContextDigest: 'b'.repeat(43),
      }).validate(),
    ).rejects.toThrow(/explicit authentication context/);
  });
  it('rejects unsafe user identity mutation middleware paths', async () => {
    await expect(
      User.updateOne({}, { $set: { emailNormalized: 'attacker@example.com' } }),
    ).rejects.toThrow();
    await expect(User.updateOne({}, { $unset: { email: 1 } })).rejects.toThrow();
    await expect(
      User.findByIdAndUpdate('665000000000000000000001', { $set: { email: 'x@example.in' } }),
    ).rejects.toThrow();
    await expect(User.updateOne({}, { $set: { status: 'active' } })).rejects.toThrow(
      /Security-sensitive user state/,
    );
    await expect(User.updateOne({}, { status: 'active' })).rejects.toThrow(
      /Security-sensitive user state/,
    );
    await expect(
      User.updateMany({}, { $set: { 'authMethods.google.subject': 'attacker-subject' } }),
    ).rejects.toThrow(/Security-sensitive user state/);
    await expect(User.updateOne({}, { $set: { emailVerifiedAt: new Date() } })).rejects.toThrow(
      /Security-sensitive user state/,
    );
    await expect(User.updateOne({}, { $set: { authStateVersion: 999 } })).rejects.toThrow(
      /Security-sensitive user state/,
    );
    await expect(
      User.updateOne({}, { $set: { name: 'Injected' } }, { upsert: true }),
    ).rejects.toThrow(/upserts are prohibited/);
    await expect(User.deleteMany({})).rejects.toThrow(/deletion is prohibited/);
  });

  it('does not accept malformed strings as usable password credentials', async () => {
    const user = new User({
      name: 'Invalid Hash',
      email: 'invalid-hash@example.in',
      emailNormalized: 'invalid-hash@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      authMethods: { password: { hash: 'not-a-bcrypt-hash' } },
    });
    await expect(user.validate()).rejects.toThrow(/bcrypt hash format/);
  });
  it('rejects query mutation of challenge, session, refresh, registration and rate-limit bindings', async () => {
    const now = new Date();
    await expect(
      AuthChallenge.updateOne({}, { $set: { secretDigest: 'x'.repeat(43) } }),
    ).rejects.toThrow(/credential bindings are immutable/);
    await expect(AuthChallenge.updateOne({}, { $set: { state: 'active' } })).rejects.toThrow(
      /credential bindings are immutable/,
    );
    await expect(AuthSession.updateOne({}, { $set: { absoluteExpiresAt: now } })).rejects.toThrow(
      /absolute deadline are immutable/,
    );
    await expect(
      AuthRefreshToken.updateOne({}, { $set: { tokenDigest: 'x'.repeat(43) } }),
    ).rejects.toThrow(/digest and lifetime are immutable/);
    await expect(
      PendingRegistration.updateOne({}, { $set: { passwordHash: 'replacement' } }),
    ).rejects.toThrow(/credentials and parent expiry are immutable/);
    await expect(PendingRegistration.updateOne({}, { $set: { state: 'pending' } })).rejects.toThrow(
      /credentials and parent expiry are immutable/,
    );
    await expect(AuthRateLimit.updateOne({}, { $set: { windowEnd: now } })).rejects.toThrow(
      /identity and window are immutable/,
    );
    await expect(AuthRateLimit.updateOne({}, { $set: { attemptCount: 0 } })).rejects.toThrow(
      /identity and window are immutable/,
    );
    await expect(AuthRateLimit.updateOne({}, { $set: { unexpected: 'value' } })).rejects.toThrow(
      /identity and window are immutable/,
    );
    await expect(AuditLog.updateOne({}, { $set: { eventName: 'admin.changed' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(
      AuthChallenge.bulkWrite([
        { updateOne: { filter: {}, update: { $set: { state: 'active' } } } },
      ]),
    ).rejects.toThrow(/bulk writes are prohibited/);
    await expect(
      PendingRegistration.bulkWrite([
        { updateOne: { filter: {}, update: { $set: { state: 'pending' } } } },
      ]),
    ).rejects.toThrow(/bulk writes are prohibited/);
    await expect(AuthRefreshToken.bulkWrite([{ deleteOne: { filter: {} } }])).rejects.toThrow(
      /bulk writes are prohibited/,
    );
    await expect(
      AuthSession.bulkWrite([
        { updateOne: { filter: {}, update: { $set: { absoluteExpiresAt: new Date() } } } },
      ]),
    ).rejects.toThrow(/bulk writes are prohibited/);
    await expect(
      AuthRateLimit.bulkWrite([
        { updateOne: { filter: {}, update: { $inc: { attemptCount: 1 } } } },
      ]),
    ).rejects.toThrow(/bulk writes are prohibited/);
    await expect(
      AuditLog.bulkWrite([{ updateOne: { filter: {}, update: { $set: { result: 'failure' } } } }]),
    ).rejects.toThrow(/bulk writes are prohibited/);
  });
  it('validates usable customer methods, activation and administrator MFA states', async () => {
    const passwordHash = await bcrypt.hash('a sufficiently long synthetic password', 4);
    const base = {
      name: 'Asha Nair',
      email: 'asha@example.in',
      emailNormalized: 'asha@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
    };
    for (const authMethods of [
      { password: { hash: passwordHash } },
      { google: { subject: 'stable-google-subject' } },
      { password: { hash: passwordHash }, google: { subject: 'stable-google-subject' } },
    ]) {
      await expect(new User({ ...base, authMethods }).validate()).resolves.toBeUndefined();
    }
    await expect(new User({ ...base, authMethods: {} }).validate()).rejects.toThrow(
      /usable authentication method/,
    );
    await expect(
      new User({
        ...base,
        emailNormalized: 'other@example.in',
        authMethods: { google: { subject: 'g' } },
      }).validate(),
    ).rejects.toThrow(/Normalized email/);
    await expect(
      new User({
        ...base,
        emailVerifiedAt: null,
        authMethods: { google: { subject: 'g' } },
      }).validate(),
    ).rejects.toThrow(/verified email/);
    await expect(
      new User({
        ...base,
        role: 'admin',
        authMethods: { password: { hash: passwordHash } },
      }).validate(),
    ).resolves.toBeUndefined();
    await expect(
      new User({
        ...base,
        role: 'customer',
        status: 'pending_activation',
        authMethods: { google: { subject: 'g' } },
      }).validate(),
    ).resolves.toBeUndefined();
    expect(() => new User({ ...base, mfaEnrollmentState: 'enrolled' })).toThrow();
  });

  it('restricts audit metadata and rejects credential fields', async () => {
    const now = new Date();
    const safe = new AuditLog({
      eventName: 'auth.login.succeeded',
      targetType: 'user',
      targetId: '665000000000000000000001',
      result: 'success',
      reasonCode: 'LOGIN_OK',
      requestId: 'req_123',
      occurredAt: now,
      metadata: { context: 'customer', method: 'password' },
      purgeAt: new Date(now.getTime() + 86400000),
    });
    await expect(safe.validate()).resolves.toBeUndefined();
    const unsafe = new AuditLog({
      ...safe.toObject(),
      metadata: { password: 'never-store-this' },
    });
    await expect(unsafe.validate()).rejects.toThrow();
  });
  it('redacts explicitly populated authentication digests and registration hashes in serialization', () => {
    const pending = new PendingRegistration({
      passwordHash: 'synthetic-password-hash',
      credentialBindingDigest: 'c'.repeat(43),
      preAuthContextDigest: 'p'.repeat(43),
    });
    const challenge = new AuthChallenge({
      secretDigest: 's'.repeat(43),
      browserContextDigest: 'b'.repeat(43),
      pendingGoogleSubject: 'private-google-subject',
    });
    const refresh = new AuthRefreshToken({ tokenDigest: 'r'.repeat(43) });
    const rateLimit = new AuthRateLimit({
      counterId: 'i'.repeat(43),
      subjectDigest: 'd'.repeat(43),
    });
    expect(pending.toJSON()).not.toHaveProperty('passwordHash');
    expect(pending.toObject()).not.toHaveProperty('credentialBindingDigest');
    expect(challenge.toJSON()).not.toHaveProperty('secretDigest');
    expect(challenge.toObject()).not.toHaveProperty('pendingGoogleSubject');
    expect(refresh.toJSON()).not.toHaveProperty('tokenDigest');
    expect(rateLimit.toJSON()).not.toHaveProperty('subjectDigest');
  });
});
