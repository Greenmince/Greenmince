import mongoose from 'mongoose';
import request from 'supertest';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import { createCartService } from '../../../src/modules/cart/cart.service.js';
import User from '../../../src/models/User.js';
import Cart from '../../../src/models/Cart.js';
import VariantCapacityLimit from '../../../src/models/VariantCapacityLimit.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import { signAccessToken, createSessionCsrfToken } from '../../../src/utils/auth/authTokens.js';
import { getProductCommercialSnapshots } from '../../../src/utils/catalog/commercialSnapshot.js';
import { getNextBusinessDate } from '../../../src/utils/scheduling/businessTime.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';

assertRequiredAuthDatabase();
const suite = process.env.AUTH_TEST_MONGODB_URI ? describe : describe.skip;
const configuration = createEnabledAuthConfiguration();
const origin = 'http://localhost:3000';
const productId = new mongoose.Types.ObjectId();
const variantId = '26b9a913-3d18-467f-9ddc-4b94d5a950b1';
const packageId = '89b6445f-f119-4dd2-bf4c-50b0c2ad48a6';
const comboId = '79c6445f-f119-4dd2-bf4c-50b0c2ad48a6';

suite('persisted customer cart API', () => {
  let app;
  let customer;
  let csrf;
  let accessToken;
  let commercialRevision;
  let cartClock;

  async function authenticate(role = 'customer') {
    const now = new Date();
    const email = `${role}-${randomUUID()}@example.test`;
    const user = await User.create({
      name: role === 'admin' ? 'Administrator' : 'Cart Customer',
      email,
      emailNormalized: email,
      emailVerifiedAt: now,
      role: role === 'admin' ? 'admin' : 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { google: { subject: `${role}-${randomUUID()}` } },
    });
    const session = await AuthSession.create({
      sessionId: randomBytes(32).toString('base64url'),
      userId: user._id,
      context: role === 'admin' ? 'admin' : 'customer',
      createdAt: now,
      lastAuthenticatedAt: now,
      absoluteExpiresAt: new Date(now.getTime() + (role === 'admin' ? 86400000 : 30 * 86400000)),
      state: 'active',
      credentialVersion: 0,
      csrfVersion: 0,
      purgeAt: new Date(now.getTime() + (role === 'admin' ? 86400000 : 30 * 86400000)),
    });
    return {
      user,
      token: signAccessToken({ user, session, configuration: configuration.auth }),
      csrf: createSessionCsrfToken(session, configuration.auth),
    };
  }

  const customerAgent = () => request.agent(app).set('Cookie', `gm_customer_access=${accessToken}`);
  const mutation = (agent, method, path, etag, key = randomUUID()) =>
    agent[method](path)
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .set('If-Match', etag)
      .set('Idempotency-Key', key.replaceAll('-', ''));

  beforeAll(async () => {
    await connectTestDatabase();
    await Promise.all([User, AuthSession, Cart, VariantCapacityLimit].map((model) => model.init()));
  });
  beforeEach(async () => {
    await clearTestDatabase();
    await Promise.all([User, AuthSession, Cart, VariantCapacityLimit].map((model) => model.init()));
    cartClock = new Date();
    customer = await authenticate();
    accessToken = customer.token;
    csrf = customer.csrf;
    await mongoose.connection.collection('products').insertOne({
      _id: productId,
      name: 'Cart Test Salad',
      dietaryClassification: 'vegetarian',
      allergenInformation: { status: 'declared', items: ['sesame'] },
      variants: [
        {
          id: variantId,
          name: 'Single pack',
          quantity: { amount: '1', unit: 'pack' },
          pricePaise: 12500,
          composition: [],
        },
      ],
    });
    commercialRevision = (
      await getProductCommercialSnapshots([{ productId: String(productId), variantId }])
    ).get(`${productId}:${variantId}`).revision;
    const cartService = createCartService({
      clock: () => cartClock,
      schedulingService: {
        getAvailability: async ({
          productId: id,
          variantId: selectedVariant,
          deliveryDate,
          slot,
        }) => ({
          eligible: id === String(productId) && selectedVariant === variantId,
          selectedSlotEligible: ['noon', 'evening'].includes(slot),
          commercialRevision,
          deliveryDate,
          eligibleSlots: ['noon', 'evening'],
          reasonCode: null,
          message: null,
        }),
      },
      weeklyPackagesService: {
        eligibility: async (id, { bookingSunday, selections }) => ({
          package: { id, mealPeriod: 'lunch', name: 'Five Day Lunch', version: 3 },
          bookingSunday,
          deliveryDates: selections.map((item) => item.deliveryDate),
          pricePaise: 35000,
          packageEligible: true,
          selection: {
            eligible: true,
            selections: selections.map((item) => ({ ...item, eligible: true })),
          },
          reasons: [],
          advisory: true,
          capacityReserved: false,
        }),
      },
      comboOffersService: {
        availability: async (id, { deliveryDate, slot }) => ({
          combo: { id, name: 'Salad Combo', pricePaise: 24000 },
          deliveryDate,
          requestedSlot: slot,
          eligible: true,
          reasonCodes: [],
          components: [
            {
              product: { id: String(productId) },
              variant: { id: variantId },
              quantity: 2,
            },
          ],
          advisory: true,
          capacityReserved: false,
        }),
      },
    });
    app = createApp({
      configuration,
      cartService,
      databaseConnected: () => true,
      startupReady: () => true,
      apiRateLimiter: (_req, _res, next) => next(),
    });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('returns an empty non-persistent cart and enforces customer auth, CSRF, and origin', async () => {
    expect((await request(app).get('/api/v1/users/me/cart')).status).toBe(401);
    const response = await customerAgent().get('/api/v1/users/me/cart');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers.etag).toMatch(/^"absent:\d{13}"$/u);
    expect(await Cart.countDocuments()).toBe(0);
    const noCsrf = await customerAgent()
      .post('/api/v1/users/me/cart/daily')
      .set('Origin', origin)
      .send({});
    expect(noCsrf.status).toBe(403);
    const noOrigin = await customerAgent()
      .post('/api/v1/users/me/cart/daily')
      .set('X-CSRF-Token', csrf)
      .send({});
    expect(noOrigin.status).toBe(403);
  });

  it('rejects administrator context and isolates customer ownership', async () => {
    const admin = await authenticate('admin');
    expect(
      (
        await request(app)
          .get('/api/v1/users/me/cart')
          .set('Cookie', `gm_customer_access=${admin.token}`)
      ).status,
    ).toBe(401);
    const secondCustomer = await authenticate();
    expect(
      (
        await request(app)
          .get('/api/v1/users/me/cart')
          .set('Cookie', `gm_customer_access=${secondCustomer.token}`)
      ).body.data.lines,
    ).toEqual([]);
  });

  it('persists additions, merges duplicates, enforces revisions, and makes successful retries idempotent', async () => {
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const body = {
      productId: String(productId),
      variantId,
      slot: 'noon',
      quantity: 2,
      commercialRevision,
    };
    const key = randomUUID().replaceAll('-', '');
    const added = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
      key,
    ).send(body);
    expect(added.status).toBe(201);
    expect(added.body.data.lines).toHaveLength(1);
    const retry = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
      key,
    ).send(body);
    expect(retry.status).toBe(201);
    expect(retry.body.data.lines[0].quantity).toBe(2);
    const reused = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      added.headers.etag,
      key,
    ).send({ ...body, quantity: 3 });
    expect(reused.status).toBe(409);
    const next = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      added.headers.etag,
    ).send(body);
    expect(next.status).toBe(201);
    expect(next.body.data.lines[0].quantity).toBe(4);
    expect(await Cart.countDocuments({ customerId: customer.user._id })).toBe(1);
  });

  it('does not persist a failed first mutation and rejects stale cart generations after expiry recreation', async () => {
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const invalid = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(productId),
      variantId,
      slot: 'morning',
      quantity: 1,
      commercialRevision,
    });
    expect(invalid.status).toBe(409);
    expect(await Cart.countDocuments()).toBe(0);

    const oldCart = await Cart.create({
      customerId: customer.user._id,
      expiresAt: new Date(cartClock.getTime() - 1),
      lines: [],
    });
    const expired = await customerAgent().get('/api/v1/users/me/cart');
    expect(expired.body.data.lines).toEqual([]);
    expect(expired.headers.etag).toBe(`"${oldCart.cartId}:0"`);
    const recreated = await mutation(
      customerAgent(),
      'delete',
      '/api/v1/users/me/cart',
      expired.headers.etag,
    ).send({});
    expect(recreated.status).toBe(200);
    expect(recreated.body.data.cartId).not.toBe(oldCart.cartId);
    const stale = await mutation(
      customerAgent(),
      'delete',
      '/api/v1/users/me/cart',
      expired.headers.etag,
    ).send({});
    expect(stale.status).toBe(409);
    const indexes = await Cart.collection.indexes();
    expect(indexes).toContainEqual(
      expect.objectContaining({ name: 'cart_customer_unique', unique: true }),
    );
    expect(indexes).toContainEqual(
      expect.objectContaining({ name: 'cart_inactivity_ttl', expireAfterSeconds: 0 }),
    );
  });

  it('serializes concurrent first-cart writes without losing or duplicating lines', async () => {
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const body = {
      productId: String(productId),
      variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision,
    };
    const [left, right] = await Promise.all([
      mutation(customerAgent(), 'post', '/api/v1/users/me/cart/daily', empty.headers.etag).send(
        body,
      ),
      mutation(customerAgent(), 'post', '/api/v1/users/me/cart/daily', empty.headers.etag).send(
        body,
      ),
    ]);
    expect([left.status, right.status].sort()).toEqual([201, 409]);
    const cart = await Cart.findOne({ customerId: customer.user._id });
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0].quantity).toBe(1);
    expect(await Cart.countDocuments({ customerId: customer.user._id })).toBe(1);
  });

  it('makes concurrent line edits and clear/add races version-safe', async () => {
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const added = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(productId),
      variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision,
    });
    const line = added.body.data.lines[0];
    const [left, right] = await Promise.all([
      mutation(
        customerAgent(),
        'patch',
        `/api/v1/users/me/cart/lines/${line.lineId}`,
        added.headers.etag,
      ).send({ quantity: 2 }),
      mutation(
        customerAgent(),
        'patch',
        `/api/v1/users/me/cart/lines/${line.lineId}`,
        added.headers.etag,
      ).send({ quantity: 3 }),
    ]);
    expect([left.status, right.status].sort()).toEqual([200, 409]);
    let persisted = await Cart.findOne({ customerId: customer.user._id });
    const winner = left.status === 200 ? 2 : 3;
    expect(persisted.lines[0].quantity).toBe(winner);

    const current = left.status === 200 ? left : right;
    const [cleared, newLine] = await Promise.all([
      mutation(customerAgent(), 'delete', '/api/v1/users/me/cart', current.headers.etag).send({}),
      mutation(customerAgent(), 'post', '/api/v1/users/me/cart/daily', current.headers.etag).send({
        productId: String(productId),
        variantId,
        slot: 'evening',
        quantity: 1,
        commercialRevision,
      }),
    ]);
    expect([cleared.status, newLine.status].sort()).toEqual([200, 409]);
    persisted = await Cart.findOne({ customerId: customer.user._id });
    if (cleared.status === 200) expect(persisted.lines).toHaveLength(0);
    else expect(persisted.lines.map((item) => item.slot)).toEqual(['noon']);
  });

  it('rejects an evicted stale retry instead of applying its successful mutation twice', async () => {
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const body = {
      productId: String(productId),
      variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision,
    };
    const originalKey = randomUUID().replaceAll('-', '');
    const first = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
      originalKey,
    ).send(body);
    expect(first.status).toBe(201);
    let etag = first.headers.etag;
    for (let index = 0; index < 33; index += 1) {
      const cleared = await mutation(customerAgent(), 'delete', '/api/v1/users/me/cart', etag).send(
        {},
      );
      expect(cleared.status).toBe(200);
      etag = cleared.headers.etag;
    }
    const staleRetry = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      first.headers.etag,
      originalKey,
    ).send(body);
    expect(staleRetry.status).toBe(409);
    const persisted = await Cart.findOne({ customerId: customer.user._id });
    expect(persisted.lines).toHaveLength(0);
    expect(persisted.requests).toHaveLength(32);
  });

  it('reviews and persists a complete weekly package at its independent price', async () => {
    const bookingSunday = '2026-12-20';
    const selections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: String(productId),
      variantId,
    }));
    const review = await customerAgent()
      .post('/api/v1/users/me/cart/weekly/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ packageId, bookingSunday, selections });
    expect(review.status).toBe(200);
    expect(review.body.data.reviewedSelections).toHaveLength(5);
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const added = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/weekly',
      empty.headers.etag,
    ).send({
      packageId,
      bookingSunday,
      quantity: 2,
      packageRevision: review.body.data.commercialRevision,
      selections: review.body.data.reviewedSelections,
    });
    expect(added.status).toBe(201);
    expect(added.body.data.lines[0].type).toBe('weekly');
    expect(added.body.data.lines[0].selections).toHaveLength(5);
    expect(added.body.data.lines[0].acknowledged.pricePaise).toBe(35000);
    expect(added.body.data.acknowledgedSubtotalPaise).toBe(70000);
    expect(added.body.data.weeklyPackagesRequireFullOnlinePayment).toBe(true);
    const line = added.body.data.lines[0];
    const changed = await mutation(
      customerAgent(),
      'patch',
      `/api/v1/users/me/cart/lines/${line.lineId}`,
      added.headers.etag,
    ).send({ quantity: 3 });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.data.lines[0].quantity).toBe(3);
    expect(changed.body.data.acknowledgedSubtotalPaise).toBe(105000);
  });

  it('reviews and persists combos at the configured price with expanded component demand', async () => {
    const review = await customerAgent()
      .post('/api/v1/users/me/cart/combos/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ comboId, slot: 'noon' });
    expect(review.status).toBe(200);
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const added = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/combos',
      empty.headers.etag,
    ).send({
      comboId,
      slot: 'noon',
      quantity: 3,
      commercialRevision: review.body.data.commercialRevision,
    });
    expect(added.status).toBe(201);
    expect(added.body.data.lines[0].type).toBe('combo');
    expect(added.body.data.lines[0].components[0].quantity).toBe(2);
    expect(added.body.data.lines[0].acknowledged.pricePaise).toBe(24000);
    expect(added.body.data.acknowledgedSubtotalPaise).toBe(72000);
    const line = added.body.data.lines[0];
    const changed = await mutation(
      customerAgent(),
      'patch',
      `/api/v1/users/me/cart/lines/${line.lineId}`,
      added.headers.etag,
    ).send({ quantity: 4, slot: 'evening' });
    expect(changed.status).toBe(200);
    expect(changed.body.data.lines[0]).toMatchObject({ quantity: 4, slot: 'evening' });
    expect(changed.body.data.acknowledgedSubtotalPaise).toBe(96000);
  });

  it('atomically merges a validated daily slot change into its destination line', async () => {
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const add = (slot, quantity, etag) =>
      mutation(customerAgent(), 'post', '/api/v1/users/me/cart/daily', etag).send({
        productId: String(productId),
        variantId,
        slot,
        quantity,
        commercialRevision,
      });
    const noon = await add('noon', 2, empty.headers.etag);
    expect(noon.status).toBe(201);
    const evening = await add('evening', 3, noon.headers.etag);
    expect(evening.status).toBe(201);
    const source = evening.body.data.lines.find((line) => line.slot === 'noon');
    const merged = await mutation(
      customerAgent(),
      'patch',
      `/api/v1/users/me/cart/lines/${source.lineId}`,
      evening.headers.etag,
    ).send({ slot: 'evening' });
    expect(merged.status).toBe(200);
    expect(merged.body.data.lines).toHaveLength(1);
    expect(merged.body.data.lines[0]).toMatchObject({ slot: 'evening', quantity: 5 });
    const stored = await Cart.findOne({ customerId: customer.user._id });
    expect(stored.lines).toHaveLength(1);
    expect(stored.lines[0].slot).toBe('evening');
  });

  it('rejects an identical combo merge that would introduce a shared capacity violation', async () => {
    const deliveryDate = getNextBusinessDate(cartClock);
    await VariantCapacityLimit.create({
      productId,
      variantId,
      deliveryDate,
      maxQuantity: 5,
      state: 'enabled',
      createdBy: customer.user._id,
      updatedBy: customer.user._id,
    });
    const reviewed = await customerAgent()
      .post('/api/v1/users/me/cart/combos/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', csrf)
      .send({ comboId, slot: 'noon' });
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const first = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/combos',
      empty.headers.etag,
    ).send({
      comboId,
      slot: 'noon',
      quantity: 1,
      commercialRevision: reviewed.body.data.commercialRevision,
    });
    expect(first.status).toBe(201);
    const rejected = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/combos',
      first.headers.etag,
    ).send({
      comboId,
      slot: 'noon',
      quantity: 2,
      commercialRevision: reviewed.body.data.commercialRevision,
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.code).toBe('CAPACITY_LIMIT_EXCEEDED');
    const persisted = await Cart.findOne({ customerId: customer.user._id });
    expect(persisted.lines[0].quantity).toBe(1);
    expect(await VariantCapacityLimit.countDocuments()).toBe(1);
  });

  it('extends expiry only on successful customer mutation, not passive reads', async () => {
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    const body = {
      productId: String(productId),
      variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision,
    };
    const added = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send(body);
    expect(new Date(added.body.data.expiresAt).getTime()).toBe(cartClock.getTime() + 30 * 86400000);
    const passive = await customerAgent().get('/api/v1/users/me/cart');
    expect(passive.body.data.expiresAt).toBe(added.body.data.expiresAt);
    cartClock = new Date(cartClock.getTime() + 86400000);
    const explicit = await mutation(
      customerAgent(),
      'post',
      '/api/v1/users/me/cart/activity',
      passive.headers.etag,
    ).send({});
    expect(explicit.status).toBe(200);
    expect(new Date(explicit.body.data.expiresAt).getTime()).toBe(
      cartClock.getTime() + 30 * 86400000,
    );
    expect(explicit.headers.etag).not.toBe(passive.headers.etag);
    const background = await customerAgent()
      .get('/api/v1/users/me/cart')
      .set('X-Cart-Activity', 'passive');
    expect(background.body.data.expiresAt).toBe(explicit.body.data.expiresAt);
    const changed = await mutation(
      customerAgent(),
      'delete',
      '/api/v1/users/me/cart',
      explicit.headers.etag,
    ).send({});
    expect(new Date(changed.body.data.expiresAt).getTime()).toBe(
      cartClock.getTime() + 30 * 86400000,
    );
  });

  it('rejects a stale empty-cart precondition after its short issuance window', async () => {
    const empty = await customerAgent().get('/api/v1/users/me/cart');
    cartClock = new Date(cartClock.getTime() + 5 * 60 * 1000 + 1);
    const response = await mutation(
      customerAgent(),
      'delete',
      '/api/v1/users/me/cart',
      empty.headers.etag,
    ).send({});
    expect(response.status).toBe(409);
    expect(await Cart.countDocuments()).toBe(0);
  });
});
