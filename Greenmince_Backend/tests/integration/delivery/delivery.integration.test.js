import mongoose from 'mongoose';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import AuditLog from '../../../src/models/AuditLog.js';
import CustomerAddressBook from '../../../src/models/CustomerAddressBook.js';
import DeliveryConfiguration from '../../../src/models/DeliveryConfiguration.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import User from '../../../src/models/User.js';
import { AUTH_POLICY } from '../../../src/constants/auth/auth.constants.js';
import { createSessionCsrfToken, signAccessToken } from '../../../src/utils/auth/authTokens.js';
import { createDeliveryService } from '../../../src/modules/delivery/delivery.service.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';

assertRequiredAuthDatabase();
const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
const suite = enabled ? describe : describe.skip;
const configuration = createEnabledAuthConfiguration();
const origin = 'http://localhost:3000';
const customerAddress = {
  type: 'home',
  recipientName: 'മീര',
  recipientMobile: '9876543210',
  houseBuilding: 'വീട് 4',
  area: 'പട്ടം',
  city: 'Thiruvananthapuram',
  pinCode: '695004',
  state: 'Kerala',
  latitude: 8.5,
  longitude: 76.9,
};
const basePolicy = {
  hubName: 'Central Kitchen',
  hubAddress: {
    houseBuilding: 'Kitchen 1',
    area: 'Kowdiar',
    city: 'Thiruvananthapuram',
    pinCode: '695003',
    state: 'Kerala',
  },
  latitude: 8.5241,
  longitude: 76.9366,
  deliveryEnabled: true,
  supportedPinCodes: ['695004'],
  maximumDeliveryDistanceMeters: 10_000,
  pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 2_500 }],
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

