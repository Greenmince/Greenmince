import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { AUTH_POLICY } from '../../../src/constants/auth/auth.constants.js';
import { createAuthService } from '../../../src/modules/auth/auth.service.js';
import { createPreauthCsrfToken } from '../../../src/utils/auth/authTokens.js';
import User from '../../../src/models/User.js';
import AuditLog from '../../../src/models/AuditLog.js';
import AuthChallenge from '../../../src/models/auth/AuthChallenge.js';
import AuthRateLimit from '../../../src/models/auth/AuthRateLimit.js';
import AuthRefreshToken from '../../../src/models/auth/AuthRefreshToken.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import PendingRegistration from '../../../src/models/auth/PendingRegistration.js';
import { createProtectedDigest } from '../../../src/utils/auth/crypto.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;
const configuration = createEnabledAuthConfiguration();
const origin = 'http://localhost:3000';
const password = 'Fresh-Food-Delivery-2026!';

function buildTestApp(clock = () => new Date(), appConfiguration = configuration) {
  const emails = [];
  const authService = createAuthService({
    configuration: appConfiguration,
    clock,
    emailSender: async (message) => emails.push(message),
  });
  const app = createApp({
    configuration: appConfiguration,
    databaseConnected: () => true,
    startupReady: () => true,
    apiRateLimiter: (_request, _response, next) => next(),
    authService,
  });
  return { app, emails, authService };
}

function buildGoogleTestApp(googleVerifier) {
  const googleConfiguration = {
    ...configuration,
    auth: {
      ...configuration.auth,
      google: { enabled: true, clientIds: ['greenmince-test-client'], trustedWorkspaceDomains: [] },
    },
  };
  const emails = [];
  const authService = createAuthService({
    configuration: googleConfiguration,
    emailSender: async (message) => emails.push(message),
    googleVerifier,
  });
  const app = createApp({
    configuration: googleConfiguration,
    databaseConnected: () => true,
    startupReady: () => true,
    apiRateLimiter: (_request, _response, next) => next(),
    authService,
  });
  return { app, emails };
}

async function bootstrapPreauth(agent) {
  const response = await agent.get('/api/v1/auth/csrf?context=preauth').set('Origin', origin);
  expect(response.status).toBe(200);
  return {
    csrf: response.body.data.csrfToken,
    cookie: cookieValue(response.headers['set-cookie'], 'gm_customer_preauth'),
  };
}

function cookieValue(setCookie, name) {
  const line = setCookie.find((value) => value.startsWith(`${name}=`));
  return line?.slice(name.length + 1).split(';')[0];
}

