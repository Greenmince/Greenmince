import mongoose from 'mongoose';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import User from '../../../src/models/User.js';
import AuditLog from '../../../src/models/AuditLog.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import CustomerAddressBook from '../../../src/models/CustomerAddressBook.js';
import { signAccessToken } from '../../../src/utils/auth/authTokens.js';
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
const payload = {
  type: 'home',
  recipientName: 'അനു',
  recipientMobile: '9876543210',
  houseBuilding: 'വീട് 12',
  area: 'പട്ടം',
  city: 'Thiruvananthapuram',
  pinCode: '695004',
  state: 'Kerala',
  latitude: 8.5,
  longitude: 76.9,
};

suite('customer address API on guarded replica set', () => {
  let app;
  let token;
  let csrf;
  let customer;
  beforeAll(async () => {
    await connectTestDatabase();
    await Promise.all([User, AuthSession, CustomerAddressBook].map((model) => model.init()));
    app = createApp({
      configuration,
      databaseConnected: () => true,
      startupReady: () => true,
      apiRateLimiter: (_req, _res, next) => next(),
    });
  });
  beforeEach(async () => {
    await clearTestDatabase();
    await CustomerAddressBook.init();
    const now = new Date();
    customer = await User.create({
      name: 'Customer One',
      email: 'customer@example.test',
      emailNormalized: 'customer@example.test',
      emailVerifiedAt: now,
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { google: { subject: 'customer-subject' } },
    });
    const session = await AuthSession.create({
      sessionId: randomBytes(32).toString('base64url'),
      userId: customer._id,
      context: 'customer',
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + 30 * 86400000),
      state: 'active',
      credentialVersion: 0,
      csrfVersion: 0,
      purgeAt: new Date(now.getTime() + 30 * 86400000),
    });
    token = signAccessToken({ user: customer, session, configuration: configuration.auth });
    const { createSessionCsrfToken } = await import('../../../src/utils/auth/authTokens.js');
    csrf = createSessionCsrfToken(session, configuration.auth);
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
  });
  const agent = () => request.agent(app).set('Cookie', `gm_customer_access=${token}`);
  it('returns empty without creating a book and rejects unauthenticated access', async () => {
    const anonymous = await request(app).get('/api/v1/users/me/addresses');
    expect(anonymous.status).toBe(401);
    const response = await agent().get('/api/v1/users/me/addresses');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers.etag).toBe('"0"');
    expect(await CustomerAddressBook.countDocuments()).toBe(0);
    const indexes = await CustomerAddressBook.collection.indexes();
    expect(indexes).toContainEqual(
      expect.objectContaining({
        name: 'customer_address_books_customer_unique',
        unique: true,
        key: { customerId: 1 },
      }),
    );
  });
  it('rechecks authorization before conditional address reads and returns fresh data for stale tags', async () => {
    const client = agent();
    const created = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', '"0"')
      .send(payload);
    expect(created.status).toBe(201);

    const unauthorized = await request(app)
      .get('/api/v1/users/me/addresses')
      .set('If-None-Match', created.headers.etag);
    expect(unauthorized.status).toBe(401);

    const current = await client
      .get('/api/v1/users/me/addresses')
      .set('If-None-Match', created.headers.etag);
    expect(current.status).toBe(304);
    expect(current.headers['cache-control']).toContain('no-store');

    const edited = await client
      .patch(`/api/v1/users/me/addresses/${created.body.data.addresses[0].addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', created.headers.etag)
      .send({ area: 'Updated locality' });
    expect(edited.status).toBe(200);
    const staleTag = await client
      .get('/api/v1/users/me/addresses')
      .set('If-None-Match', created.headers.etag);
    expect(staleTag.status).toBe(200);
    expect(staleTag.body.data.addresses[0].area).toBe('Updated locality');
  });
  it('rejects an untrusted origin, invalid CSRF token, and administrator session context', async () => {
    const client = agent();
    const untrusted = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', 'https://attacker.invalid')
      .set('X-CSRF-Token', csrf)
      .set('If-Match', '"0"')
      .send(payload);
    expect(untrusted.status).toBe(403);
    const invalidCsrf = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', 'invalid-token')
      .set('If-Match', '"0"')
      .send(payload);
    expect(invalidCsrf.status).toBe(403);
    const now = new Date();
    const admin = await User.create({
      name: 'Administrator',
      email: 'address-admin@example.test',
      emailNormalized: 'address-admin@example.test',
      emailVerifiedAt: now,
      role: 'admin',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { google: { subject: 'address-admin-subject' } },
    });
    const adminSession = await AuthSession.create({
      sessionId: randomBytes(32).toString('base64url'),
      userId: admin._id,
      context: 'admin',
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      state: 'active',
      credentialVersion: 0,
      csrfVersion: 0,
      purgeAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });
    const adminAccess = signAccessToken({
      user: admin,
      session: adminSession,
      configuration: configuration.auth,
      now,
    });
    const adminResponse = await request(app)
      .get('/api/v1/users/me/addresses')
      .set('Cookie', `gm_admin_access=${adminAccess}`);
    expect(adminResponse.status).toBe(401);
  });
  it('creates, edits, defaults and deletes addresses with required versions and CSRF', async () => {
    const client = agent();
    const missingCsrf = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('If-Match', '"0"')
      .send(payload);
    expect(missingCsrf.status).toBe(403);
    const first = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', '"0"')
      .send(payload);
    expect(first.status).toBe(201);
    const id = first.body.data.addresses[0].addressId;
    expect(first.body.data.defaultAddressId).toBe(id);
    expect(first.body.data.addresses[0]).not.toHaveProperty('_id');
    const second = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', first.headers.etag)
      .send({ ...payload, recipientName: 'Second' });
    expect(second.status).toBe(201);
    const edit = await client
      .patch(`/api/v1/users/me/addresses/${id}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', second.headers.etag)
      .send({ latitude: 0, longitude: 0, landmark: 'Near temple' });
    expect(edit.status).toBe(200);
    expect(edit.body.data.addresses[0].latitude).toBe(0);
    const stale = await client
      .put(`/api/v1/users/me/addresses/${id}/default`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', second.headers.etag);
    expect(stale.status).toBe(409);
    const removed = await client
      .delete(`/api/v1/users/me/addresses/${id}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', edit.headers.etag);
    expect(removed.status).toBe(200);
    expect(removed.body.data.addresses).toHaveLength(1);
    expect(removed.body.data.defaultAddressId).toBe(removed.body.data.addresses[0].addressId);
    expect(await AuditLog.countDocuments()).toBe(0);
  });
  it('allows only one winner for simultaneous first creation', async () => {
    const make = () =>
      agent()
        .post('/api/v1/users/me/addresses')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('If-Match', '"0"')
        .send(payload);
    const results = await Promise.all([make(), make()]);
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    const book = await CustomerAddressBook.findOne();
    expect(book.addresses).toHaveLength(1);
    expect(book.defaultAddressId).toBe(book.addresses[0].addressId);
  });

  it('serializes concurrent additions at the five-address limit', async () => {
    const client = agent();
    let etag = '"0"';
    for (let index = 0; index < 4; index += 1) {
      const response = await client
        .post('/api/v1/users/me/addresses')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('If-Match', etag)
        .send({ ...payload, recipientName: `Customer ${index}` });
      expect(response.status).toBe(201);
      etag = response.headers.etag;
    }
    const add = (name) =>
      client
        .post('/api/v1/users/me/addresses')
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('If-Match', etag)
        .send({ ...payload, recipientName: name });
    const results = await Promise.all([add('Fifth'), add('Sixth')]);
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    const book = await CustomerAddressBook.findOne();
    expect(book.addresses).toHaveLength(5);
    expect(book.addresses.some((address) => address.addressId === book.defaultAddressId)).toBe(
      true,
    );
  });

  it('returns equivalent not-found responses for missing and foreign address IDs', async () => {
    const owner = agent();
    const created = await owner
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', '"0"')
      .send(payload);
    const foreignUser = await User.create({
      name: 'Customer Two',
      email: 'customer2@example.test',
      emailNormalized: 'customer2@example.test',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { google: { subject: 'customer-two-subject' } },
    });
    const now = new Date();
    const session = await AuthSession.create({
      sessionId: randomBytes(32).toString('base64url'),
      userId: foreignUser._id,
      context: 'customer',
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + 30 * 86400000),
      state: 'active',
      credentialVersion: 0,
      csrfVersion: 0,
      purgeAt: new Date(now.getTime() + 30 * 86400000),
    });
    const { createSessionCsrfToken } = await import('../../../src/utils/auth/authTokens.js');
    const foreignToken = signAccessToken({
      user: foreignUser,
      session,
      configuration: configuration.auth,
    });
    const foreignAgent = request.agent(app).set('Cookie', `gm_customer_access=${foreignToken}`);
    const [foreign, missing] = await Promise.all([
      foreignAgent.get(`/api/v1/users/me/addresses/${created.body.data.addresses[0].addressId}`),
      foreignAgent.get('/api/v1/users/me/addresses/00000000-0000-4000-8000-000000000000'),
    ]);
    expect(foreign.status).toBe(404);
    const { requestId: _foreignRequestId, ...foreignError } = foreign.body;
    const { requestId: _missingRequestId, ...missingError } = missing.body;
    expect(foreignError).toEqual(missingError);
    const mutation = await foreignAgent
      .patch(`/api/v1/users/me/addresses/${created.body.data.addresses[0].addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', createSessionCsrfToken(session, configuration.auth))
      .set('If-Match', '"0"')
      .send({ recipientName: 'Attempted edit' });
    expect(mutation.status).toBe(404);
    const foreignDefault = await foreignAgent
      .put(`/api/v1/users/me/addresses/${created.body.data.addresses[0].addressId}/default`)
      .set('Origin', origin)
      .set('X-CSRF-Token', createSessionCsrfToken(session, configuration.auth))
      .set('If-Match', '"0"');
    expect(foreignDefault.status).toBe(404);
    const foreignDelete = await foreignAgent
      .delete(`/api/v1/users/me/addresses/${created.body.data.addresses[0].addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', createSessionCsrfToken(session, configuration.auth))
      .set('If-Match', '"0"');
    expect(foreignDelete.status).toBe(404);
    expect(await CustomerAddressBook.findOne({ customerId: customer._id })).toBeTruthy();
  });

  it('preserves default on nondefault removal and never revalidates a stale version after final deletion', async () => {
    const client = agent();
    let response = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', '"0"')
      .send(payload);
    const first = response.body.data.addresses[0];
    let version = response.headers.etag;
    response = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', version)
      .send({ ...payload, recipientName: 'Second recipient' });
    const second = response.body.data.addresses.find((item) => item.addressId !== first.addressId);
    version = response.headers.etag;
    const selected = await client
      .put(`/api/v1/users/me/addresses/${second.addressId}/default`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', version);
    expect(selected.body.data.defaultAddressId).toBe(second.addressId);
    const repeated = await client
      .put(`/api/v1/users/me/addresses/${second.addressId}/default`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', selected.headers.etag);
    expect(Number(repeated.headers.etag.slice(1, -1))).toBe(
      Number(selected.headers.etag.slice(1, -1)) + 1,
    );
    const nondefaultDeleted = await client
      .delete(`/api/v1/users/me/addresses/${first.addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', repeated.headers.etag);
    expect(nondefaultDeleted.body.data.defaultAddressId).toBe(second.addressId);
    const beforeEdit = await CustomerAddressBook.findOne({ customerId: customer._id });
    const originalCreatedAt = beforeEdit.addresses[0].createdAt;
    const originalId = beforeEdit.addresses[0].addressId;
    const edit = await client
      .patch(`/api/v1/users/me/addresses/${second.addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', nondefaultDeleted.headers.etag)
      .send({ latitude: 0, longitude: 0 });
    const afterEdit = await CustomerAddressBook.findOne({ customerId: customer._id });
    expect(afterEdit.addresses[0].addressId).toBe(originalId);
    expect(afterEdit.addresses[0].createdAt).toEqual(originalCreatedAt);
    expect(edit.body.data.addresses[0]).toMatchObject({ latitude: 0, longitude: 0 });
    const finalDelete = await client
      .delete(`/api/v1/users/me/addresses/${second.addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', edit.headers.etag);
    expect(finalDelete.body.data).toMatchObject({ addresses: [], defaultAddressId: null });
    const recreated = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', finalDelete.headers.etag)
      .send(payload);
    expect(recreated.status, recreated.res?.err?.stack).toBe(201);
    expect(Number(recreated.headers.etag.slice(1, -1))).toBe(
      Number(finalDelete.headers.etag.slice(1, -1)) + 1,
    );
    const stale = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', '"0"')
      .send(payload);
    expect(stale.status).toBe(409);
  });

  it('allows one concurrent same-version edit and one concurrent delete/default mutation', async () => {
    const client = agent();
    let created = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', '"0"')
      .send(payload);
    let version = created.headers.etag;
    const firstId = created.body.data.addresses[0].addressId;
    created = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', version)
      .send({ ...payload, recipientName: 'Second' });
    version = created.headers.etag;
    const secondId = created.body.data.addresses.find(
      (item) => item.addressId !== firstId,
    ).addressId;
    const edit = (recipientName) =>
      client
        .patch(`/api/v1/users/me/addresses/${firstId}`)
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('If-Match', version)
        .send({ recipientName });
    const edits = await Promise.all([edit('Edit A'), edit('Edit B')]);
    expect(edits.map((item) => item.status).sort()).toEqual([200, 409]);
    const currentVersion = edits.find((item) => item.status === 200).headers.etag;
    const deleteDefault = client
      .delete(`/api/v1/users/me/addresses/${firstId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', currentVersion);
    const selectOther = client
      .put(`/api/v1/users/me/addresses/${secondId}/default`)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', currentVersion);
    const outcomes = await Promise.all([deleteDefault, selectOther]);
    expect(outcomes.filter((item) => item.status === 200)).toHaveLength(1);
    expect(outcomes.filter((item) => item.status === 409)).toHaveLength(1);
    const persisted = await CustomerAddressBook.findOne({ customerId: customer._id });
    expect(persisted.addresses.length).toBeGreaterThanOrEqual(1);
    expect(persisted.addresses.some((item) => item.addressId === persisted.defaultAddressId)).toBe(
      true,
    );
  });

  it('allows one winner for concurrent default selection and persists that winner', async () => {
    const client = agent();
    const first = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', '"0"')
      .send(payload);
    const firstId = first.body.data.addresses[0].addressId;
    const second = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', first.headers.etag)
      .send({ ...payload, recipientName: 'Second' });
    const secondId = second.body.data.addresses.find(
      (item) => item.addressId !== firstId,
    ).addressId;
    const select = (id) =>
      client
        .put(`/api/v1/users/me/addresses/${id}/default`)
        .set('Origin', origin)
        .set('X-CSRF-Token', csrf)
        .set('If-Match', second.headers.etag);
    const results = await Promise.all([select(firstId), select(secondId)]);
    const winners = results.filter((result) => result.status === 200);
    expect(winners).toHaveLength(1);
    expect(results.filter((result) => result.status === 409)).toHaveLength(1);
    const persisted = await CustomerAddressBook.findOne({ customerId: customer._id });
    expect(persisted.defaultAddressId).toBe(winners[0].body.data.defaultAddressId);
    expect(persisted.addresses.some((item) => item.addressId === persisted.defaultAddressId)).toBe(
      true,
    );
    expect(persisted.__v).toBe(Number(winners[0].headers.etag.slice(1, -1)));
  });
});
