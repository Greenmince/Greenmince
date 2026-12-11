import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import User from '../../../src/models/User.js';
import PendingRegistration from '../../../src/models/auth/PendingRegistration.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import AuthRefreshToken from '../../../src/models/auth/AuthRefreshToken.js';
import AuthChallenge from '../../../src/models/auth/AuthChallenge.js';
import AuthRateLimit from '../../../src/models/auth/AuthRateLimit.js';
import AuditLog from '../../../src/models/AuditLog.js';
import {
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  assertRequiredAuthDatabase,
} from '../../fixtures/auth/testDatabase.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;

suite('isolated authentication MongoDB persistence', () => {
  let passwordHash;
  beforeAll(async () => {
    await connectTestDatabase();
    await clearTestDatabase();
    passwordHash = await bcrypt.hash('a sufficiently long synthetic password', 4);
    await Promise.all(
      [
        User,
        PendingRegistration,
        AuthSession,
        AuthRefreshToken,
        AuthChallenge,
        AuthRateLimit,
        AuditLog,
      ].map((model) => model.init()),
    );
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('enforces unique normalized email while allowing duplicate unverified mobile numbers', async () => {
    const common = {
      name: 'Asha Nair',
      email: 'asha@example.in',
      emailNormalized: 'asha@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { password: { hash: passwordHash } },
      mobile: '+919876543210',
    };
    await User.create(common);
    await expect(User.create({ ...common, email: 'ASHA@example.in' })).rejects.toMatchObject({
      code: 11000,
    });
    await User.create({
      ...common,
      email: 'other@example.in',
      emailNormalized: 'other@example.in',
    });
    const safe = await User.findOne({ emailNormalized: 'asha@example.in' });
    expect(safe.toJSON()).not.toHaveProperty('authMethods');
    expect(safe.toObject()).not.toHaveProperty('authMethods');
  });

  it('allows one winner for concurrent duplicate normalized email insertion', async () => {
    const create = (name) =>
      User.create({
        name,
        email: 'race@example.in',
        emailNormalized: 'race@example.in',
        emailVerifiedAt: new Date(),
        role: 'customer',
        status: 'active',
        credentialVersion: 0,
        authStateVersion: 0,
        authMethods: { google: { subject: `google-${name}` } },
      });
    const outcomes = await Promise.allSettled([create('Race One'), create('Race Two')]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(
      outcomes.filter((outcome) => outcome.status === 'rejected' && outcome.reason.code === 11000),
    ).toHaveLength(1);
  });

  it('runs active-account invariants for insertMany and rejects bulkWrite mutation paths', async () => {
    await expect(
      User.insertMany([
        {
          name: 'Invalid Active User',
          email: 'invalid-active@example.in',
          emailNormalized: 'invalid-active@example.in',
          emailVerifiedAt: new Date(),
          role: 'customer',
          status: 'active',
          authMethods: {},
        },
      ]),
    ).rejects.toThrow(/usable authentication method/);
    await expect(
      User.bulkWrite([
        {
          insertOne: {
            document: {
              name: 'Bulk Active User',
              email: 'bulk-active@example.in',
              emailNormalized: 'bulk-active@example.in',
              emailVerifiedAt: new Date(),
              role: 'customer',
              status: 'active',
            },
          },
        },
      ]),
    ).rejects.toThrow(/bulk writes are prohibited/);
    expect(await User.countDocuments({ emailNormalized: 'invalid-active@example.in' })).toBe(0);
    expect(await User.countDocuments({ emailNormalized: 'bulk-active@example.in' })).toBe(0);
  });

  it('enforces the partial unique Google subject index while allowing multiple password-only users', async () => {
    const identity = {
      name: 'Google User',
      email: 'google-one@example.in',
      emailNormalized: 'google-one@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { google: { subject: 'stable-google-subject' } },
    };
    await User.create(identity);
    await expect(
      User.create({
        ...identity,
        email: 'google-two@example.in',
        emailNormalized: 'google-two@example.in',
      }),
    ).rejects.toMatchObject({ code: 11000 });
    await User.create({
      name: 'Password Only',
      email: 'password-only@example.in',
      emailNormalized: 'password-only@example.in',
      role: 'customer',
      status: 'pending_activation',
      authMethods: { password: { hash: passwordHash } },
    });
  });

  it('prevents email update paths and allows separate pending attempts for the same email', async () => {
    const user = await User.findOne({ emailNormalized: 'asha@example.in' });
    await expect(
      User.updateOne({ _id: user._id }, { $set: { email: 'new@example.in' } }),
    ).rejects.toThrow();
    await expect(
      User.findOneAndUpdate({ _id: user._id }, { $set: { emailNormalized: 'new@example.in' } }),
    ).rejects.toThrow();
    await expect(
      User.updateMany({ _id: user._id }, { $set: { email: 'new@example.in' } }),
    ).rejects.toThrow();
    await expect(
      User.updateOne({ _id: user._id }, { $rename: { name: 'email' } }),
    ).rejects.toThrow();
    await expect(
      User.updateOne({ _id: user._id }, [{ $set: { email: 'new@example.in' } }], {
        updatePipeline: true,
      }),
    ).rejects.toThrow();
    await expect(User.findOneAndReplace({ _id: user._id }, user.toObject())).rejects.toThrow();
    await expect(
      User.updateOne({ _id: user._id }, { $set: { status: 'suspended' } }),
    ).rejects.toThrow(/Security-sensitive user state/);
    await expect(
      User.updateOne({ _id: user._id }, { $set: { authStateVersion: 100 } }),
    ).rejects.toThrow(/Security-sensitive user state/);
    await expect(
      User.replaceOne({ _id: user._id }, { ...user.toObject(), email: 'new@example.in' }),
    ).rejects.toThrow();
    await expect(
      User.bulkWrite([
        { updateOne: { filter: { _id: user._id }, update: { $set: { email: 'new@example.in' } } } },
      ]),
    ).rejects.toThrow();
    await expect(
      User.updateOne({ _id: user._id }, { $set: { status: 'active' } }, { upsert: true }),
    ).rejects.toThrow();
    const editableUser = await User.findById(user._id).select('+authMethods.password.hash');
    editableUser.name = 'Asha Updated';
    await editableUser.save();
    editableUser.email = 'new@example.in';
    await expect(editableUser.save()).rejects.toThrow(/immutable/);
    const date = new Date();
    const pending = (registrationId, context) => ({
      registrationId,
      emailNormalized: 'same@example.in',
      email: 'same@example.in',
      name: 'Same Person',
      mobile: '+919876543210',
      passwordHash,
      credentialBindingDigest: 'd'.repeat(43),
      preAuthContextDigest: context.repeat(43).slice(0, 43),
      currentChallengeId: 'c'.repeat(32),
      revision: 1,
      state: 'pending',
      createdAt: date,
      expiresAt: new Date(date.getTime() + 1800000),
      purgeAt: new Date(date.getTime() + 3600000),
    });
    await PendingRegistration.create([pending('r'.repeat(32), 'a'), pending('s'.repeat(32), 'b')]);
    expect(await PendingRegistration.countDocuments({ emailNormalized: 'same@example.in' })).toBe(
      2,
    );
  });

  it('enforces one current refresh token per session and retains consumed history', async () => {
    const now = new Date();
    const user = await User.findOne({ emailNormalized: 'asha@example.in' });
    const session = await AuthSession.create({
      sessionId: 's'.repeat(32),
      userId: user._id,
      context: 'customer',
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + 30 * 86400000),
      credentialVersion: 0,
      purgeAt: new Date(now.getTime() + 31 * 86400000),
    });
    await expect(
      AuthSession.updateOne(
        { sessionId: session.sessionId },
        { $set: { absoluteExpiresAt: new Date(now.getTime() + 60 * 86400000) } },
      ),
    ).rejects.toThrow(/absolute deadline are immutable/);
    const token = (id, state) => ({
      tokenId: id.repeat(32),
      sessionId: session.sessionId,
      userId: user._id,
      tokenDigest: id.repeat(43).slice(0, 43),
      issuedAt: now,
      expiresAt: session.absoluteExpiresAt,
      state,
      ...(state === 'consumed' ? { consumedAt: now } : {}),
      ...(state === 'consumed' ? { replacementTokenId: 'r'.repeat(32) } : {}),
      purgeAt: new Date(now.getTime() + 31 * 86400000),
    });
    await AuthRefreshToken.create(token('a', 'current'));
    await expect(AuthRefreshToken.create(token('b', 'current'))).rejects.toMatchObject({
      code: 11000,
    });
    await AuthRefreshToken.create(token('c', 'consumed'));
    const secondSession = await AuthSession.create({
      sessionId: 't'.repeat(32),
      userId: user._id,
      context: 'customer',
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + 30 * 86400000),
      credentialVersion: 0,
      purgeAt: new Date(now.getTime() + 31 * 86400000),
    });
    const racedCurrentToken = (tokenId) => ({
      tokenId: tokenId.repeat(32),
      sessionId: secondSession.sessionId,
      userId: user._id,
      tokenDigest: tokenId.repeat(43).slice(0, 43),
      issuedAt: now,
      expiresAt: secondSession.absoluteExpiresAt,
      state: 'current',
      purgeAt: new Date(now.getTime() + 31 * 86400000),
    });
    const race = await Promise.allSettled([
      AuthRefreshToken.create(racedCurrentToken('x')),
      AuthRefreshToken.create(racedCurrentToken('y')),
    ]);
    expect(race.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(
      race.filter((result) => result.status === 'rejected' && result.reason.code === 11000),
    ).toHaveLength(1);
    const winner = race.find((result) => result.status === 'fulfilled').value;
    await expect(
      AuthRefreshToken.create({
        ...racedCurrentToken('z'),
        state: 'consumed',
        consumedAt: now,
        replacementTokenId: 'w'.repeat(32),
        tokenDigest: winner.tokenDigest,
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('builds the critical TTL and uniqueness indexes in MongoDB', async () => {
    const refreshIndexes = await AuthRefreshToken.collection.listIndexes().toArray();
    const challengeIndexes = await AuthChallenge.collection.listIndexes().toArray();
    expect(
      refreshIndexes.some(
        (index) =>
          index.name === 'auth_refresh_one_current_per_session' &&
          index.unique === true &&
          index.partialFilterExpression?.state === 'current',
      ),
    ).toBe(true);
    expect(challengeIndexes.some((index) => index.name === 'auth_challenge_purge_ttl')).toBe(true);
  });

  it('allows separate deterministic rate-limit windows and atomically consumes one challenge', async () => {
    const now = new Date();
    await AuthRateLimit.create({
      counterId: 'a'.repeat(43),
      scope: 'email',
      action: 'otp_send',
      subjectDigest: 'b'.repeat(43),
      attemptCount: 1,
      windowStart: now,
      windowEnd: new Date(now.getTime() + 3600000),
      purgeAt: new Date(now.getTime() + 7200000),
    });
    await AuthRateLimit.create({
      counterId: 'c'.repeat(43),
      scope: 'email',
      action: 'otp_send',
      subjectDigest: 'b'.repeat(43),
      attemptCount: 1,
      windowStart: new Date(now.getTime() + 3600000),
      windowEnd: new Date(now.getTime() + 7200000),
      purgeAt: new Date(now.getTime() + 10800000),
    });
    await Promise.all(
      [1, 2].map(() =>
        AuthRateLimit.updateOne({ counterId: 'a'.repeat(43) }, { $inc: { attemptCount: 1 } }),
      ),
    );
    expect((await AuthRateLimit.findOne({ counterId: 'a'.repeat(43) })).attemptCount).toBe(3);
    const challenge = await AuthChallenge.create({
      challengeId: 'q'.repeat(32),
      purpose: 'pre_auth_context',
      context: 'customer',
      secretDigest: 'z'.repeat(43),
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 1800000),
      purgeAt: new Date(now.getTime() + 3600000),
    });
    const wrongContext = await AuthChallenge.findOneAndUpdate(
      { _id: challenge._id, state: 'active', browserContextDigest: 'wrong-context' },
      { $set: { state: 'consumed', consumedAt: new Date() } },
      { returnDocument: 'after' },
    );
    expect(wrongContext).toBeNull();
    expect((await AuthChallenge.findById(challenge._id)).state).toBe('active');
    const attempts = await Promise.all(
      [1, 2].map(() =>
        AuthChallenge.findOneAndUpdate(
          { _id: challenge._id, state: 'active', expiresAt: { $gt: new Date() } },
          { $set: { state: 'consumed', consumedAt: new Date() } },
          { returnDocument: 'after' },
        ),
      ),
    );
    expect(attempts.filter(Boolean)).toHaveLength(1);
  });

  it('rolls transaction writes back on failure on the isolated replica set', async () => {
    const marker = 'transaction-rollback@example.in';
    const session = await mongoose.startSession();
    try {
      await expect(
        session.withTransaction(async () => {
          await User.create(
            [
              {
                name: 'Rollback User',
                email: marker,
                emailNormalized: marker,
                role: 'customer',
                status: 'pending_activation',
                credentialVersion: 0,
                authStateVersion: 0,
              },
            ],
            { session },
          );
          throw new Error('synthetic rollback');
        }),
      ).rejects.toThrow('synthetic rollback');
    } finally {
      await session.endSession();
    }
    expect(await User.countDocuments({ emailNormalized: marker })).toBe(0);
  });
});