suite('customer email authentication API on isolated replica set', () => {
  beforeAll(async () => {
    await connectTestDatabase();
    await Promise.all(
      [
        User,
        AuditLog,
        AuthChallenge,
        AuthRateLimit,
        AuthRefreshToken,
        AuthSession,
        PendingRegistration,
      ].map((model) => model.init()),
    );
  });
  beforeEach(async () => clearTestDatabase({ preserveIndexes: true }));
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('registers only after OTP proof, then logs in, rotates, logs out and revokes all sessions', async () => {
    const { app, emails } = buildTestApp();
    const agent = request.agent(app);
    const bootstrap = await agent.get('/api/v1/auth/csrf?context=preauth').set('Origin', origin);
    const csrf = bootstrap.body.data.csrfToken;
    const preauthCookie = cookieValue(bootstrap.headers['set-cookie'], 'gm_customer_preauth');
    expect({ csrfLength: csrf?.length, cookieLength: preauthCookie?.length }).toEqual({
      csrfLength: 43,
      cookieLength: 87,
    });
    expect(csrf).toBe(createPreauthCsrfToken(preauthCookie.split('.')[0], configuration.auth));
    const registration = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${preauthCookie}`)
      .send({ name: 'Asha Nair', email: 'Asha@Example.in', mobile: '9876543210', password });
    expect(registration.status, JSON.stringify(registration.body)).toBe(202);
    expect(registration.body.data.challengeId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(emails).toHaveLength(1);
    expect(emails[0].otp).toMatch(/^\d{6}$/);
    expect(emails[0].expiresAt.getTime() - Date.now()).toBeGreaterThan(0);
    expect(JSON.stringify(registration.body)).not.toContain(emails[0].otp);
    expect(await User.countDocuments({ emailNormalized: 'asha@example.in' })).toBe(0);
    expect(await AuthSession.countDocuments({})).toBe(0);

    const verified = await agent
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${preauthCookie}`)
      .send({ challengeId: registration.body.data.challengeId, otp: emails[0].otp });
    expect(verified.status).toBe(200);
    expect(verified.body.data.user.email).toBe('Asha@Example.in');
    expect(verified.body.data.user.role).toBe('customer');
    expect(verified.body.data).not.toHaveProperty('accessToken');
    expect(verified.headers['cache-control']).toContain('no-store');
    expect(
      verified.headers['set-cookie'].some((value) => value.startsWith('gm_customer_access=')),
    ).toBe(true);
    expect(
      verified.headers['set-cookie'].some((value) => value.startsWith('gm_customer_refresh=')),
    ).toBe(true);
    expect(
      await User.countDocuments({ emailNormalized: 'asha@example.in', status: 'active' }),
    ).toBe(1);
    expect(await AuthRefreshToken.countDocuments({ state: 'current' })).toBe(1);

    const sessionCsrf = verified.body.data.csrfToken;
    const profile = await agent.get('/api/v1/users/me');
    expect(profile.status).toBe(200);
    expect(profile.headers['cache-control']).toContain('no-store');
    expect(profile.headers.pragma).toBe('no-cache');
    expect(profile.body.data.user).not.toHaveProperty('role');
    expect(profile.body.data.user).not.toHaveProperty('authMethods');
    const profileUpdate = await agent
      .patch('/api/v1/users/me')
      .set('Origin', origin)
      .set('X-CSRF-Token', sessionCsrf)
      .send({ mobile: '9987654321' });
    expect(profileUpdate.status).toBe(200);
    expect(profileUpdate.body.data.user.mobile).toBe('+919987654321');
    const updatedUser = await User.findOne({ emailNormalized: 'asha@example.in' });
    expect(updatedUser.mobileVerifiedAt).toBeNull();
    expect(updatedUser.emailNormalized).toBe('asha@example.in');
    const profileMassAssignment = await agent
      .patch('/api/v1/users/me')
      .set('Origin', origin)
      .set('X-CSRF-Token', sessionCsrf)
      .send({ email: 'attacker@example.in' });
    expect(profileMassAssignment.status).toBe(400);

    const loggedOut = await agent
      .post('/api/v1/auth/logout')
      .set('Origin', origin)
      .set('X-CSRF-Token', sessionCsrf)
      .send({});
    expect(loggedOut.status).toBe(200);
    expect(await AuthSession.countDocuments({ state: 'revoked' })).toBe(1);

    const { csrf: preauthCsrf } = await bootstrapPreauth(agent);
    const login = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', preauthCsrf)
      .send({ email: 'ASHA@example.in', password });
    expect(login.status).toBe(200);
    expect(login.body.data.user.email).toBe('Asha@Example.in');
    const currentRefresh = cookieValue(login.headers['set-cookie'], 'gm_customer_refresh');
    expect(currentRefresh).toBeTruthy();
    const refreshed = await agent
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-CSRF-Token', login.body.data.csrfToken)
      .send({});
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data).toEqual({ refreshed: true, csrfToken: login.body.data.csrfToken });
    expect(await AuthRefreshToken.countDocuments({ state: 'current' })).toBe(1);
    expect(await AuthRefreshToken.countDocuments({ state: 'consumed' })).toBe(1);

    const logoutAll = await agent
      .post('/api/v1/auth/logout-all')
      .set('Origin', origin)
      .set('X-CSRF-Token', login.body.data.csrfToken)
      .send({});
    expect(logoutAll.status).toBe(200);
    expect(await AuthSession.countDocuments({ state: 'active' })).toBe(0);
    expect(await AuthRefreshToken.countDocuments({ state: 'current' })).toBe(0);
  });

  it('resend invalidates the old OTP, enforces cooldown and does not extend the registration deadline', async () => {
    let now = new Date();
    const { app, emails } = buildTestApp(() => now);
    const agent = request.agent(app);
    const { csrf, cookie } = await bootstrapPreauth(agent);
    const started = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ name: 'Maya Das', email: 'maya@example.in', mobile: '9876543210', password });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect(emails).toHaveLength(1);
    const oldOtp = emails[0].otp;
    const parent = await PendingRegistration.findOne({ emailNormalized: 'maya@example.in' });
    const immediate = await agent
      .post('/api/v1/auth/register/resend')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ challengeId: started.body.data.challengeId });
    expect(immediate.status).toBe(429);
    expect(Number(immediate.headers['retry-after'])).toBeGreaterThan(0);
    now = new Date(now.getTime() + 61000);
    const resent = await agent
      .post('/api/v1/auth/register/resend')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ challengeId: started.body.data.challengeId });
    expect(resent.status).toBe(202);
    expect(emails).toHaveLength(2);
    expect(resent.body.data.challengeId).not.toBe(started.body.data.challengeId);
    expect((await PendingRegistration.findById(parent._id)).expiresAt).toEqual(parent.expiresAt);
    const oldCode = await agent
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ challengeId: started.body.data.challengeId, otp: oldOtp });
    expect(oldCode.status).toBe(400);
    const accepted = await agent
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ challengeId: resent.body.data.challengeId, otp: emails[1].otp });
    expect(accepted.status).toBe(200);
  });

  it('recovers a password through the browser-bound five-minute OTP and single-use reset grant', async () => {
    const { app, emails } = buildTestApp();
    const agent = request.agent(app);
    const first = await bootstrapPreauth(agent);
    const registration = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', first.csrf)
      .send({
        name: 'Recovery Customer',
        email: 'recovery@example.in',
        mobile: '9876543210',
        password,
      });
    expect(registration.status).toBe(202);
    const registrationOtp = emails[0].otp;
    await agent
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', first.csrf)
      .send({ challengeId: registration.body.data.challengeId, otp: registrationOtp });

    const recoveryContext = await bootstrapPreauth(agent);
    const recovery = await agent
      .post('/api/v1/auth/password/forgot')
      .set('Origin', origin)
      .set('X-CSRF-Token', recoveryContext.csrf)
      .send({ email: 'RECOVERY@example.in' });
    expect(recovery.status, JSON.stringify(recovery.body)).toBe(202);
    const recoveryMessage = emails.at(-1);
    expect(recoveryMessage.kind).toBe('password_reset');
    expect(recoveryMessage.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(300_000);
    const verification = await agent
      .post('/api/v1/auth/password/reset/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', recoveryContext.csrf)
      .send({
        recoveryChallengeId: recovery.body.data.recoveryChallengeId,
        otp: recoveryMessage.otp,
      });
    expect(verification.status).toBe(200);
    expect(verification.body.data.resetAuthorized).toBe(true);
    const resetCookie = cookieValue(verification.headers['set-cookie'], 'gm_customer_reset');
    expect(resetCookie).toBeTruthy();
    expect(JSON.stringify(verification.body)).not.toContain(resetCookie);

    const reset = await agent
      .post('/api/v1/auth/password/reset')
      .set('Origin', origin)
      .set('X-CSRF-Token', recoveryContext.csrf)
      .set(
        'Cookie',
        `gm_customer_preauth=${recoveryContext.cookie}; gm_customer_reset=${resetCookie}`,
      )
      .send({ newPassword: 'Replacement password 2026 with enough length!' });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect(reset.body.data.passwordReset).toBe(true);
    expect(
      reset.headers['set-cookie'].some((cookie) => cookie.startsWith('gm_customer_preauth=;')),
    ).toBe(true);
    expect(
      reset.headers['set-cookie'].some((cookie) => cookie.startsWith('gm_customer_preauth=;')),
    ).toBe(true);
    expect(await AuthSession.countDocuments({ state: 'active' })).toBe(0);
    const updated = await User.findOne({ emailNormalized: 'recovery@example.in' }).select(
      '+authMethods.password.hash',
    );
    const firstNewPassword = 'Replacement password 2026 with enough length!';
    expect(await bcrypt.compare(firstNewPassword, updated.authMethods.password.hash)).toBe(true);
    expect(await bcrypt.compare(password, updated.authMethods.password.hash)).toBe(false);

    const replayedReset = await agent
      .post('/api/v1/auth/password/reset')
      .set('Origin', origin)
      .set('X-CSRF-Token', recoveryContext.csrf)
      .set(
        'Cookie',
        `gm_customer_preauth=${recoveryContext.cookie}; gm_customer_reset=${resetCookie}`,
      )
      .send({ newPassword: 'Replay should fail 2026!' });
    expect(replayedReset.status).toBe(401);
    const afterReset = await bootstrapPreauth(agent);
    const oldPasswordLogin = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', afterReset.csrf)
      .send({ email: 'recovery@example.in', password });
    expect(oldPasswordLogin.status).toBe(401);
    const newPasswordLogin = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', afterReset.csrf)
      .send({ email: 'recovery@example.in', password: firstNewPassword });
    expect(newPasswordLogin.status, JSON.stringify(newPasswordLogin.body)).toBe(200);

    const secondRecoveryContext = await bootstrapPreauth(agent);
    const secondRecovery = await agent
      .post('/api/v1/auth/password/forgot')
      .set('Origin', origin)
      .set('X-CSRF-Token', secondRecoveryContext.csrf)
      .send({ email: 'recovery@example.in' });
    expect(secondRecovery.status).toBe(202);
    const secondRecoveryMessage = emails.at(-1);
    expect(secondRecoveryMessage.kind).toBe('password_reset');
    const secondVerification = await agent
      .post('/api/v1/auth/password/reset/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', secondRecoveryContext.csrf)
      .send({
        recoveryChallengeId: secondRecovery.body.data.recoveryChallengeId,
        otp: secondRecoveryMessage.otp,
      });
    expect(secondVerification.status).toBe(200);
    const secondResetCookie = cookieValue(
      secondVerification.headers['set-cookie'],
      'gm_customer_reset',
    );
    const secondNewPassword = 'Another valid password 2026!';
    const secondReset = await agent
      .post('/api/v1/auth/password/reset')
      .set('Origin', origin)
      .set('X-CSRF-Token', secondRecoveryContext.csrf)
      .set(
        'Cookie',
        `gm_customer_preauth=${secondRecoveryContext.cookie}; gm_customer_reset=${secondResetCookie}`,
      )
      .send({ newPassword: secondNewPassword });
    expect(secondReset.status).toBe(200);
    const finalLoginContext = await bootstrapPreauth(agent);
    const finalLogin = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', finalLoginContext.csrf)
      .send({ email: 'recovery@example.in', password: secondNewPassword });
    expect(finalLogin.status, JSON.stringify(finalLogin.body)).toBe(200);
  });

  it('keeps known, unknown, and ineligible recovery responses neutral while issuing no usable unknown grant', async () => {
    const recoveryNow = new Date();
    const { app, emails } = buildTestApp(() => new Date(recoveryNow));
    const rateLimitIndexes = await AuthRateLimit.collection.indexes();
    expect(rateLimitIndexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'auth_rate_limit_counter_unique', unique: true }),
      ]),
    );
    await User.create({
      name: 'Eligible Customer',
      email: 'eligible@example.in',
      emailNormalized: 'eligible@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      authMethods: { password: { hash: await bcrypt.hash(password, 4) } },
    });
    await User.create({
      name: 'Suspended Customer',
      email: 'suspended@example.in',
      emailNormalized: 'suspended@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'suspended',
      authMethods: { password: { hash: await bcrypt.hash(password, 4) } },
    });
    const agent = request.agent(app);
    const { csrf, cookie } = await bootstrapPreauth(agent);
    const requestRecovery = (email) =>
      agent
        .post('/api/v1/auth/password/forgot')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('Cookie', `gm_customer_preauth=${cookie}`)
        .send({ email });
    const known = await requestRecovery('eligible@example.in');
    const unknown = await requestRecovery('Unknown@Example.in');
    const ineligible = await requestRecovery('suspended@example.in');
    expect([known.status, unknown.status, ineligible.status]).toEqual([202, 202, 202]);
    expect(known.body.message).toBe(unknown.body.message);
    expect(known.body.message).toBe(ineligible.body.message);
    expect(Object.keys(known.body.data).sort()).toEqual(Object.keys(unknown.body.data).sort());
    expect(Object.keys(known.body.data).sort()).toEqual(Object.keys(ineligible.body.data).sort());
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe('eligible@example.in');
    expect(await User.exists({ emailNormalized: 'unknown@example.in' })).toBeNull();

    const getEmailSendCounter = async (email) => {
      const subjectDigest = createProtectedDigest({
        secret: configuration.auth.rateLimitHmacKey,
        purpose: 'auth-rate-limit-subject-v1',
        fields: [email],
      });
      const filter = { scope: 'email', action: 'otp_send', subjectDigest };
      return {
        count: await AuthRateLimit.countDocuments(filter),
        counter: await AuthRateLimit.findOne(filter).select('+subjectDigest'),
      };
    };
    const initialCounters = await Promise.all([
      getEmailSendCounter('eligible@example.in'),
      getEmailSendCounter('unknown@example.in'),
      getEmailSendCounter('suspended@example.in'),
    ]);
    expect(initialCounters.map(({ count, counter }) => [count, counter?.attemptCount])).toEqual([
      [1, 1],
      [1, 1],
      [1, 1],
    ]);

    const syntheticParent = await AuthChallenge.findOne({
      challengeId: unknown.body.data.recoveryChallengeId,
      purpose: 'recovery_parent',
      context: 'customer',
    });
    expect(syntheticParent).toMatchObject({ synthetic: true });
    expect(syntheticParent.userId).toBeNull();
    const syntheticOtp = await AuthChallenge.findOne({
      parentChallengeId: syntheticParent.challengeId,
      purpose: 'password_reset_otp',
    });
    expect(syntheticOtp).toMatchObject({ synthetic: true });
    expect(syntheticOtp.userId).toBeNull();
    const ineligibleParent = await AuthChallenge.findOne({
      challengeId: ineligible.body.data.recoveryChallengeId,
      purpose: 'recovery_parent',
      context: 'customer',
    });
    expect(ineligibleParent).toMatchObject({ synthetic: true, userId: null });
    const ineligibleOtp = await AuthChallenge.findOne({
      parentChallengeId: ineligibleParent.challengeId,
      purpose: 'password_reset_otp',
    });
    expect(ineligibleOtp).toMatchObject({ synthetic: true, userId: null });
    expect(
      await AuthChallenge.countDocuments({
        purpose: 'reset_authorization',
        parentChallengeId: {
          $in: [syntheticParent.challengeId, ineligibleParent.challengeId],
        },
      }),
    ).toBe(0);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await requestRecovery('unknown@example.in');
      expect(response.status, `unknown-email recovery request ${attempt + 2} of 5`).toBe(202);
    }
    const counterAtLimit = await getEmailSendCounter('unknown@example.in');
    const overLimitResponse = await requestRecovery('unknown@example.in');
    const counterAfterLimit = await getEmailSendCounter('unknown@example.in');
    expect(
      counterAtLimit.count,
      `the first ${AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR} unknown-email attempts must share one counter; found ${counterAtLimit.count}`,
    ).toBe(1);
    expect(
      counterAtLimit.counter?.attemptCount,
      `counter must reach configured limit ${AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR}`,
    ).toBe(AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR);
    expect(
      overLimitResponse.status,
      `request ${AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR + 1} must be rate-limited; persisted count before request was ${counterAtLimit.counter?.attemptCount ?? 'missing'}`,
    ).toBe(429);
    expect(counterAfterLimit.count).toBe(1);
    expect(counterAfterLimit.counter?.attemptCount).toBe(AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR);
    expect(
      await AuthChallenge.countDocuments({
        purpose: 'recovery_parent',
        emailNormalized: 'unknown@example.in',
      }),
    ).toBe(AUTH_POLICY.OTP_EMAIL_SENDS_PER_HOUR);
    expect(emails).toHaveLength(1);
    const unauthorizedReset = await agent
      .post('/api/v1/auth/password/reset')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}; gm_customer_reset=${'x'.repeat(87)}`)
      .send({ newPassword: 'Synthetic denial 2026!' });
    expect(unauthorizedReset.status).toBe(401);
  });

  it('keeps email/password authentication usable after a verified Google account conflict', async () => {
    const googleState = { nonce: '' };
    const { app, emails } = buildGoogleTestApp(async () => ({
      subject: 'unlinked-google-subject',
      email: 'same-customer@example.in',
      emailNormalized: 'same-customer@example.in',
      name: 'Same Customer',
      nonce: googleState.nonce,
      authoritativeEmail: true,
    }));
    const agent = request.agent(app);
    const registrationContext = await bootstrapPreauth(agent);
    const registration = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', registrationContext.csrf)
      .send({
        name: 'Same Customer',
        email: 'same-customer@example.in',
        mobile: '9876543210',
        password,
      });
    expect(registration.status).toBe(202);
    expect(await User.exists({ emailNormalized: 'same-customer@example.in' })).toBeNull();
    const verified = await agent
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', registrationContext.csrf)
      .send({ challengeId: registration.body.data.challengeId, otp: emails[0].otp });
    expect(verified.status).toBe(200);
    const userId = verified.body.data.user.id;
    const logout = await agent
      .post('/api/v1/auth/logout')
      .set('Origin', origin)
      .set('X-CSRF-Token', verified.body.data.csrfToken)
      .send({});
    expect(logout.status).toBe(200);

    const googleContext = await bootstrapPreauth(agent);
    const googleChallenge = await agent
      .post('/api/v1/auth/google/challenge')
      .set('Origin', origin)
      .set('X-CSRF-Token', googleContext.csrf)
      .send({});
    expect(googleChallenge.status).toBe(200);
    googleState.nonce = googleChallenge.body.data.nonce;
    const conflict = await agent
      .post('/api/v1/auth/google')
      .set('Origin', origin)
      .set('X-CSRF-Token', googleContext.csrf)
      .send({
        challengeId: googleChallenge.body.data.challengeId,
        idToken: 'synthetic-google-id-token'.padEnd(200, 'x'),
      });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('ACCOUNT_LINK_REQUIRED');
    expect(await AuthSession.countDocuments({ userId, state: 'active' })).toBe(0);
    expect(await User.countDocuments({ emailNormalized: 'same-customer@example.in' })).toBe(1);
    const unchanged = await User.findById(userId).select(
      '+authMethods.password.hash +authMethods.google.subject',
    );
    expect(unchanged.authMethods.google?.subject).toBeUndefined();
    expect(await bcrypt.compare(password, unchanged.authMethods.password.hash)).toBe(true);

    const passwordLogin = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', googleContext.csrf)
      .send({ email: 'same-customer@example.in', password });
    expect(passwordLogin.status, JSON.stringify(passwordLogin.body)).toBe(200);
    expect(passwordLogin.body.data.user.id).toBe(userId);
    expect(await AuthSession.countDocuments({ userId, context: 'customer', state: 'active' })).toBe(
      1,
    );
  });

  it('registers and authenticates an authoritative Google identity without a password or mobile', async () => {
    const googleState = { nonce: '' };
    const { app } = buildGoogleTestApp(async () => ({
      subject: 'google-authoritative-subject',
      email: 'Google.Customer@gmail.com',
      emailNormalized: 'google.customer@gmail.com',
      name: 'Google Customer',
      nonce: googleState.nonce,
      authoritativeEmail: true,
    }));
    const agent = request.agent(app);
    const preauth = await bootstrapPreauth(agent);
    const challenge = await agent
      .post('/api/v1/auth/google/challenge')
      .set('Origin', origin)
      .set('X-CSRF-Token', preauth.csrf)
      .send({});
    expect(challenge.status).toBe(200);
    googleState.nonce = challenge.body.data.nonce;
    const authenticated = await agent
      .post('/api/v1/auth/google')
      .set('Origin', origin)
      .set('X-CSRF-Token', preauth.csrf)
      .send({ challengeId: challenge.body.data.challengeId, idToken: 'x'.repeat(200) });
    expect(authenticated.status, JSON.stringify(authenticated.body)).toBe(200);
    expect(authenticated.body.data.user.email).toBe('Google.Customer@gmail.com');
    expect(authenticated.body.data).not.toHaveProperty('accessToken');
    const user = await User.findOne({ emailNormalized: 'google.customer@gmail.com' });
    expect(user.mobile).toBeUndefined();
    expect(user.toJSON()).not.toHaveProperty('authMethods');
    expect(await AuthSession.countDocuments({ userId: user._id, state: 'active' })).toBe(1);
    const unlinkReauth = await agent
      .post('/api/v1/auth/google/reauth/challenge')
      .set('Origin', origin)
      .set('X-CSRF-Token', authenticated.body.data.csrfToken)
      .send({ operation: 'unlink_google' });
    googleState.nonce = unlinkReauth.body.data.nonce;
    const unlinkProof = await agent
      .post('/api/v1/auth/google/reauth/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', authenticated.body.data.csrfToken)
      .send({ challengeId: unlinkReauth.body.data.challengeId, idToken: 'u'.repeat(200) });
    expect(unlinkProof.status).toBe(200);
    const lastMethod = await agent
      .delete('/api/v1/auth/google/link')
      .set('Origin', origin)
      .set('X-CSRF-Token', authenticated.body.data.csrfToken)
      .send({});
    expect(lastMethod.status).toBe(409);
    expect(lastMethod.body.code).toBe('LAST_AUTH_METHOD');
    const reauth = await agent
      .post('/api/v1/auth/google/reauth/challenge')
      .set('Origin', origin)
      .set('X-CSRF-Token', authenticated.body.data.csrfToken)
      .send({ operation: 'set_password' });
    expect(reauth.status).toBe(200);
    googleState.nonce = reauth.body.data.nonce;
    const proved = await agent
      .post('/api/v1/auth/google/reauth/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', authenticated.body.data.csrfToken)
      .send({ challengeId: reauth.body.data.challengeId, idToken: 'y'.repeat(200) });
    expect(proved.status, JSON.stringify(proved.body)).toBe(200);
    const setPassword = await agent
      .put('/api/v1/auth/password/set')
      .set('Origin', origin)
      .set('X-CSRF-Token', authenticated.body.data.csrfToken)
      .send({ newPassword: 'Google-only account password 2026' });
    expect(setPassword.status, JSON.stringify(setPassword.body)).toBe(200);
    const withPassword = await User.findOne({
      emailNormalized: 'google.customer@gmail.com',
    }).select('+authMethods.password.hash');
    expect(
      await bcrypt.compare(
        'Google-only account password 2026',
        withPassword.authMethods.password.hash,
      ),
    ).toBe(true);
    const passwordLoginContext = await bootstrapPreauth(agent);
    const passwordLogin = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', passwordLoginContext.csrf)
      .send({ email: 'google.customer@gmail.com', password: 'Google-only account password 2026' });
    expect(passwordLogin.status, JSON.stringify(passwordLogin.body)).toBe(200);
  });

  it('requires Greenmince email OTP for a non-authoritative Google email before creating a user', async () => {
    const googleState = { nonce: '' };
    const { app, emails } = buildGoogleTestApp(async () => ({
      subject: 'google-third-party-subject',
      email: 'person@third-party.example',
      emailNormalized: 'person@third-party.example',
      name: 'Third Party',
      nonce: googleState.nonce,
      authoritativeEmail: false,
    }));
    const agent = request.agent(app);
    const preauth = await bootstrapPreauth(agent);
    const challenge = await agent
      .post('/api/v1/auth/google/challenge')
      .set('Origin', origin)
      .set('X-CSRF-Token', preauth.csrf)
      .send({});
    googleState.nonce = challenge.body.data.nonce;
    const pending = await agent
      .post('/api/v1/auth/google')
      .set('Origin', origin)
      .set('X-CSRF-Token', preauth.csrf)
      .send({ challengeId: challenge.body.data.challengeId, idToken: 'x'.repeat(200) });
    expect(pending.status, JSON.stringify(pending.body)).toBe(202);
    expect(pending.body.data.verificationRequired).toBe(true);
    expect(await User.countDocuments({ emailNormalized: 'person@third-party.example' })).toBe(0);
    expect(emails).toHaveLength(1);
    expect(emails[0].kind).toBe('google_email_verification');
    const verified = await agent
      .post('/api/v1/auth/google/email/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', preauth.csrf)
      .send({
        verificationChallengeId: pending.body.data.verificationChallengeId,
        otp: emails[0].otp,
      });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    expect(
      await User.countDocuments({
        emailNormalized: 'person@third-party.example',
        status: 'active',
      }),
    ).toBe(1);
  });

  it('links Google only after password reauthentication and revokes the current customer session', async () => {
    const googleState = { nonce: '' };
    const googleConfig = {
      ...configuration,
      auth: {
        ...configuration.auth,
        google: { enabled: true, clientIds: ['client'], trustedWorkspaceDomains: [] },
      },
    };
    const authService = createAuthService({
      configuration: googleConfig,
      googleVerifier: async () => ({
        subject: 'new-google-subject',
        email: 'link@example.in',
        emailNormalized: 'link@example.in',
        name: 'Link Customer',
        nonce: googleState.nonce,
        authoritativeEmail: false,
      }),
      emailSender: async () => {},
    });
    const app = createApp({
      configuration: googleConfig,
      databaseConnected: () => true,
      startupReady: () => true,
      apiRateLimiter: (_request, _response, next) => next(),
      authService,
    });
    await User.create({
      name: 'Link Customer',
      email: 'link@example.in',
      emailNormalized: 'link@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { password: { hash: await bcrypt.hash(password, 4) } },
    });
    const agent = request.agent(app);
    const preauth = await bootstrapPreauth(agent);
    const login = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', preauth.csrf)
      .send({ email: 'link@example.in', password });
    expect(login.status).toBe(200);
    const recent = await agent
      .post('/api/v1/auth/google/link/reauth/password')
      .set('Origin', origin)
      .set('X-CSRF-Token', login.body.data.csrfToken)
      .send({ password, operation: 'link_google' });
    expect(recent.status).toBe(200);
    const challenge = await agent
      .post('/api/v1/auth/google/link/challenge')
      .set('Origin', origin)
      .set('X-CSRF-Token', login.body.data.csrfToken)
      .send({});
    expect(challenge.status).toBe(200);
    googleState.nonce = challenge.body.data.nonce;
    const linked = await agent
      .post('/api/v1/auth/google/link')
      .set('Origin', origin)
      .set('X-CSRF-Token', login.body.data.csrfToken)
      .send({ challengeId: challenge.body.data.challengeId, idToken: 'z'.repeat(200) });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect(await AuthSession.countDocuments({ state: 'active' })).toBe(0);
    const user = await User.findOne({ emailNormalized: 'link@example.in' }).select(
      '+authMethods.google.subject',
    );
    expect(user.authMethods.google.subject).toBe('new-google-subject');
    const reloginContext = await bootstrapPreauth(agent);
    const relogin = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', reloginContext.csrf)
      .send({ email: 'link@example.in', password });
    expect(relogin.status).toBe(200);
    const unlinkProof = await agent
      .post('/api/v1/auth/google/link/reauth/password')
      .set('Origin', origin)
      .set('X-CSRF-Token', relogin.body.data.csrfToken)
      .send({ password, operation: 'unlink_google' });
    expect(unlinkProof.status).toBe(200);
    const unlinked = await agent
      .delete('/api/v1/auth/google/link')
      .set('Origin', origin)
      .set('X-CSRF-Token', relogin.body.data.csrfToken)
      .send({});
    expect(unlinked.status, JSON.stringify(unlinked.body)).toBe(200);
    const afterUnlink = await User.findOne({ emailNormalized: 'link@example.in' }).select(
      '+authMethods.google.subject +authMethods.password.hash',
    );
    expect(afterUnlink.authMethods.google?.subject).toBeUndefined();
    expect(afterUnlink.authMethods.password.hash).toBeTruthy();
    const changeContext = await bootstrapPreauth(agent);
    const beforeChange = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', changeContext.csrf)
      .send({ email: 'link@example.in', password });
    expect(beforeChange.status).toBe(200);
    const changeProof = await agent
      .post('/api/v1/auth/google/link/reauth/password')
      .set('Origin', origin)
      .set('X-CSRF-Token', beforeChange.body.data.csrfToken)
      .send({ password, operation: 'change_password' });
    expect(changeProof.status).toBe(200);
    const changed = await agent
      .put('/api/v1/auth/password')
      .set('Origin', origin)
      .set('X-CSRF-Token', beforeChange.body.data.csrfToken)
      .send({ newPassword: 'Changed Greenmince password 2026!' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(await AuthSession.countDocuments({ state: 'active' })).toBe(0);
    const afterChange = await bootstrapPreauth(agent);
    const oldPasswordLogin = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', afterChange.csrf)
      .send({ email: 'link@example.in', password });
    expect(oldPasswordLogin.status).toBe(401);
    const newPasswordLogin = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', afterChange.csrf)
      .send({ email: 'link@example.in', password: 'Changed Greenmince password 2026!' });
    expect(newPasswordLogin.status).toBe(200);
  });

  it('rejects missing CSRF, untrusted Origin, cross-browser verification and unexpected fields', async () => {
    const { app, emails } = buildTestApp();
    const firstBrowser = request.agent(app);
    const { csrf, cookie } = await bootstrapPreauth(firstBrowser);
    const missingCsrf = await firstBrowser
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ name: 'Cross Browser', email: 'cross@example.in', mobile: '9876543210', password });
    expect(missingCsrf.status).toBe(403);
    const badOrigin = await firstBrowser
      .post('/api/v1/auth/register')
      .set('Origin', 'https://attacker.invalid')
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ name: 'Cross Browser', email: 'cross@example.in', mobile: '9876543210', password });
    expect(badOrigin.status).toBe(403);
    const started = await firstBrowser
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({
        name: 'Cross Browser',
        email: 'cross@example.in',
        mobile: '9876543210',
        password,
        role: 'admin',
      });
    expect(started.status).toBe(400);
    const valid = await firstBrowser
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ name: 'Cross Browser', email: 'cross@example.in', mobile: '9876543210', password });
    const otherBrowser = request.agent(app);
    const { csrf: otherCsrf } = await bootstrapPreauth(otherBrowser);
    const cross = await otherBrowser
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', otherCsrf)
      .send({ challengeId: valid.body.data.challengeId, otp: emails[0].otp });
    expect(cross.status).toBe(400);
    expect(await User.countDocuments({ emailNormalized: 'cross@example.in' })).toBe(0);
  });

  it('rejects OTP at the exact expiry boundary and locks after five incorrect attempts', async () => {
    let now = new Date();
    const { app, emails } = buildTestApp(() => now);
    const agent = request.agent(app);
    const { csrf, cookie } = await bootstrapPreauth(agent);
    const expiredRegistration = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ name: 'Expired User', email: 'expired@example.in', mobile: '9876543210', password });
    expect(expiredRegistration.status).toBe(202);
    now = emails[0].expiresAt;
    const atExpiry = await agent
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ challengeId: expiredRegistration.body.data.challengeId, otp: emails[0].otp });
    expect(atExpiry.status).toBe(400);
    expect(await User.countDocuments({ emailNormalized: 'expired@example.in' })).toBe(0);

    now = new Date();
    const limitedRegistration = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${cookie}`)
      .send({ name: 'Limited User', email: 'limited@example.in', mobile: '9876543210', password });
    expect(limitedRegistration.status).toBe(202);
    const wrongOtp = emails[1].otp === '000000' ? '000001' : '000000';
    const outcomes = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await agent
        .post('/api/v1/auth/register/verify')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('Cookie', `gm_customer_preauth=${cookie}`)
        .send({ challengeId: limitedRegistration.body.data.challengeId, otp: wrongOtp });
      outcomes.push(response.status);
    }
    expect(outcomes).toEqual([400, 400, 400, 400, 429]);
  });

  it('uses the same public login failure for unknown and incorrect customer credentials', async () => {
    const { app } = buildTestApp();
    const agent = request.agent(app);
    const { csrf } = await bootstrapPreauth(agent);
    const passwordHash = await bcrypt.hash(password, 4);
    await User.create({
      name: 'Login User',
      email: 'login@example.in',
      emailNormalized: 'login@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { password: { hash: passwordHash } },
    });
    const unknown = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ email: 'unknown@example.in', password });
    const incorrect = await agent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ email: 'login@example.in', password: 'different-password-value' });
    expect(unknown.status).toBe(401);
    expect(incorrect.status).toBe(401);
    expect(unknown.body.code).toBe('AUTHENTICATION_FAILED');
    expect(incorrect.body.code).toBe(unknown.body.code);
    expect(unknown.body.message).toBe(incorrect.body.message);
    expect(JSON.stringify(unknown.body)).not.toContain('unknown@example.in');
    expect(JSON.stringify(incorrect.body)).not.toContain('different-password-value');
  });

  it('allows only one concurrent verification and rolls back duplicate-email conflicts', async () => {
    const { app, emails } = buildTestApp();
    const agent = request.agent(app);
    const bootstrap = await agent.get('/api/v1/auth/csrf?context=preauth').set('Origin', origin);
    const csrf = bootstrap.body.data.csrfToken;
    const preauthCookie = cookieValue(bootstrap.headers['set-cookie'], 'gm_customer_preauth');
    const started = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Race User', email: 'race-auth@example.in', mobile: '9876543210', password });
    const verify = () =>
      request(app)
        .post('/api/v1/auth/register/verify')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('Cookie', `gm_customer_preauth=${preauthCookie}`)
        .send({ challengeId: started.body.data.challengeId, otp: emails[0].otp });
    const outcomes = await Promise.all([verify(), verify()]);
    expect(outcomes.map((result) => result.status).sort()).toEqual([200, 400]);
    expect(await User.countDocuments({ emailNormalized: 'race-auth@example.in' })).toBe(1);
    expect(
      await AuthSession.countDocuments({
        userId: (await User.findOne({ emailNormalized: 'race-auth@example.in' }))._id,
      }),
    ).toBe(1);

    const otherAgent = request.agent(app);
    const { csrf: otherCsrf } = await bootstrapPreauth(otherAgent);
    const duplicate = await otherAgent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', otherCsrf)
      .send({ name: 'Race User', email: 'race-auth@example.in', mobile: '9876543210', password });
    expect(duplicate.status).toBe(202);
    expect(emails).toHaveLength(1);
    const wrongOtp = emails[0].otp === '000000' ? '000001' : '000000';
    const duplicateVerify = await otherAgent
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', otherCsrf)
      .send({ challengeId: duplicate.body.data.challengeId, otp: wrongOtp });
    expect([400, 429]).toContain(duplicateVerify.status);
    expect(await User.countDocuments({ emailNormalized: 'race-auth@example.in' })).toBe(1);
  });

  it('revokes the session on consumed-token reuse and does not revoke on unknown tokens', async () => {
    const { app, emails } = buildTestApp();
    const agent = request.agent(app);
    const { csrf } = await bootstrapPreauth(agent);
    const registration = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Refresh User', email: 'refresh@example.in', mobile: '9876543210', password });
    const verified = await agent
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ challengeId: registration.body.data.challengeId, otp: emails[0].otp });
    expect(verified.status).toBe(200);
    const sessionCsrf = (await agent.get('/api/v1/auth/csrf?context=session').set('Origin', origin))
      .body.data.csrfToken;
    const rawRefresh = cookieValue(verified.headers['set-cookie'], 'gm_customer_refresh');
    const access = cookieValue(verified.headers['set-cookie'], 'gm_customer_access');
    expect(rawRefresh).toBeTruthy();
    const unknown = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-CSRF-Token', sessionCsrf)
      .set('Cookie', `gm_customer_access=${access}; gm_customer_refresh=${'z'.repeat(43)}`)
      .send({});
    expect(unknown.status).toBe(401);
    expect(await AuthSession.countDocuments({ state: 'active' })).toBe(1);
    const rotated = await agent
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-CSRF-Token', sessionCsrf)
      .send({});
    expect(rotated.status).toBe(200);
    const currentAccess = cookieValue(rotated.headers['set-cookie'], 'gm_customer_access');
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-CSRF-Token', sessionCsrf)
      .set('Cookie', `gm_customer_access=${currentAccess}; gm_customer_refresh=${rawRefresh}`)
      .send({});
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('REFRESH_REUSE_DETECTED');
    expect(await AuthSession.countDocuments({ state: 'revoked' })).toBe(1);
    expect(await AuthRefreshToken.countDocuments({ state: 'current' })).toBe(0);
  });

  it('registers allowlisted administrators in an isolated context and serves safe profile APIs', async () => {
    const { app, emails } = buildTestApp();
    const adminAgent = request.agent(app);
    const bootstrap = await adminAgent
      .get('/api/v1/admin/auth/csrf?context=preauth')
      .set('Origin', origin);
    expect(bootstrap.status).toBe(200);
    const csrf = bootstrap.body.data.csrfToken;
    const denied = await adminAgent
      .post('/api/v1/admin/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Unapproved', email: 'outside@example.test', password });
    expect(denied.status, JSON.stringify(denied.body)).toBe(403);
    expect(emails).toHaveLength(0);
    expect(await PendingRegistration.countDocuments({})).toBe(0);

    const registration = await adminAgent
      .post('/api/v1/admin/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Admin User', email: 'Admin@Example.Test', password });
    expect(registration.status).toBe(202);
    expect(emails[0].kind).toBe('admin_registration');
    expect(await User.countDocuments({ emailNormalized: 'admin@example.test' })).toBe(0);
    const challenge = await AuthChallenge.findOne({
      challengeId: registration.body.data.challengeId,
    });
    expect(challenge).toMatchObject({ context: 'admin', purpose: 'admin_email_verification_otp' });

    const verified = await adminAgent
      .post('/api/v1/admin/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ challengeId: registration.body.data.challengeId, otp: emails[0].otp });
    expect(verified.status).toBe(200);
    expect(verified.headers['set-cookie'].join(';')).toContain('gm_admin_access=');
    expect(verified.headers['set-cookie'].join(';')).not.toContain('gm_customer_access=');
    const admin = await User.findOne({ emailNormalized: 'admin@example.test' });
    expect(admin).toMatchObject({ role: 'admin', status: 'active', mobile: undefined });
    const session = await AuthSession.findOne({ userId: admin._id });
    expect(session.context).toBe('admin');
    expect(session.absoluteExpiresAt.getTime() - session.createdAt.getTime()).toBe(86400000);

    const profile = await adminAgent.get('/api/v1/admin/users/me').set('Origin', origin);
    expect(profile.status).toBe(200);
    expect(profile.headers['cache-control']).toContain('no-store');
    expect(profile.headers.pragma).toBe('no-cache');
    expect(profile.body.data.user).toEqual({
      id: String(admin._id),
      name: 'Admin User',
      email: 'Admin@Example.Test',
      mobile: null,
    });
    const sessionCsrf = verified.body.data.csrfToken;
    const changed = await adminAgent
      .patch('/api/v1/admin/users/me')
      .set('Origin', origin)
      .set('X-CSRF-Token', sessionCsrf)
      .send({ name: 'Admin Name' });
    expect(changed.status).toBe(200);
    expect(changed.body.data.user.name).toBe('Admin Name');
    const forbidden = await adminAgent
      .patch('/api/v1/admin/users/me')
      .set('Origin', origin)
      .set('X-CSRF-Token', sessionCsrf)
      .send({ role: 'customer' });
    expect(forbidden.status).toBe(400);

    const customerAgent = request.agent(app);
    const customerBootstrap = await customerAgent
      .get('/api/v1/auth/csrf?context=preauth')
      .set('Origin', origin);
    const customerLogin = await customerAgent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', customerBootstrap.body.data.csrfToken)
      .send({ email: 'admin@example.test', password });
    expect(customerLogin.status).toBe(401);

    const adminCsrf = await adminAgent
      .get('/api/v1/admin/auth/csrf?context=session')
      .set('Origin', origin);
    const refreshed = await adminAgent
      .post('/api/v1/admin/auth/refresh')
      .set('Origin', origin)
      .set('X-CSRF-Token', adminCsrf.body.data.csrfToken)
      .send({});
    expect(refreshed.status).toBe(200);
    expect(await AuthSession.findById(session._id)).toMatchObject({
      context: 'admin',
      absoluteExpiresAt: session.absoluteExpiresAt,
    });

    const adminLoginAgent = request.agent(app);
    const loginCsrf = await adminLoginAgent
      .get('/api/v1/admin/auth/csrf?context=preauth')
      .set('Origin', origin);
    const login = await adminLoginAgent
      .post('/api/v1/admin/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', loginCsrf.body.data.csrfToken)
      .send({ email: 'admin@example.test', password });
    expect(login.status).toBe(200);
    expect(login.headers['set-cookie'].join(';')).toContain('gm_admin_refresh=');
    expect(login.headers['set-cookie'].join(';')).not.toContain('gm_customer_refresh=');
    const loggedInCsrf = await adminLoginAgent
      .get('/api/v1/admin/auth/csrf?context=session')
      .set('Origin', origin);
    const changedPassword = 'A different secure admin password 2026!';
    const passwordChangeResult = await adminLoginAgent
      .put('/api/v1/admin/auth/password')
      .set('Origin', origin)
      .set('X-CSRF-Token', loggedInCsrf.body.data.csrfToken)
      .send({ currentPassword: password, newPassword: changedPassword });
    expect(passwordChangeResult.status).toBe(200);
    expect(
      await AuthSession.countDocuments({ userId: admin._id, context: 'admin', state: 'active' }),
    ).toBe(0);

    const recoveryAgent = request.agent(app);
    const recoveryCsrf = await recoveryAgent
      .get('/api/v1/admin/auth/csrf?context=preauth')
      .set('Origin', origin);
    const recovery = await recoveryAgent
      .post('/api/v1/admin/auth/password/forgot')
      .set('Origin', origin)
      .set('X-CSRF-Token', recoveryCsrf.body.data.csrfToken)
      .send({ email: 'admin@example.test' });
    expect(recovery.status, JSON.stringify(recovery.body)).toBe(202);
    expect(emails.at(-1).kind).toBe('admin_password_reset');
    const recoveryVerified = await recoveryAgent
      .post('/api/v1/admin/auth/password/reset/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', recoveryCsrf.body.data.csrfToken)
      .send({
        recoveryChallengeId: recovery.body.data.recoveryChallengeId,
        otp: emails.at(-1).otp,
      });
    expect(recoveryVerified.status).toBe(200);
    expect(recoveryVerified.headers['set-cookie'].join(';')).toContain('gm_admin_reset=');
    const reset = await recoveryAgent
      .post('/api/v1/admin/auth/password/reset')
      .set('Origin', origin)
      .set('X-CSRF-Token', recoveryCsrf.body.data.csrfToken)
      .send({ newPassword: password });
    expect(reset.status).toBe(200);
    expect(reset.headers['set-cookie'].join(';')).toContain('gm_admin_reset=');
  });

  it('rechecks the admin registration allowlist at activation but does not use it to suspend active accounts', async () => {
    const adminConfiguration = {
      ...configuration,
      auth: { ...configuration.auth, adminAllowedEmails: ['admin@example.test'] },
    };
    const { app, emails } = buildTestApp(() => new Date(), adminConfiguration);
    const agent = request.agent(app);
    const bootstrap = await agent
      .get('/api/v1/admin/auth/csrf?context=preauth')
      .set('Origin', origin);
    const registration = await agent
      .post('/api/v1/admin/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', bootstrap.body.data.csrfToken)
      .send({ name: 'Allowlist User', email: 'Admin@Example.Test', password });
    expect(registration.status).toBe(202);

    adminConfiguration.auth.adminAllowedEmails = [];
    const deniedVerification = await agent
      .post('/api/v1/admin/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', bootstrap.body.data.csrfToken)
      .send({ challengeId: registration.body.data.challengeId, otp: emails[0].otp });
    expect(deniedVerification.status).toBe(403);
    expect(await User.exists({ emailNormalized: 'admin@example.test' })).toBeNull();

    adminConfiguration.auth.adminAllowedEmails = ['admin@example.test'];
    const verified = await agent
      .post('/api/v1/admin/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', bootstrap.body.data.csrfToken)
      .send({ challengeId: registration.body.data.challengeId, otp: emails[0].otp });
    expect(verified.status).toBe(200);

    adminConfiguration.auth.adminAllowedEmails = [];
    const loginAgent = request.agent(app);
    const loginBootstrap = await loginAgent
      .get('/api/v1/admin/auth/csrf?context=preauth')
      .set('Origin', origin);
    const login = await loginAgent
      .post('/api/v1/admin/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', loginBootstrap.body.data.csrfToken)
      .send({ email: 'admin@example.test', password });
    expect(login.status).toBe(200);
    expect((await User.findOne({ emailNormalized: 'admin@example.test' })).status).toBe('active');
  });

  it('invalidates an administrator OTP on resend and rejects cross-context verification', async () => {
    let now = new Date();
    const adminConfiguration = {
      ...configuration,
      auth: { ...configuration.auth, adminAllowedEmails: ['resend-admin@example.test'] },
    };
    const { app, emails } = buildTestApp(() => now, adminConfiguration);
    const adminAgent = request.agent(app);
    const bootstrap = await adminAgent
      .get('/api/v1/admin/auth/csrf?context=preauth')
      .set('Origin', origin);
    const csrf = bootstrap.body.data.csrfToken;
    const registration = await adminAgent
      .post('/api/v1/admin/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Resend Admin', email: 'resend-admin@example.test', password });
    expect(registration.status).toBe(202);
    const originalOtp = emails[0].otp;

    const customerAgent = request.agent(app);
    const customerBootstrap = await customerAgent
      .get('/api/v1/auth/csrf?context=preauth')
      .set('Origin', origin);
    const crossContext = await request(app)
      .post('/api/v1/admin/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', customerBootstrap.body.data.csrfToken)
      .set(
        'Cookie',
        `gm_customer_preauth=${cookieValue(customerBootstrap.headers['set-cookie'], 'gm_customer_preauth')}`,
      )
      .send({ challengeId: registration.body.data.challengeId, otp: originalOtp });
    expect(crossContext.status).toBe(401);

    now = new Date(now.getTime() + 61_000);
    const resent = await adminAgent
      .post('/api/v1/admin/auth/register/resend')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ challengeId: registration.body.data.challengeId });
    expect(resent.status).toBe(202);
    expect(emails).toHaveLength(2);
    expect(emails[1].otp).not.toBe(originalOtp);

    const oldOtp = await adminAgent
      .post('/api/v1/admin/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ challengeId: registration.body.data.challengeId, otp: originalOtp });
    expect(oldOtp.status).toBe(400);
    const verified = await adminAgent
      .post('/api/v1/admin/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ challengeId: resent.body.data.challengeId, otp: emails[1].otp });
    expect(verified.status).toBe(200);
    expect(await User.countDocuments({ emailNormalized: 'resend-admin@example.test' })).toBe(1);
  });

  it('leaves a challenge locked at five attempts when incorrect OTP requests race', async () => {
    const { app, emails } = buildTestApp();
    const agent = request.agent(app);
    const bootstrap = await agent.get('/api/v1/auth/csrf?context=preauth').set('Origin', origin);
    const csrf = bootstrap.body.data.csrfToken;
    const preauth = cookieValue(bootstrap.headers['set-cookie'], 'gm_customer_preauth');
    const registration = await agent
      .post('/api/v1/auth/register')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'OTP Race', email: 'otp-race@example.in', mobile: '9876543210', password });
    expect(registration.status).toBe(202);
    const wrongOtp = emails[0].otp === '000000' ? '000001' : '000000';
    const verifyWrongOtp = () =>
      request(app)
        .post('/api/v1/auth/register/verify')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('Cookie', `gm_customer_preauth=${preauth}`)
        .send({ challengeId: registration.body.data.challengeId, otp: wrongOtp });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await verifyWrongOtp()).status).toBe(400);
    }
    const competingAttempts = await Promise.all([verifyWrongOtp(), verifyWrongOtp()]);
    expect(competingAttempts.every((result) => [400, 429].includes(result.status))).toBe(true);
    await expect(
      AuthChallenge.findOne({ challengeId: registration.body.data.challengeId }),
    ).resolves.toMatchObject({ attemptCount: 5, state: 'locked' });
    const correctOtpAfterLock = await request(app)
      .post('/api/v1/auth/register/verify')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('Cookie', `gm_customer_preauth=${preauth}`)
      .send({ challengeId: registration.body.data.challengeId, otp: emails[0].otp });
    expect(correctOtpAfterLock.status).toBe(400);
    expect(await User.exists({ emailNormalized: 'otp-race@example.in' })).toBeNull();
  });

  it('isolates customer and administrator access cookies on self-profile routes', async () => {
    const { app } = buildTestApp();
    const adminPasswordHash = await bcrypt.hash(password, 4);
    const admin = await User.create({
      name: 'Context Admin',
      email: 'context-admin@example.test',
      emailNormalized: 'context-admin@example.test',
      emailVerifiedAt: new Date(),
      role: 'admin',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { password: { hash: adminPasswordHash } },
    });
    const customerPasswordHash = await bcrypt.hash(password, 4);
    await User.create({
      name: 'Context Customer',
      email: 'context-customer@example.test',
      emailNormalized: 'context-customer@example.test',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { password: { hash: customerPasswordHash } },
    });

    const adminAgent = request.agent(app);
    const adminCsrf = await adminAgent
      .get('/api/v1/admin/auth/csrf?context=preauth')
      .set('Origin', origin);
    const adminLogin = await adminAgent
      .post('/api/v1/admin/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', adminCsrf.body.data.csrfToken)
      .send({ email: admin.email, password });
    expect(adminLogin.status).toBe(200);
    expect((await adminAgent.get('/api/v1/users/me').set('Origin', origin)).status).toBe(401);

    const customerAgent = request.agent(app);
    const customerCsrf = await customerAgent
      .get('/api/v1/auth/csrf?context=preauth')
      .set('Origin', origin);
    const customerLogin = await customerAgent
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .set('X-CSRF-Token', customerCsrf.body.data.csrfToken)
      .send({ email: 'context-customer@example.test', password });
    expect(customerLogin.status).toBe(200);
    expect((await customerAgent.get('/api/v1/admin/users/me').set('Origin', origin)).status).toBe(
      401,
    );
  });

  it('revokes current and all administrator sessions immediately', async () => {
    const { app } = buildTestApp();
    const passwordHash = await bcrypt.hash(password, 4);
    const user = await User.create({
      name: 'Logout Admin',
      email: 'logout-admin@example.test',
      emailNormalized: 'logout-admin@example.test',
      emailVerifiedAt: new Date(),
      role: 'admin',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { password: { hash: passwordHash } },
    });
    const signIn = async () => {
      const agent = request.agent(app);
      const csrf = await agent.get('/api/v1/admin/auth/csrf?context=preauth').set('Origin', origin);
      const login = await agent
        .post('/api/v1/admin/auth/login')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf.body.data.csrfToken)
        .send({ email: user.email, password });
      expect(login.status).toBe(200);
      return agent;
    };
    const first = await signIn();
    const second = await signIn();
    expect(
      await AuthSession.countDocuments({ userId: user._id, context: 'admin', state: 'active' }),
    ).toBe(2);

    const secondCsrf = await second
      .get('/api/v1/admin/auth/csrf?context=session')
      .set('Origin', origin);
    const loggedOut = await second
      .post('/api/v1/admin/auth/logout')
      .set('Origin', origin)
      .set('X-CSRF-Token', secondCsrf.body.data.csrfToken)
      .send({});
    expect(loggedOut.status).toBe(200);
    expect(loggedOut.headers['set-cookie'].join(';')).toContain('gm_admin_access=');
    expect(
      await AuthSession.countDocuments({ userId: user._id, context: 'admin', state: 'active' }),
    ).toBe(1);
    expect((await second.get('/api/v1/admin/users/me').set('Origin', origin)).status).toBe(401);

    const firstCsrf = await first
      .get('/api/v1/admin/auth/csrf?context=session')
      .set('Origin', origin);
    const loggedOutEverywhere = await first
      .post('/api/v1/admin/auth/logout-all')
      .set('Origin', origin)
      .set('X-CSRF-Token', firstCsrf.body.data.csrfToken)
      .send({});
    expect(loggedOutEverywhere.status).toBe(200);
    expect(
      await AuthSession.countDocuments({ userId: user._id, context: 'admin', state: 'active' }),
    ).toBe(0);
    expect((await first.get('/api/v1/admin/users/me').set('Origin', origin)).status).toBe(401);
  });
});