suite('delivery configuration, policy and estimate APIs on guarded replica set', () => {
  let app;
  let admin;
  let customer;
  let distanceMeters;
  let provider;
  let lastDeliveryError;
  const buildApp = ({ auditModel = AuditLog } = {}) => {
    const rawService = createDeliveryService({
      auditModel,
      distanceProvider: provider,
    });
    const service = Object.fromEntries(
      Object.entries(rawService).map(([name, method]) => [
        name,
        (...args) =>
          Promise.resolve(method(...args)).catch((error) => {
            lastDeliveryError = error;
            throw error;
          }),
      ]),
    );
    return createApp({
      configuration,
      databaseConnected: () => true,
      startupReady: () => true,
      apiRateLimiter: (_request, _response, next) => next(),
      deliveryService: service,
    });
  };
  const identity = async (role, email) => {
    const now = new Date();
    const user = await User.create({
      name: role === 'admin' ? 'Delivery Admin' : 'Delivery Customer',
      email,
      emailNormalized: email,
      emailVerifiedAt: now,
      role,
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { google: { subject: email } },
    });
    const lifetime =
      role === 'admin'
        ? AUTH_POLICY.ADMIN_SESSION_MAX_AGE_SECONDS
        : AUTH_POLICY.CUSTOMER_SESSION_MAX_AGE_SECONDS;
    const session = await AuthSession.create({
      sessionId: randomBytes(32).toString('base64url'),
      userId: user._id,
      context: role,
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + lifetime * 1000),
      state: 'active',
      credentialVersion: 0,
      csrfVersion: 0,
      purgeAt: new Date(now.getTime() + lifetime * 1000),
    });
    const context = role === 'admin' ? 'admin' : 'customer';
    return {
      user,
      cookie: `gm_${context}_access=${signAccessToken({ user, session, configuration: configuration.auth, now })}`,
      csrf: createSessionCsrfToken(session, configuration.auth),
    };
  };
  const adminClient = () => request.agent(app).set('Cookie', admin.cookie);
  const customerClient = () => request.agent(app).set('Cookie', customer.cookie);
  const adminWrite = (client, body, etag = '"0"') =>
    client
      .put('/api/v1/admin/delivery/configuration')
      .set('Origin', origin)
      .set('X-CSRF-Token', admin.csrf)
      .set('If-Match', etag)
      .send(body);
  const createPolicy = async (body = basePolicy) => {
    const response = await adminWrite(adminClient(), body);
    expect(response.status, lastDeliveryError?.stack).toBe(201);
    return response;
  };
  const createCustomerAddress = async (body = customerAddress) => {
    const response = await customerClient()
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', '"0"')
      .send(body);
    expect(response.status).toBe(201);
    return response;
  };
  const estimate = (client, id, body = {}) =>
    client
      .post(`/api/v1/users/me/addresses/${id}/delivery-estimate`)
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send(body);

  beforeAll(async () => {
    await connectTestDatabase();
  });
  beforeEach(async () => {
    await clearTestDatabase();
    await Promise.all(
      [User, AuthSession, CustomerAddressBook, DeliveryConfiguration, AuditLog].map((model) =>
        model.init(),
      ),
    );
    distanceMeters = 3_000;
    lastDeliveryError = undefined;
    provider = {
      getRoadDistance: vi.fn(async () => ({
        status: 'ok',
        distanceMeters,
        provider: 'test.controlled',
      })),
    };
    admin = await identity('admin', 'delivery-admin@example.test');
    customer = await identity('customer', 'delivery-customer@example.test');
    app = buildApp();
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('does not create configuration on read and protects initial configuration writes', async () => {
    const anonymous = await request(app).get('/api/v1/admin/delivery/configuration');
    expect(anonymous.status).toBe(401);
    const customerContext = await request(app)
      .get('/api/v1/admin/delivery/configuration')
      .set('Cookie', customer.cookie);
    expect(customerContext.status).toBe(401);
    const initial = await adminClient().get('/api/v1/admin/delivery/configuration');
    expect(initial.status).toBe(200);
    expect(initial.body.data).toMatchObject({ configured: false, version: 0 });
    expect(initial.headers.etag).toBe('"0"');
    expect(initial.headers['cache-control']).toContain('no-store');
    expect(await DeliveryConfiguration.countDocuments()).toBe(0);
    const indexes = await DeliveryConfiguration.collection.indexes();
    expect(indexes).toContainEqual(
      expect.objectContaining({
        name: 'delivery_configuration_singleton_unique',
        unique: true,
        key: { configurationKey: 1 },
      }),
    );
    expect(indexes).toContainEqual(
      expect.objectContaining({
        name: 'delivery_configuration_hub_unique',
        unique: true,
        key: { hubId: 1 },
      }),
    );

    const missingCsrf = await adminClient()
      .put('/api/v1/admin/delivery/configuration')
      .set('Origin', origin)
      .set('If-Match', '"0"')
      .send(basePolicy);
    expect(missingCsrf.status).toBe(403);
    const invalidCsrf = await adminClient()
      .put('/api/v1/admin/delivery/configuration')
      .set('Origin', origin)
      .set('X-CSRF-Token', 'invalid')
      .set('If-Match', '"0"')
      .send(basePolicy);
    expect(invalidCsrf.status).toBe(403);
    const untrusted = await adminClient()
      .put('/api/v1/admin/delivery/configuration')
      .set('Origin', 'https://attacker.invalid')
      .set('X-CSRF-Token', admin.csrf)
      .set('If-Match', '"0"')
      .send(basePolicy);
    expect(untrusted.status).toBe(403);
    const malformed = await adminWrite(adminClient(), { ...basePolicy, provider: 'test' });
    expect(malformed.status).toBe(400);
    const incompletePricing = await adminWrite(adminClient(), {
      ...basePolicy,
      maximumDeliveryDistanceMeters: 9_999,
    });
    expect(incompletePricing.status).toBe(400);
    const created = await createPolicy();
    expect(created.headers.etag).toBe('"1"');
    expect(created.headers['cache-control']).toContain('no-store');
    expect(created.body.data).toMatchObject({
      configured: true,
      configurationValid: true,
      deliveryEnabled: true,
      hubAddress: { country: 'India' },
      supportedPinCodes: ['695004'],
      maximumDeliveryDistanceMeters: 10_000,
      version: 1,
    });
    const audit = await AuditLog.findOne({ eventName: 'admin.delivery.configuration.created' });
    expect(audit).toMatchObject({
      actorId: admin.user._id,
      targetType: 'delivery_configuration',
      targetId: created.body.data.hubId,
    });
    expect(audit.metadata.deliveryConfigurationAfter).toMatchObject({
      version: 1,
      pricingSlabs: basePolicy.pricingSlabs,
    });
  });

  it('enforces versioned policy replacement, disable/re-enable, and concurrent first/update writers', async () => {
    const absent = await adminWrite(adminClient(), basePolicy, '"1"');
    expect(absent.status).toBe(409);
    const missing = await adminClient()
      .put('/api/v1/admin/delivery/configuration')
      .set('Origin', origin)
      .set('X-CSRF-Token', admin.csrf)
      .send(basePolicy);
    expect(missing.status).toBe(428);
    const malformed = await adminWrite(adminClient(), basePolicy, 'W/"0"');
    expect(malformed.status).toBe(400);
    const creates = await Promise.all([
      adminWrite(adminClient(), basePolicy),
      adminWrite(adminClient(), { ...basePolicy, hubName: 'Race hub' }),
    ]);
    expect(creates.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await DeliveryConfiguration.countDocuments()).toBe(1);
    const current = await DeliveryConfiguration.findOne();
    const versionTag = `"${current.__v}"`;
    const updates = await Promise.all([
      adminWrite(adminClient(), { ...basePolicy, hubName: 'Policy A' }, versionTag),
      adminWrite(adminClient(), { ...basePolicy, hubName: 'Policy B' }, versionTag),
    ]);
    expect(updates.map((response) => response.status).sort()).toEqual([200, 409]);
    const latest = await DeliveryConfiguration.findOne();
    expect(latest.__v).toBe(current.__v + 1);
    const updateAudit = await AuditLog.findOne({
      eventName: 'admin.delivery.configuration.updated',
    }).sort({ occurredAt: -1 });
    expect(updateAudit.metadata.deliveryConfigurationBefore).toMatchObject({
      version: current.__v,
      hubName: current.hubName,
    });
    expect(updateAudit.metadata.deliveryConfigurationAfter).toMatchObject({
      version: latest.__v,
      hubName: latest.hubName,
    });
    const disabled = await adminWrite(
      adminClient(),
      { ...basePolicy, deliveryEnabled: false, supportedPinCodes: [] },
      `"${latest.__v}"`,
    );
    expect(disabled.status).toBe(200);
    expect(disabled.body.data.pricingSlabs).toEqual(basePolicy.pricingSlabs);
    const reenabled = await adminWrite(adminClient(), basePolicy, disabled.headers.etag);
    expect(reenabled.status).toBe(200);
    expect(reenabled.body.data.deliveryEnabled).toBe(true);
    const audits = await AuditLog.countDocuments({
      eventName: /^admin\.delivery\.configuration\./,
    });
    expect(audits).toBe(4);
  });

  it('rolls back configuration when its audit insert fails', async () => {
    const brokenAudit = {
      create: async () => {
        throw new Error('synthetic audit failure');
      },
    };
    const failedApp = buildApp({ auditModel: brokenAudit });
    const response = await request(failedApp)
      .put('/api/v1/admin/delivery/configuration')
      .set('Cookie', admin.cookie)
      .set('Origin', origin)
      .set('X-CSRF-Token', admin.csrf)
      .set('If-Match', '"0"')
      .send(basePolicy);
    expect(response.status).toBe(500);
    expect(await DeliveryConfiguration.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it('previews hypothetical boundaries without provider calls, writes, or audit records', async () => {
    const policy = {
      ...basePolicy,
      maximumDeliveryDistanceMeters: 10_000,
      pricingSlabs: [
        { upToDistanceMeters: 5_000, feePaise: 0 },
        { upToDistanceMeters: 6_000, feePaise: 1_500 },
        { upToDistanceMeters: 10_000, feePaise: 4_000 },
      ],
    };
    const beforeAudits = await AuditLog.countDocuments();
    const preview = (distance) =>
      adminClient()
        .post('/api/v1/admin/delivery/configuration/preview')
        .set('Origin', origin)
        .set('X-CSRF-Token', admin.csrf)
        .send({
          proposedConfiguration: policy,
          hypothetical: { pinCode: '695004', distanceMeters: distance },
        });
    expect((await preview(5_000)).body.data).toMatchObject({ isHypothetical: true, feePaise: 0 });
    expect((await preview(5_001)).body.data.feePaise).toBe(1_500);
    expect((await preview(6_000)).body.data.feePaise).toBe(1_500);
    expect((await preview(6_001)).body.data.feePaise).toBe(4_000);
    expect((await preview(10_000)).body.data.feePaise).toBe(4_000);
    expect((await preview(10_001)).body.data.reasonCode).toBe('DELIVERY_DISTANCE_EXCEEDED');
    const invalid = await adminClient()
      .post('/api/v1/admin/delivery/configuration/preview')
      .set('Origin', origin)
      .set('X-CSRF-Token', admin.csrf)
      .send({
        proposedConfiguration: policy,
        hypothetical: { pinCode: '695004', distanceMeters: 2.5 },
      });
    expect(invalid.status).toBe(400);
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
    expect(await DeliveryConfiguration.countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(beforeAudits);
  });

  it('requires a saved customer address and fails closed for missing, disabled, or unsupported policy', async () => {
    const saved = await createCustomerAddress();
    const id = saved.body.data.addresses[0].addressId;
    const anonymous = await request(app)
      .post(`/api/v1/users/me/addresses/${id}/delivery-estimate`)
      .send({});
    expect(anonymous.status).toBe(401);
    const missingConfiguration = await estimate(customerClient(), id);
    expect(missingConfiguration.body.data).toMatchObject({
      status: 'verification_unavailable',
      reasonCode: 'DELIVERY_NOT_CONFIGURED',
      advisory: true,
    });
    expect(missingConfiguration.body.data).not.toHaveProperty('feePaise');
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
    await createPolicy({ ...basePolicy, deliveryEnabled: false, supportedPinCodes: [] });
    const disabled = await estimate(customerClient(), id);
    expect(disabled.body.data).toMatchObject({
      status: 'not_serviceable',
      reasonCode: 'DELIVERY_DISABLED',
    });
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
    const current = await DeliveryConfiguration.findOne();
    const unsupported = await adminWrite(
      adminClient(),
      { ...basePolicy, supportedPinCodes: ['695005'] },
      `"${current.__v}"`,
    );
    expect(unsupported.status).toBe(200);
    const pinRejected = await estimate(customerClient(), id);
    expect(pinRejected.body.data).toMatchObject({
      status: 'not_serviceable',
      reasonCode: 'PIN_CODE_NOT_SUPPORTED',
    });
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
  });

  it('protects customer estimates with CSRF/origin and owner checks while public browse remains anonymous', async () => {
    const saved = await createCustomerAddress();
    const id = saved.body.data.addresses[0].addressId;
    const missingToken = await customerClient()
      .post(`/api/v1/users/me/addresses/${id}/delivery-estimate`)
      .set('Origin', origin)
      .send({});
    expect(missingToken.status).toBe(403);
    const untrusted = await customerClient()
      .post(`/api/v1/users/me/addresses/${id}/delivery-estimate`)
      .set('Origin', 'https://attacker.invalid')
      .set('X-CSRF-Token', customer.csrf)
      .send({});
    expect(untrusted.status).toBe(403);
    const administratorContext = await request(app)
      .post(`/api/v1/users/me/addresses/${id}/delivery-estimate`)
      .set('Cookie', admin.cookie)
      .set('Origin', origin)
      .set('X-CSRF-Token', admin.csrf)
      .send({});
    expect(administratorContext.status).toBe(401);
    const invalidToken = await customerClient()
      .post(`/api/v1/users/me/addresses/${id}/delivery-estimate`)
      .set('Origin', origin)
      .set('X-CSRF-Token', 'invalid')
      .send({});
    expect(invalidToken.status).toBe(403);
    const foreignCustomer = await identity('customer', 'delivery-foreign@example.test');
    const foreignClient = request.agent(app).set('Cookie', foreignCustomer.cookie);
    const [foreign, missing] = await Promise.all([
      foreignClient
        .post(`/api/v1/users/me/addresses/${id}/delivery-estimate`)
        .set('Origin', origin)
        .set('X-CSRF-Token', foreignCustomer.csrf)
        .send({}),
      foreignClient
        .post('/api/v1/users/me/addresses/00000000-0000-4000-8000-000000000000/delivery-estimate')
        .set('Origin', origin)
        .set('X-CSRF-Token', foreignCustomer.csrf)
        .send({}),
    ]);
    const omitRequestId = ({ requestId: _requestId, ...body }) => body;
    expect(foreign.status).toBe(404);
    expect(omitRequestId(foreign.body)).toEqual(omitRequestId(missing.body));
    const catalog = await request(app).get('/api/v1/catalog/categories');
    const schedule = await request(app).get('/api/v1/scheduling/status');
    expect(catalog.status).toBe(200);
    expect(schedule.status).toBe(200);
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
  });

  it('uses controlled server-injected road distance for free, fixed and slab fees at exact boundaries', async () => {
    await createCustomerAddress();
    await createPolicy({
      ...basePolicy,
      pricingSlabs: [
        { upToDistanceMeters: 5_000, feePaise: 0 },
        { upToDistanceMeters: 6_000, feePaise: 1_500 },
        { upToDistanceMeters: 10_000, feePaise: 4_000 },
      ],
    });
    const id = (await CustomerAddressBook.findOne()).addresses[0].addressId;
    const client = customerClient();
    for (const [distance, fee] of [
      [0, 0],
      [5_000, 0],
      [5_001, 1_500],
      [6_000, 1_500],
      [6_001, 4_000],
      [10_000, 4_000],
    ]) {
      distanceMeters = distance;
      const result = await estimate(client, id);
      expect(result.status).toBe(200);
      expect(result.body.data).toMatchObject({
        status: 'serviceable',
        verificationStatus: 'verified',
        distanceMeters: distance,
        feePaise: fee,
        currency: 'INR',
        feeBasis: 'per_physical_fulfillment_group',
      });
    }
    distanceMeters = 10_001;
    const beyond = await estimate(client, id);
    expect(beyond.body.data).toMatchObject({
      status: 'not_serviceable',
      reasonCode: 'DELIVERY_DISTANCE_EXCEEDED',
      distanceMeters: 10_001,
    });
    expect(beyond.body.data).not.toHaveProperty('feePaise');
    expect(provider.getRoadDistance).toHaveBeenCalledTimes(7);
  });

  it('evaluates free and fixed delivery policies using a single slab', async () => {
    await createCustomerAddress();
    const free = await createPolicy({
      ...basePolicy,
      pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 0 }],
    });
    const addressId = (await CustomerAddressBook.findOne()).addresses[0].addressId;
    const freeResult = await estimate(customerClient(), addressId);
    expect(freeResult.body.data).toMatchObject({
      status: 'serviceable',
      feePaise: 0,
      currency: 'INR',
    });
    const fixed = await adminWrite(
      adminClient(),
      { ...basePolicy, pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 3_250 }] },
      free.headers.etag,
    );
    expect(fixed.status).toBe(200);
    distanceMeters = 8_000;
    const response = await estimate(customerClient(), addressId);
    expect(response.body.data).toMatchObject({
      status: 'serviceable',
      distanceMeters: 8_000,
      feePaise: 3_250,
      currency: 'INR',
    });
  });

  it('rejects client distance/provider/fee injection and returns no fabricated amount on provider failures', async () => {
    await createCustomerAddress();
    await createPolicy();
    const addressId = (await CustomerAddressBook.findOne()).addresses[0].addressId;
    const injected = await estimate(customerClient(), addressId, {
      distanceMeters: 0,
      feePaise: 0,
      provider: 'test.controlled',
    });
    expect(injected.status).toBe(400);
    for (const result of [
      { status: 'unavailable' },
      { status: 'no_route' },
      { status: 'ok', distanceMeters: -1, provider: 'test.controlled' },
      { status: 'ok', distanceMeters: 2.5, provider: 'test.controlled' },
      { status: 'ok', distanceMeters: Number.MAX_SAFE_INTEGER + 1, provider: 'test.controlled' },
    ]) {
      provider.getRoadDistance.mockResolvedValueOnce(result);
      const response = await estimate(customerClient(), addressId);
      expect(response.body.data).not.toHaveProperty('feePaise');
      expect(response.body.data).not.toHaveProperty('provider');
    }
    provider.getRoadDistance.mockRejectedValueOnce(
      new Error('secret provider stack and coordinates'),
    );
    const rejected = await estimate(customerClient(), addressId);
    expect(rejected.body.data).toMatchObject({
      status: 'verification_unavailable',
      reasonCode: 'DISTANCE_PROVIDER_UNAVAILABLE',
    });
    expect(JSON.stringify(rejected.body)).not.toContain('secret provider');
  });

  it('returns stale advisory results for address and every delivery-authority change during provider work', async () => {
    await createCustomerAddress();
    await createPolicy();
    const addressId = (await CustomerAddressBook.findOne()).addresses[0].addressId;
    const policyChanges = [
      ['hub coordinates', { ...basePolicy, latitude: 8.6, longitude: 77.0 }],
      [
        'pricing',
        { ...basePolicy, pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 4_000 }] },
      ],
      [
        'maximum distance',
        {
          ...basePolicy,
          maximumDeliveryDistanceMeters: 9_000,
          pricingSlabs: [{ upToDistanceMeters: 9_000, feePaise: 2_500 }],
        },
      ],
      ['supported PIN codes', { ...basePolicy, supportedPinCodes: ['695005'] }],
      ['delivery enabled state', { ...basePolicy, deliveryEnabled: false, supportedPinCodes: [] }],
    ];
    const changes = [
      ...policyChanges.map(([name, policy]) => ({ name, policy })),
      { name: 'address' },
    ];
    for (const { name: change, policy } of changes) {
      const started = deferred();
      const release = deferred();
      provider = {
        getRoadDistance: async () => {
          started.resolve();
          await release.promise;
          return { status: 'ok', distanceMeters: 200, provider: 'test.controlled' };
        },
      };
      app = buildApp();
      const pending = estimate(customerClient(), addressId).then(
        (response) => ({ response }),
        (error) => ({ error }),
      );
      const reachedProvider = await Promise.race([
        started.promise.then(() => true),
        pending.then(() => false),
      ]);
      expect(reachedProvider, `provider call did not start for ${change}`).toBe(true);
      if (policy) {
        const current = await DeliveryConfiguration.findOne();
        const updated = await adminWrite(adminClient(), policy, `"${current.__v}"`);
        expect(updated.status).toBe(200);
      } else {
        const book = await CustomerAddressBook.findOne();
        const updated = await customerClient()
          .patch(`/api/v1/users/me/addresses/${addressId}`)
          .set('Origin', origin)
          .set('X-CSRF-Token', customer.csrf)
          .set('If-Match', `"${book.__v}"`)
          .send({ latitude: 8.6, longitude: 77.0 });
        expect(updated.status).toBe(200);
      }
      release.resolve();
      const pendingResult = await pending;
      if (pendingResult.error) throw pendingResult.error;
      const stale = pendingResult.response;
      expect(stale.body.data).toMatchObject({
        status: 'verification_unavailable',
        reasonCode: 'DELIVERY_EVALUATION_STALE',
      });
      expect(stale.body.data).not.toHaveProperty('feePaise');
      if (policy) {
        const current = await DeliveryConfiguration.findOne();
        expect((await adminWrite(adminClient(), basePolicy, `"${current.__v}"`)).status).toBe(200);
      }
    }
  });

  it('integrates administrator policy changes, anonymous browsing, saved addresses, and fresh advisory estimates', async () => {
    const configured = await createPolicy({
      ...basePolicy,
      pricingSlabs: [
        { upToDistanceMeters: 2_000, feePaise: 0 },
        { upToDistanceMeters: 10_000, feePaise: 1_250 },
      ],
    });
    expect(configured.status).toBe(201);
    expect((await request(app).get('/api/v1/catalog/categories')).status).toBe(200);

    const saved = await createCustomerAddress();
    const addressId = saved.body.data.addresses[0].addressId;
    let estimateResponse = await estimate(customerClient(), addressId);
    expect(estimateResponse.body.data).toMatchObject({ status: 'serviceable', feePaise: 1_250 });

    let current = await DeliveryConfiguration.findOne();
    const repriced = await adminWrite(
      adminClient(),
      {
        ...basePolicy,
        pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 3_000 }],
      },
      `"${current.__v}"`,
    );
    expect(repriced.status).toBe(200);
    estimateResponse = await estimate(customerClient(), addressId);
    expect(estimateResponse.body.data).toMatchObject({ status: 'serviceable', feePaise: 3_000 });

    current = await DeliveryConfiguration.findOne();
    const unsupported = await adminWrite(
      adminClient(),
      { ...basePolicy, supportedPinCodes: ['695005'] },
      `"${current.__v}"`,
    );
    expect(unsupported.status).toBe(200);
    estimateResponse = await estimate(customerClient(), addressId);
    expect(estimateResponse.body.data).toMatchObject({
      status: 'not_serviceable',
      reasonCode: 'PIN_CODE_NOT_SUPPORTED',
    });
    expect(provider.getRoadDistance).toHaveBeenCalledTimes(2);
    expect((await customerClient().get('/api/v1/users/me/addresses')).body.data.addressCount).toBe(
      1,
    );

    current = await DeliveryConfiguration.findOne();
    const disabled = await adminWrite(
      adminClient(),
      { ...basePolicy, deliveryEnabled: false, supportedPinCodes: [] },
      `"${current.__v}"`,
    );
    expect(disabled.status).toBe(200);
    expect((await estimate(customerClient(), addressId)).body.data).toMatchObject({
      status: 'not_serviceable',
      reasonCode: 'DELIVERY_DISABLED',
    });
    expect((await request(app).get('/api/v1/catalog/categories')).status).toBe(200);
    expect((await customerClient().get('/api/v1/users/me/addresses')).body.data.addressCount).toBe(
      1,
    );

    current = await DeliveryConfiguration.findOne();
    const restored = await adminWrite(adminClient(), basePolicy, `"${current.__v}"`);
    expect(restored.status).toBe(200);
    expect((await estimate(customerClient(), addressId)).body.data).toMatchObject({
      status: 'serviceable',
      feePaise: 2_500,
    });
    expect(await mongoose.connection.db.collection('carts').countDocuments()).toBe(0);
    expect(await mongoose.connection.db.collection('orders').countDocuments()).toBe(0);
    expect(await mongoose.connection.db.collection('payments').countDocuments()).toBe(0);
    expect(await mongoose.connection.db.collection('capacity_reservations').countDocuments()).toBe(
      0,
    );
  });

  it('returns stale advisory result if the customer deletes the address during provider work', async () => {
    const saved = await createCustomerAddress();
    await createPolicy();
    const addressId = saved.body.data.addresses[0].addressId;
    const started = deferred();
    const release = deferred();
    provider = {
      getRoadDistance: async () => {
        started.resolve();
        await release.promise;
        return { status: 'ok', distanceMeters: 200, provider: 'test.controlled' };
      },
    };
    app = buildApp();
    const pending = estimate(customerClient(), addressId).then((response) => ({ response }));
    const providerStarted = await Promise.race([
      started.promise.then(() => true),
      pending.then(() => false),
    ]);
    expect(providerStarted).toBe(true);
    const book = await CustomerAddressBook.findOne();
    const deleted = await customerClient()
      .delete(`/api/v1/users/me/addresses/${addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', `"${book.__v}"`);
    expect(deleted.status).toBe(200);
    release.resolve();
    const result = (await pending).response;
    expect(result.body.data).toMatchObject({
      status: 'verification_unavailable',
      reasonCode: 'DELIVERY_EVALUATION_STALE',
    });
    expect(result.body.data).not.toHaveProperty('feePaise');
  });

  it('keeps customer estimates read-only and private', async () => {
    const saved = await createCustomerAddress();
    await createPolicy();
    const beforeBook = await CustomerAddressBook.findOne();
    const beforeConfig = await DeliveryConfiguration.findOne();
    const auditCount = await AuditLog.countDocuments();
    const response = await estimate(customerClient(), saved.body.data.addresses[0].addressId);
    expect(response.headers['cache-control']).toContain('no-store');
    expect((await CustomerAddressBook.findOne()).__v).toBe(beforeBook.__v);
    expect((await DeliveryConfiguration.findOne()).__v).toBe(beforeConfig.__v);
    expect(await AuditLog.countDocuments()).toBe(auditCount);
    expect(await mongoose.connection.db.collection('orders').countDocuments()).toBe(0);
    expect(await mongoose.connection.db.collection('payments').countDocuments()).toBe(0);
    expect(await mongoose.connection.db.collection('carts').countDocuments()).toBe(0);
    expect(response.body.data).toHaveProperty('addressBookVersion', beforeBook.__v);
    expect(response.body.data).toHaveProperty('deliveryConfigurationVersion', beforeConfig.__v);
  });
});
