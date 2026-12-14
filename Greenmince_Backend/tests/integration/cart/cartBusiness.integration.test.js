import mongoose from 'mongoose';
import request from 'supertest';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import Cart, { CART_MAX_LINE_DATA_BYTES } from '../../../src/models/Cart.js';
import Category from '../../../src/models/Category.js';
import Ingredient from '../../../src/models/Ingredient.js';
import Product from '../../../src/models/Product.js';
import MenuSchedule from '../../../src/models/MenuSchedule.js';
import WeeklyMealPackage from '../../../src/models/WeeklyMealPackage.js';
import ComboOffer from '../../../src/models/ComboOffer.js';
import VariantCapacityLimit from '../../../src/models/VariantCapacityLimit.js';
import CustomerAddressBook from '../../../src/models/CustomerAddressBook.js';
import DeliveryConfiguration from '../../../src/models/DeliveryConfiguration.js';
import AuditLog from '../../../src/models/AuditLog.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import User from '../../../src/models/User.js';
import { createSchedulingAdminService } from '../../../src/modules/scheduling/schedulingAdmin.service.js';
import { createSchedulingPublicService } from '../../../src/modules/scheduling/schedulingPublic.service.js';
import { createWeeklyPackagesService } from '../../../src/modules/weeklyPackages/weeklyPackages.service.js';
import { createComboOffersService } from '../../../src/modules/combos/comboOffers.service.js';
import { createCartService } from '../../../src/modules/cart/cart.service.js';
import { createCatalogPublicService } from '../../../src/modules/catalog/catalogPublic.service.js';
import { createCustomerAddressesService } from '../../../src/modules/addresses/customerAddresses.service.js';
import { createDeliveryService } from '../../../src/modules/delivery/delivery.service.js';
import { signAccessToken, createSessionCsrfToken } from '../../../src/utils/auth/authTokens.js';
import { getProductCommercialSnapshots } from '../../../src/utils/catalog/commercialSnapshot.js';
import {
  businessDateTimeToUtc,
  getNextBusinessDate,
} from '../../../src/utils/scheduling/businessTime.js';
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
const testModels = [
  AuthSession,
  Cart,
  AuditLog,
  Category,
  ComboOffer,
  Ingredient,
  MenuSchedule,
  Product,
  User,
  VariantCapacityLimit,
  WeeklyMealPackage,
  CustomerAddressBook,
  DeliveryConfiguration,
];
const adminScheduling = createSchedulingAdminService();
const serviceRequest = (userId) => ({
  id: 'cart-real-business-integration',
  auth: { user: { _id: userId } },
});

async function makePrincipal(role) {
  const suffix = randomUUID();
  const now = new Date();
  const user = await User.create({
    name: role === 'admin' ? 'Cart integration admin' : 'Cart integration customer',
    email: `${role}-${suffix}@example.test`,
    emailNormalized: `${role}-${suffix}@example.test`,
    emailVerifiedAt: now,
    role,
    status: 'active',
    credentialVersion: 0,
    authStateVersion: 0,
    authMethods: { google: { subject: `${role}-${suffix}` } },
  });
  const session = await AuthSession.create({
    sessionId: randomBytes(32).toString('base64url'),
    userId: user._id,
    context: role,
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

async function makeMealProduct(actorId, { name, slug, pricePaise, mealPeriod = 'lunch' }) {
  const category = await Category.create({
    name: `Cart category ${name}`,
    slug: `cart-${slug}`,
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
  });
  const ingredient = await Ingredient.create({
    name: `Cart ingredient ${name}`,
    dimension: 'mass',
    baseUnit: 'mg',
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
  });
  const variantId = randomUUID();
  const product = await Product.create({
    name,
    slug,
    categoryId: category._id,
    type: 'meal',
    dietaryClassification: 'vegetarian',
    allergenInformation: { status: 'declared', items: ['sesame'] },
    orderingPolicy: mealPeriod,
    allowedDeliverySlots: [{ breakfast: 'morning', lunch: 'noon', dinner: 'evening' }[mealPeriod]],
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
    variants: [
      {
        id: variantId,
        name: 'One serving',
        quantity: { amount: '1', unit: 'serving', baseQuantity: 1, baseUnit: 'serving' },
        pricePaise,
        status: 'active',
        composition: [{ ingredientId: ingredient._id, quantityBaseUnits: 1000 }],
      },
    ],
  });
  return { product, variantId };
}

async function makeRegularProduct(actorId) {
  const suffix = randomUUID();
  const category = await Category.create({
    name: `Cart regular category ${suffix}`,
    slug: `cart-regular-${suffix}`,
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
  });
  const ingredient = await Ingredient.create({
    name: `Cart regular ingredient ${suffix}`,
    dimension: 'mass',
    baseUnit: 'mg',
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
  });
  const variantId = randomUUID();
  const product = await Product.create({
    name: `Cart regular product ${suffix}`,
    slug: `cart-regular-product-${suffix}`,
    categoryId: category._id,
    type: 'prepared_ingredient',
    dietaryClassification: 'vegan',
    orderingPolicy: 'regular',
    allowedDeliverySlots: ['morning', 'noon', 'evening'],
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
    variants: [
      {
        id: variantId,
        name: 'One serving',
        quantity: { amount: '1', unit: 'serving', baseQuantity: 1, baseUnit: 'serving' },
        pricePaise: 1800,
        status: 'active',
        composition: [{ ingredientId: ingredient._id, quantityBaseUnits: 1000 }],
      },
    ],
  });
  return { product, variantId };
}

suite('real persisted cart business integration', () => {
  let app;
  let customer;
  let admin;
  let clock;
  let products;
  let weeklyPackage;
  let breakfastPackage;
  let breakfastProduct;
  let combo;
  let revisions;
  let publicScheduling;
  let weeklyService;
  let addressesService;
  let deliveryService;
  let deliveryServiceError;
  let distanceProviderCalls;
  let distanceProviderStatus;

  const agent = () => request.agent(app).set('Cookie', `gm_customer_access=${customer.token}`);
  const adminCall = (method, path, version) => {
    let call = request(app)[method](path);
    call = call
      .set('Origin', origin)
      .set('Cookie', `gm_admin_access=${admin.token}`)
      .set('X-CSRF-Token', admin.csrf);
    if (version !== undefined) call = call.set('If-Match', `"${version}"`);
    return call;
  };
  const unsafe = (client, method, path, etag, key = randomUUID()) =>
    client[method](path)
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', etag)
      .set('Idempotency-Key', key.replaceAll('-', ''));

  beforeAll(async () => {
    await connectTestDatabase();
    await Promise.all(testModels.map((model) => model.init()));
  });

  beforeEach(async () => {
    await clearTestDatabase();
    await Promise.all(testModels.map((model) => model.init()));
    clock = new Date('2026-12-20T09:30:00.000Z'); // Sunday 15:00 Asia/Kolkata.
    distanceProviderCalls = 0;
    distanceProviderStatus = 'ok';
    deliveryServiceError = null;
    admin = await makePrincipal('admin');
    customer = await makePrincipal('customer');
    const initialDeliveryPolicy = await DeliveryConfiguration.create({
      configurationKey: 'primary',
      hubId: randomUUID(),
      hubName: 'Test delivery hub',
      hubAddress: {
        houseBuilding: 'Hub 1',
        area: 'Central',
        city: 'Thiruvananthapuram',
        pinCode: '695003',
        state: 'Kerala',
      },
      latitude: 8.5241,
      longitude: 76.9366,
      deliveryEnabled: true,
      supportedPinCodes: ['695004'],
      maximumDeliveryDistanceMeters: 10000,
      pricingSlabs: [{ upToDistanceMeters: 10000, feePaise: 2500 }],
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    await DeliveryConfiguration.collection.updateOne(
      { _id: initialDeliveryPolicy._id },
      { $set: { __v: 1 } },
    );
    addressesService = createCustomerAddressesService();
    const rawDeliveryService = createDeliveryService({
      clock: () => clock,
      distanceProvider: {
        async getRoadDistance() {
          distanceProviderCalls += 1;
          return distanceProviderStatus === 'ok'
            ? { status: 'ok', distanceMeters: 1000, provider: 'controlled-test-provider' }
            : { status: 'unavailable' };
        },
      },
    });
    deliveryService = {
      ...rawDeliveryService,
      async replaceConfiguration(...args) {
        try {
          return await rawDeliveryService.replaceConfiguration(...args);
        } catch (error) {
          deliveryServiceError = error;
          throw error;
        }
      },
    };
    products = await Promise.all([
      makeMealProduct(admin.user._id, {
        name: 'Real-service lentil bowl',
        slug: `real-lentil-${randomUUID()}`,
        pricePaise: 2500,
      }),
      makeMealProduct(admin.user._id, {
        name: 'Real-service chickpea bowl',
        slug: `real-chickpea-${randomUUID()}`,
        pricePaise: 5000,
      }),
    ]);
    for (const weekday of [1, 2, 3, 4, 5]) {
      const draft = await adminScheduling.createMenuDraft({
        input: {
          kind: 'recurring',
          weekday,
          mealPeriod: 'lunch',
          offerings: products.map(({ product, variantId }, displayOrder) => ({
            productId: String(product._id),
            variantId,
            displayOrder,
          })),
        },
        request: serviceRequest(admin.user._id),
      });
      await adminScheduling.publishMenu({
        id: draft.id,
        expectedVersion: draft.version,
        request: serviceRequest(admin.user._id),
      });
    }
    const catalog = createCatalogPublicService({ schedulingService: adminScheduling });
    publicScheduling = createSchedulingPublicService({
      schedulingService: adminScheduling,
      catalogService: catalog,
      clock: () => clock,
    });
    weeklyService = createWeeklyPackagesService({
      schedulingService: adminScheduling,
      catalogService: catalog,
      clock: () => clock,
    });
    const comboService = createComboOffersService({
      schedulingService: adminScheduling,
      catalogService: catalog,
      clock: () => clock,
    });
    const cartService = createCartService({
      schedulingService: publicScheduling,
      weeklyPackagesService: weeklyService,
      comboOffersService: comboService,
      addressesService,
      deliveryService,
      clock: () => clock,
    });
    weeklyPackage = await weeklyService.create(
      { mealPeriod: 'lunch', name: 'Five real-service lunches', pricePaise: 40000 },
      serviceRequest(admin.user._id),
    );
    weeklyPackage = await weeklyService.update(
      weeklyPackage.id,
      weeklyPackage.version,
      { status: 'active' },
      serviceRequest(admin.user._id),
    );
    breakfastProduct = await makeMealProduct(admin.user._id, {
      name: 'Real-service breakfast bowl',
      slug: `real-breakfast-${randomUUID()}`,
      pricePaise: 3000,
      mealPeriod: 'breakfast',
    });
    for (const weekday of [1, 2, 3, 4, 5]) {
      const draft = await adminScheduling.createMenuDraft({
        input: {
          kind: 'recurring',
          weekday,
          mealPeriod: 'breakfast',
          offerings: [
            {
              productId: String(breakfastProduct.product._id),
              variantId: breakfastProduct.variantId,
              displayOrder: 0,
            },
          ],
        },
        request: serviceRequest(admin.user._id),
      });
      await adminScheduling.publishMenu({
        id: draft.id,
        expectedVersion: draft.version,
        request: serviceRequest(admin.user._id),
      });
    }
    breakfastPackage = await weeklyService.create(
      { mealPeriod: 'breakfast', name: 'Five real-service breakfasts', pricePaise: 30000 },
      serviceRequest(admin.user._id),
    );
    breakfastPackage = await weeklyService.update(
      breakfastPackage.id,
      breakfastPackage.version,
      { status: 'active' },
      serviceRequest(admin.user._id),
    );
    combo = await comboService.create(
      {
        slug: `real-cart-combo-${randomUUID()}`,
        name: 'Two lentil bowls and chickpea bowl',
        pricePaise: 11000,
        components: [
          {
            productId: String(products[0].product._id),
            variantId: products[0].variantId,
            quantity: 2,
          },
          {
            productId: String(products[1].product._id),
            variantId: products[1].variantId,
            quantity: 1,
          },
        ],
      },
      serviceRequest(admin.user._id),
    );
    combo = await comboService.update(
      combo.id,
      combo.version,
      { status: 'active' },
      serviceRequest(admin.user._id),
    );
    await VariantCapacityLimit.create({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
      maxQuantity: 15,
      state: 'enabled',
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    revisions = await Promise.all(
      products.map(async ({ product, variantId }) => {
        const result = await publicScheduling.getAvailability({
          productId: String(product._id),
          variantId,
          deliveryDate: '2026-12-21',
          slot: 'noon',
        });
        return result.commercialRevision;
      }),
    );
    app = createApp({
      configuration,
      cartService,
      addressService: addressesService,
      deliveryService,
      databaseConnected: () => true,
      startupReady: () => true,
      apiRateLimiter: (_req, _res, next) => next(),
    });
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('persists real daily, weekly and combo demand with authoritative prices at the configured ceiling', async () => {
    expect(revisions.every((revision) => /^[a-f0-9]{64}$/u.test(revision))).toBe(true);
    const client = agent();
    const empty = await client.get('/api/v1/users/me/cart');
    expect(empty.status).toBe(200);
    const daily = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
      slot: 'noon',
      quantity: 5,
      commercialRevision: revisions[0],
    });
    expect(daily.status).toBe(201);
    expect(daily.body.data.lines[0]).toMatchObject({
      type: 'daily',
      deliveryDate: '2026-12-21',
      slot: 'noon',
      acknowledged: { pricePaise: 2500 },
    });

    const selections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
    }));
    const weeklyReview = await client
      .post('/api/v1/users/me/cart/weekly/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ packageId: weeklyPackage.id, bookingSunday: '2026-12-20', selections });
    expect(weeklyReview.status).toBe(200);
    expect(weeklyReview.body.data.pricePaise).toBe(40000);
    const weekly = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/weekly',
      daily.headers.etag,
    ).send({
      packageId: weeklyPackage.id,
      bookingSunday: '2026-12-20',
      selections: weeklyReview.body.data.reviewedSelections,
      packageRevision: weeklyReview.body.data.commercialRevision,
      quantity: 4,
    });
    expect(weekly.status).toBe(201);

    const comboReview = await client
      .post('/api/v1/users/me/cart/combos/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ comboId: combo.id, slot: 'noon' });
    expect(comboReview.status).toBe(200);
    expect(comboReview.body.data.combo.pricePaise).toBe(11000);
    const comboResponse = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/combos',
      weekly.headers.etag,
    ).send({
      comboId: combo.id,
      slot: 'noon',
      quantity: 3,
      commercialRevision: comboReview.body.data.commercialRevision,
    });
    expect(comboResponse.status).toBe(201);
    const data = comboResponse.body.data;
    expect(data.lines.map((line) => line.type).sort()).toEqual(['combo', 'daily', 'weekly']);
    expect(data.lines.find((line) => line.type === 'weekly').acknowledged.pricePaise).toBe(40000);
    expect(data.lines.find((line) => line.type === 'combo').acknowledged.pricePaise).toBe(11000);
    expect(data.acknowledgedSubtotalPaise).toBe(205500);
    expect(data.weeklyPackagesRequireFullOnlinePayment).toBe(true);
    expect(data.checkoutReady).toBe(false);
    expect(data.advisory).toBe(true);
    expect(data.capacityReserved).toBe(false);
    expect(data.purchaseAcceptanceGuaranteed).toBe(false);
    expect(await Cart.countDocuments({ customerId: customer.user._id })).toBe(1);
    expect(await VariantCapacityLimit.countDocuments()).toBe(1);
    expect(await mongoose.connection.collection('orders').countDocuments()).toBe(0);
    expect(await mongoose.connection.collection('payments').countDocuments()).toBe(0);
    expect(
      (
        await getProductCommercialSnapshots([
          { productId: String(products[0].product._id), variantId: products[0].variantId },
        ])
      ).size,
    ).toBe(1);
    const overCeiling = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/combos',
      comboResponse.headers.etag,
    ).send({
      comboId: combo.id,
      slot: 'noon',
      quantity: 1,
      commercialRevision: comboReview.body.data.commercialRevision,
    });
    expect(overCeiling.status).toBe(409);
    expect(overCeiling.body.code).toBe('CAPACITY_LIMIT_EXCEEDED');
    const afterRejectedMutation = await Cart.findOne({ customerId: customer.user._id });
    expect(afterRejectedMutation.lines.find((line) => line.type === 'combo').quantity).toBe(3);

    const updatedProduct = await Product.findById(products[0].product._id);
    updatedProduct.variants[0].pricePaise = 3000;
    await updatedProduct.save();
    const repriced = await client.get('/api/v1/users/me/cart');
    const dailyAfterReprice = repriced.body.data.lines.find((line) => line.type === 'daily');
    expect(dailyAfterReprice.acknowledged.pricePaise).toBe(2500);
    expect(dailyAfterReprice.currentPricePaise).toBe(3000);
    expect(dailyAfterReprice.validation.issues.map((issue) => issue.code)).toContain(
      'PRICE_CHANGED',
    );
    expect(
      repriced.body.data.lines
        .find((line) => line.type === 'weekly')
        .validation.issues.map((issue) => issue.code),
    ).not.toContain('PRICE_CHANGED');
    expect(
      repriced.body.data.lines
        .find((line) => line.type === 'combo')
        .validation.issues.map((issue) => issue.code),
    ).not.toContain('PRICE_CHANGED');

    const lowerLimit = await VariantCapacityLimit.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    });
    lowerLimit.maxQuantity = 14;
    await lowerLimit.save();
    const overCapacity = await client.get('/api/v1/users/me/cart');
    expect(
      overCapacity.body.data.lines.every((line) =>
        line.validation.issues.some((issue) => issue.code === 'CAPACITY_LIMIT_EXCEEDED'),
      ),
    ).toBe(true);
    const dailyLine = overCapacity.body.data.lines.find((line) => line.type === 'daily');
    const reduced = await unsafe(
      client,
      'patch',
      `/api/v1/users/me/cart/lines/${dailyLine.lineId}`,
      overCapacity.headers.etag,
    ).send({ quantity: 4 });
    expect(reduced.status).toBe(200);
    expect(reduced.body.data.lines.find((line) => line.type === 'daily').quantity).toBe(4);
    expect(
      reduced.body.data.lines.some((line) =>
        line.validation.issues.some((issue) => issue.code === 'CAPACITY_LIMIT_EXCEEDED'),
      ),
    ).toBe(false);

    clock = new Date('2026-12-20T18:30:00.000Z'); // Monday 00:00 Asia/Kolkata.
    const expired = await client.get('/api/v1/users/me/cart');
    expect(expired.body.data.lines).toHaveLength(3);
    expect(expired.body.data.lines.find((line) => line.type === 'daily').deliveryDate).toBe(
      '2026-12-21',
    );
    expect(expired.body.data.lines.find((line) => line.type === 'weekly').deliveryWeek).toBe(
      '2026-12-21',
    );
    expect(
      expired.body.data.lines
        .find((line) => line.type === 'weekly')
        .validation.issues.map((issue) => issue.code),
    ).toContain('WEEKLY_PACKAGE_EXPIRED');
  });

  it('revalidates persisted cart selections after authenticated administrator API changes', async () => {
    const client = agent();
    const empty = await client.get('/api/v1/users/me/cart');
    const daily = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
      slot: 'noon',
      quantity: 2,
      commercialRevision: revisions[0],
    });
    const selections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
    }));
    const weeklyReview = await client
      .post('/api/v1/users/me/cart/weekly/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ packageId: weeklyPackage.id, bookingSunday: '2026-12-20', selections });
    const weekly = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/weekly',
      daily.headers.etag,
    ).send({
      packageId: weeklyPackage.id,
      bookingSunday: '2026-12-20',
      selections: weeklyReview.body.data.reviewedSelections,
      packageRevision: weeklyReview.body.data.commercialRevision,
      quantity: 1,
    });
    const comboReview = await client
      .post('/api/v1/users/me/cart/combos/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ comboId: combo.id, slot: 'noon' });
    const comboAdded = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/combos',
      weekly.headers.etag,
    ).send({
      comboId: combo.id,
      slot: 'noon',
      quantity: 1,
      commercialRevision: comboReview.body.data.commercialRevision,
    });
    expect(comboAdded.status).toBe(201);

    const productPath = `/api/v1/admin/products/${products[0].product._id}`;
    const variantPath = `${productPath}/variants/${products[0].variantId}`;
    const cosmetic = await adminCall('patch', productPath, 0).send({ displayOrder: 4 });
    expect(cosmetic.status).toBe(200);
    let cart = await client.get('/api/v1/users/me/cart');
    expect(cart.body.data.lines.every((line) => line.issues.length === 0)).toBe(true);

    const variantPrice = await adminCall('patch', variantPath, 1).send({ pricePaise: 3000 });
    expect(variantPrice.status).toBe(200);
    cart = await client.get('/api/v1/users/me/cart');
    const dailyLine = cart.body.data.lines.find((line) => line.type === 'daily');
    const weeklyLine = cart.body.data.lines.find((line) => line.type === 'weekly');
    const comboLine = cart.body.data.lines.find((line) => line.type === 'combo');
    expect(dailyLine.acknowledged.pricePaise).toBe(2500);
    expect(dailyLine.validation.issues.map((issue) => issue.code)).toContain('PRICE_CHANGED');
    expect(weeklyLine.acknowledged.pricePaise).toBe(40000);
    expect(weeklyLine.validation.issues.map((issue) => issue.code)).not.toContain(
      'COMMERCIAL_DETAILS_CHANGED',
    );
    expect(comboLine.acknowledged.pricePaise).toBe(11000);
    expect(comboLine.validation.issues.map((issue) => issue.code)).not.toContain(
      'COMMERCIAL_DETAILS_CHANGED',
    );

    const packagePath = `/api/v1/admin/weekly-packages/${weeklyPackage.id}`;
    const packageCurrent = await adminCall('get', packagePath);
    const packagePrice = await adminCall(
      'patch',
      packagePath,
      packageCurrent.body.data.version,
    ).send({ pricePaise: 45000 });
    expect(packagePrice.status).toBe(200);
    const comboPath = `/api/v1/admin/combo-offers/${combo.id}`;
    const comboCurrent = await adminCall('get', comboPath);
    const comboPrice = await adminCall('patch', comboPath, comboCurrent.body.data.version).send({
      pricePaise: 12500,
    });
    expect(comboPrice.status).toBe(200);
    const comboAfterPrice = await adminCall('get', comboPath);
    const revisedComponents = comboAfterPrice.body.data.components.map((component) => ({
      productId: component.productId,
      variantId: component.variantId,
      quantity:
        component.quantity + (component.productId === String(products[0].product._id) ? 1 : 0),
    }));
    const compositionChange = await adminCall(
      'patch',
      comboPath,
      comboAfterPrice.body.data.version,
    ).send({ components: revisedComponents });
    expect(compositionChange.status).toBe(200);

    let productCurrent = await adminCall('get', productPath);
    const otherProduct = await Product.findById(products[1].product._id).lean();
    const materialChanged = await adminCall(
      'patch',
      variantPath,
      productCurrent.body.data.version,
    ).send({
      name: 'Two servings',
      amount: '2',
      composition: [
        {
          ingredientId: String(otherProduct.variants[0].composition[0].ingredientId),
          amount: '1',
          unit: 'g',
        },
      ],
    });
    expect(materialChanged.status).toBe(200);
    productCurrent = await adminCall('get', productPath);
    const renamed = await adminCall('patch', productPath, productCurrent.body.data.version).send({
      name: 'Administrator updated product name',
      dietaryClassification: 'vegan',
      allergenInformation: { status: 'declared', items: ['mustard'] },
    });
    expect(renamed.status).toBe(200);
    cart = await client.get('/api/v1/users/me/cart');
    const changedDaily = cart.body.data.lines.find((line) => line.type === 'daily');
    const changedWeekly = cart.body.data.lines.find((line) => line.type === 'weekly');
    const changedCombo = cart.body.data.lines.find((line) => line.type === 'combo');
    expect(changedDaily.acknowledged.name).toBe('Real-service lentil bowl');
    expect(changedDaily.acknowledged.dietaryClassification).toBe('vegetarian');
    expect(changedDaily.acknowledged.allergens).toEqual(['sesame']);
    expect(changedDaily.validation.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['PRICE_CHANGED', 'COMMERCIAL_DETAILS_CHANGED']),
    );
    expect(changedWeekly.acknowledged.pricePaise).toBe(40000);
    expect(changedWeekly.validation.issues.map((issue) => issue.code)).toContain('PRICE_CHANGED');
    expect(changedWeekly.validation.issues.map((issue) => issue.code)).toContain(
      'COMMERCIAL_DETAILS_CHANGED',
    );
    expect(changedCombo.acknowledged.pricePaise).toBe(11000);
    expect(changedCombo.validation.issues.map((issue) => issue.code)).toContain('PRICE_CHANGED');
    expect(changedCombo.validation.issues.map((issue) => issue.code)).toContain(
      'COMMERCIAL_DETAILS_CHANGED',
    );
    expect(await Cart.countDocuments({ customerId: customer.user._id })).toBe(1);
    expect(await mongoose.connection.collection('orders').countDocuments()).toBe(0);
    expect(await mongoose.connection.collection('payments').countDocuments()).toBe(0);
    expect(await AuditLog.countDocuments({ eventName: { $regex: /^catalog\./u } })).toBeGreaterThan(
      0,
    );
    expect((await Cart.findOne({ customerId: customer.user._id })).lines).toHaveLength(3);

    const capacity = await VariantCapacityLimit.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    });
    const capacityChanged = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${capacity.limitId}`,
      capacity.__v,
    ).send({ maxQuantity: 4 });
    expect(capacityChanged.status).toBe(200);
    cart = await client.get('/api/v1/users/me/cart');
    expect(
      cart.body.data.lines.every((line) =>
        line.validation.issues.some((issue) => issue.code === 'CAPACITY_LIMIT_EXCEEDED'),
      ),
    ).toBe(true);

    const controls = await adminCall(
      'get',
      '/api/v1/admin/scheduling/controls/effective?deliveryDate=2026-12-21',
    );
    const controlsVersion = Number(controls.headers.etag.replaceAll('"', ''));
    const closedOrdering = await adminCall(
      'put',
      '/api/v1/admin/scheduling/controls/global',
      controlsVersion,
    ).send({ newOrderAcceptance: false, reason: 'Temporary administrator closure' });
    expect(closedOrdering.status).toBe(200);
    cart = await client.get('/api/v1/users/me/cart');
    expect(cart.body.data.lines).toHaveLength(3);
    expect(cart.body.data.lines.every((line) => line.validation.issues.length > 0)).toBe(true);

    const latestProduct = await adminCall('get', productPath);
    const disabled = await adminCall(
      'patch',
      `${productPath}/status`,
      latestProduct.body.data.version,
    ).send({ status: 'inactive' });
    expect(disabled.status).toBe(200);
    cart = await client.get('/api/v1/users/me/cart');
    expect(cart.body.data.lines).toHaveLength(3);
    const unavailableIssues = cart.body.data.lines.map((line) =>
      line.validation.issues.map((issue) => issue.code),
    );
    expect(unavailableIssues[0]).toContain('PRODUCT_OR_VARIANT_UNAVAILABLE');
    expect(unavailableIssues[1]).toContain('PRODUCT_OR_VARIANT_UNAVAILABLE');
    expect(unavailableIssues[2].length).toBeGreaterThan(0);
  }, 20000);

  it('accepts daily and offer maxima then rejects demand immediately above each bound', async () => {
    for (const limit of await VariantCapacityLimit.find({ state: 'enabled' })) {
      limit.state = 'disabled';
      await limit.save();
    }
    const regular = await makeRegularProduct(admin.user._id);
    const client = agent();
    let empty = await client.get('/api/v1/users/me/cart');
    const regularAvailability = await publicScheduling.getAvailability({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'morning',
    });
    const daily = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'morning',
      quantity: 100,
      commercialRevision: regularAvailability.commercialRevision,
    });
    expect(daily.status).toBe(201);
    const overDailyDateLimit = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      daily.headers.etag,
    ).send({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision: regularAvailability.commercialRevision,
    });
    expect(overDailyDateLimit.status).toBe(409);
    expect(overDailyDateLimit.body.code).toBe('CART_QUANTITY_LIMIT');
    const afterDailyReject = await Cart.findOne({ customerId: customer.user._id });
    expect(afterDailyReject.lines).toHaveLength(1);
    expect(afterDailyReject.lines[0].quantity).toBe(100);

    const cleared = await unsafe(
      client,
      'delete',
      '/api/v1/users/me/cart',
      daily.headers.etag,
    ).send({});
    expect(cleared.status).toBe(200);
    empty = await client.get('/api/v1/users/me/cart');
    const baseSelections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
    }));
    const firstReview = await client
      .post('/api/v1/users/me/cart/weekly/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({
        packageId: weeklyPackage.id,
        bookingSunday: '2026-12-20',
        selections: baseSelections,
      });
    const maximumWeekly = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/weekly',
      empty.headers.etag,
    ).send({
      packageId: weeklyPackage.id,
      bookingSunday: '2026-12-20',
      selections: firstReview.body.data.reviewedSelections,
      packageRevision: firstReview.body.data.commercialRevision,
      quantity: 10,
    });
    expect(maximumWeekly.status).toBe(201);
    const alternateSelections = baseSelections.map((selection, index) =>
      index === 4
        ? {
            ...selection,
            productId: String(products[1].product._id),
            variantId: products[1].variantId,
          }
        : selection,
    );
    const alternateReview = await client
      .post('/api/v1/users/me/cart/weekly/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({
        packageId: weeklyPackage.id,
        bookingSunday: '2026-12-20',
        selections: alternateSelections,
      });
    const overWeeklyLimit = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/weekly',
      maximumWeekly.headers.etag,
    ).send({
      packageId: weeklyPackage.id,
      bookingSunday: '2026-12-20',
      selections: alternateReview.body.data.reviewedSelections,
      packageRevision: alternateReview.body.data.commercialRevision,
      quantity: 1,
    });
    expect(overWeeklyLimit.status).toBe(409);
    expect(overWeeklyLimit.body.code).toBe('WEEKLY_QUANTITY_LIMIT');
    const afterWeeklyReject = await Cart.findOne({ customerId: customer.user._id });
    expect(afterWeeklyReject.lines).toHaveLength(1);
    expect(afterWeeklyReject.lines[0].quantity).toBe(10);

    const clearWeekly = await unsafe(
      client,
      'delete',
      '/api/v1/users/me/cart',
      maximumWeekly.headers.etag,
    ).send({});
    const comboReview = await client
      .post('/api/v1/users/me/cart/combos/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ comboId: combo.id, slot: 'noon' });
    const maximumCombo = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/combos',
      clearWeekly.headers.etag,
    ).send({
      comboId: combo.id,
      slot: 'noon',
      quantity: 10,
      commercialRevision: comboReview.body.data.commercialRevision,
    });
    expect(maximumCombo.status).toBe(201);
    const overComboLimit = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/combos',
      maximumCombo.headers.etag,
    ).send({
      comboId: combo.id,
      slot: 'noon',
      quantity: 1,
      commercialRevision: comboReview.body.data.commercialRevision,
    });
    expect(overComboLimit.status).toBe(409);
    expect(overComboLimit.body.code).toBe('COMBO_QUANTITY_LIMIT');
    expect((await Cart.findOne({ customerId: customer.user._id })).lines[0].quantity).toBe(10);
  });

  it('groups daily, weekly and combo fulfillment once, then explicitly estimates and acknowledges delivery', async () => {
    const client = agent();
    const empty = await client.get('/api/v1/users/me/cart');
    const daily = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
      slot: 'noon',
      quantity: 5,
      commercialRevision: revisions[0],
    });
    const selections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
    }));
    const packageReview = await client
      .post('/api/v1/users/me/cart/weekly/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ packageId: weeklyPackage.id, bookingSunday: '2026-12-20', selections });
    const weekly = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/weekly',
      daily.headers.etag,
    ).send({
      packageId: weeklyPackage.id,
      bookingSunday: '2026-12-20',
      selections: packageReview.body.data.reviewedSelections,
      packageRevision: packageReview.body.data.commercialRevision,
      quantity: 4,
    });
    const comboReview = await client
      .post('/api/v1/users/me/cart/combos/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ comboId: combo.id, slot: 'noon' });
    const comboAdded = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/combos',
      weekly.headers.etag,
    ).send({
      comboId: combo.id,
      slot: 'noon',
      quantity: 3,
      commercialRevision: comboReview.body.data.commercialRevision,
    });
    expect(comboAdded.status).toBe(201);

    const addressBook = await client.get('/api/v1/users/me/addresses');
    const savedAddress = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', addressBook.headers.etag)
      .send({
        type: 'home',
        recipientName: 'Cart Customer',
        recipientMobile: '+919876543210',
        houseBuilding: 'House 5',
        area: 'Central',
        city: 'Thiruvananthapuram',
        pinCode: '695004',
        state: 'Kerala',
        latitude: 8.5,
        longitude: 76.9,
      });
    expect(savedAddress.status).toBe(201);
    const selected = await unsafe(
      client,
      'put',
      '/api/v1/users/me/cart/address',
      comboAdded.headers.etag,
    ).send({ addressId: savedAddress.body.data.addresses[0].addressId });
    expect(selected.status).toBe(200);

    distanceProviderCalls = 0;
    const passive = await client.get('/api/v1/users/me/cart');
    expect(passive.body.data.lines.map((line) => line.type).sort()).toEqual([
      'combo',
      'daily',
      'weekly',
    ]);
    expect(
      passive.body.data.lines
        .find((line) => line.type === 'weekly')
        .selections.map((item) => item.deliveryDate),
    ).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
    expect(passive.body.data.delivery).toMatchObject({
      status: 'verification_required',
      groupCount: 5,
      currentDeliveryChargesPaise: null,
    });
    expect(distanceProviderCalls).toBe(0);
    distanceProviderStatus = 'unavailable';
    const unavailableEstimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      selected.headers.etag,
    ).send({});
    expect(unavailableEstimate.body.data.deliveryEstimate).toMatchObject({
      status: 'verification_unavailable',
      reasonCode: 'DISTANCE_PROVIDER_UNAVAILABLE',
      totalFeePaise: null,
    });
    expect(unavailableEstimate.body.data.checkoutReady).toBe(false);
    expect(distanceProviderCalls).toBe(1);
    distanceProviderStatus = 'ok';
    const estimateKey = randomUUID().replaceAll('-', '');
    const estimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      unavailableEstimate.headers.etag,
      estimateKey,
    ).send({});
    expect(estimate.status).toBe(200);
    expect(estimate.body.data.deliveryEstimate).toMatchObject({
      status: 'serviceable',
      groupCount: 5,
      feePaisePerGroup: 2500,
      totalFeePaise: 12500,
    });
    expect(estimate.body.data.delivery.groups).toHaveLength(5);
    expect(
      estimate.body.data.delivery.groups
        .find((group) => group.deliveryDate === '2026-12-21')
        .lineTypes.sort(),
    ).toEqual(['combo', 'daily', 'weekly']);
    expect(distanceProviderCalls).toBe(2);
    const retriedEstimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      selected.headers.etag,
      estimateKey,
    ).send({});
    expect(retriedEstimate.status).toBe(200);
    expect(distanceProviderCalls).toBe(2);
    const stored = await Cart.findOne({ customerId: customer.user._id });
    expect(stored.deliveryVerification.toObject()).not.toHaveProperty('distanceMeters');
    expect(stored.deliveryVerification.toObject()).not.toHaveProperty('provider');
    const firstAcknowledgment = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-acknowledgment',
      estimate.headers.etag,
    ).send({ revision: estimate.body.data.delivery.currentReviewRevision });
    expect(firstAcknowledgment.status).toBe(200);
    expect(firstAcknowledgment.body.data.delivery.status).toBe('acknowledged');
    const editedAddress = await client
      .patch(`/api/v1/users/me/addresses/${savedAddress.body.data.addresses[0].addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', savedAddress.headers.etag)
      .send({ latitude: 8.51, longitude: 76.91 });
    expect(editedAddress.status).toBe(200);
    const afterAddressEdit = await client.get('/api/v1/users/me/cart');
    expect(afterAddressEdit.body.data.lines).toHaveLength(3);
    expect(afterAddressEdit.body.data.delivery).toMatchObject({
      status: 'verification_required',
      currentDeliveryChargesPaise: null,
      chargeAcknowledgmentRequired: false,
    });
    expect(distanceProviderCalls).toBe(2);
    const refreshedEstimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      afterAddressEdit.headers.etag,
    ).send({});
    expect(refreshedEstimate.status).toBe(200);
    expect(refreshedEstimate.body.data.delivery.currentReviewRevision).not.toBe(
      estimate.body.data.delivery.currentReviewRevision,
    );
    expect(refreshedEstimate.body.data.delivery.acknowledgedDeliveryChargesPaise).toBe(12500);
    expect(refreshedEstimate.body.data.delivery.chargeAcknowledgmentRequired).toBe(true);
    expect(distanceProviderCalls).toBe(3);
    const acknowledged = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-acknowledgment',
      refreshedEstimate.headers.etag,
    ).send({ revision: refreshedEstimate.body.data.delivery.currentReviewRevision });
    expect(acknowledged.status).toBe(200);
    expect(acknowledged.body.data.delivery.status).toBe('acknowledged');
    const readiness = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/readiness',
      acknowledged.headers.etag,
    ).send({});
    expect(readiness.status).toBe(200);
    expect(readiness.body.data.readiness).toMatchObject({
      state: 'advisory_ready',
      checkoutReady: true,
      blockingIssues: [],
    });
    expect(readiness.body.data.estimatedCombinedAmountPaise).toBe(218000);
    expect(readiness.body.data.advisory).toBe(true);
    expect(readiness.body.data.capacityReserved).toBe(false);
    expect(readiness.body.data.purchaseAcceptanceGuaranteed).toBe(false);
    expect(await mongoose.connection.collection('orders').countDocuments()).toBe(0);
    expect(await mongoose.connection.collection('payments').countDocuments()).toBe(0);
    expect(await VariantCapacityLimit.countDocuments()).toBe(1);

    const deliveryConfiguration = await adminCall('get', '/api/v1/admin/delivery/configuration');
    const deliveryHubAddress = Object.fromEntries(
      Object.entries(deliveryConfiguration.body.data.hubAddress).filter(
        ([key]) => key !== 'country',
      ),
    );
    const updatedPolicy = await adminCall(
      'put',
      '/api/v1/admin/delivery/configuration',
      deliveryConfiguration.body.data.version,
    ).send({
      hubName: deliveryConfiguration.body.data.hubName,
      hubAddress: deliveryHubAddress,
      latitude: deliveryConfiguration.body.data.latitude,
      longitude: deliveryConfiguration.body.data.longitude,
      deliveryEnabled: deliveryConfiguration.body.data.deliveryEnabled,
      supportedPinCodes: deliveryConfiguration.body.data.supportedPinCodes,
      maximumDeliveryDistanceMeters: deliveryConfiguration.body.data.maximumDeliveryDistanceMeters,
      pricingSlabs: [{ upToDistanceMeters: 10000, feePaise: 2600 }],
    });
    expect(
      updatedPolicy.status,
      deliveryServiceError?.stack ?? JSON.stringify(updatedPolicy.body),
    ).toBe(200);
    const afterPolicyChange = await client.get('/api/v1/users/me/cart');
    expect(afterPolicyChange.body.data.delivery).toMatchObject({
      status: 'verification_required',
      currentDeliveryChargesPaise: null,
      acknowledgedDeliveryChargesPaise: 12500,
    });
    expect(afterPolicyChange.body.data.checkoutReady).toBe(false);
    expect(distanceProviderCalls).toBe(3);
    const policyEstimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      afterPolicyChange.headers.etag,
    ).send({});
    expect(policyEstimate.status).toBe(200);
    expect(policyEstimate.body.data.deliveryEstimate.totalFeePaise).toBe(13000);
    expect(policyEstimate.body.data.delivery.chargeAcknowledgmentRequired).toBe(true);
    expect(distanceProviderCalls).toBe(4);
    const policyAcknowledgment = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-acknowledgment',
      policyEstimate.headers.etag,
    ).send({ revision: policyEstimate.body.data.delivery.currentReviewRevision });
    expect(policyAcknowledgment.status).toBe(200);

    clock = new Date(clock.getTime() + 5 * 60 * 1000 + 1);
    const afterQuoteFreshness = await client.get('/api/v1/users/me/cart');
    expect(afterQuoteFreshness.body.data.delivery).toMatchObject({
      verification: 'stale',
      status: 'verification_required',
      currentDeliveryChargesPaise: null,
      acknowledgedDeliveryChargesPaise: 13000,
    });
    expect(afterQuoteFreshness.body.data.readiness.blockingIssues).toContainEqual(
      expect.objectContaining({ code: 'DELIVERY_ESTIMATE_STALE' }),
    );
    expect(afterQuoteFreshness.body.data.checkoutReady).toBe(false);
    expect(distanceProviderCalls).toBe(4);

    const addressList = await client.get('/api/v1/users/me/addresses');
    const secondary = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', addressList.headers.etag)
      .send({
        type: 'work',
        recipientName: 'Cart Customer',
        recipientMobile: '+919876543210',
        houseBuilding: 'Office 2',
        area: 'Central',
        city: 'Thiruvananthapuram',
        pinCode: '695004',
        state: 'Kerala',
        latitude: 8.52,
        longitude: 76.92,
        makeDefault: true,
      });
    expect(secondary.status).toBe(201);
    const afterDefaultChange = await client.get('/api/v1/users/me/cart');
    expect(afterDefaultChange.body.data.address.addressId).toBe(
      savedAddress.body.data.addresses[0].addressId,
    );
    const deletion = await client
      .delete(`/api/v1/users/me/addresses/${savedAddress.body.data.addresses[0].addressId}`)
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', secondary.headers.etag);
    expect(deletion.status).toBe(200);
    const afterSelectedAddressDelete = await client.get('/api/v1/users/me/cart');
    expect(afterSelectedAddressDelete.body.data.address).toMatchObject({
      status: 'unavailable',
      addressId: savedAddress.body.data.addresses[0].addressId,
    });
    expect(afterSelectedAddressDelete.body.data.lines).toHaveLength(3);
    const invalidClearBody = await unsafe(
      client,
      'delete',
      '/api/v1/users/me/cart/address',
      afterSelectedAddressDelete.headers.etag,
    ).send({ customerId: String(customer.user._id) });
    expect(invalidClearBody.status).toBe(400);
    expect((await Cart.findOne({ customerId: customer.user._id })).addressSelectionMode).toBe(
      'explicit',
    );
    const clearedAddress = await unsafe(
      client,
      'delete',
      '/api/v1/users/me/cart/address',
      afterSelectedAddressDelete.headers.etag,
    ).send({});
    expect(clearedAddress.status).toBe(200);
    const explicitlyCleared = await client.get('/api/v1/users/me/cart');
    expect(explicitlyCleared.body.data.address).toMatchObject({
      selectionMode: 'cleared',
      status: 'not_selected',
      addressId: null,
    });
    expect(explicitlyCleared.body.data.lines).toHaveLength(3);
  }, 20000);

  it('reviews current commercial details and atomically recovers a full commercial history', async () => {
    const client = agent();
    const capacity = await VariantCapacityLimit.findOne({ productId: products[0].product._id });
    capacity.maxQuantity = 100;
    await capacity.save();
    const empty = await client.get('/api/v1/users/me/cart');
    const first = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
      slot: 'noon',
      quantity: 100,
      commercialRevision: revisions[0],
    });
    const second = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      first.headers.etag,
    ).send({
      productId: String(products[1].product._id),
      variantId: products[1].variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision: revisions[1],
    });
    expect(second.status).toBe(201);
    const persisted = await Cart.findOne({ customerId: customer.user._id });
    const firstLine = persisted.lines.find(
      (line) => String(line.productId) === String(products[0].product._id),
    );
    firstLine.commercialHistory = Array.from({ length: 8 }, (_, index) => ({
      commercial: {
        ...firstLine.commercial.toObject(),
        revision: index.toString(16).padStart(64, '0'),
      },
      quantity: 1,
    }));
    await persisted.save();

    const changedProduct = await Product.findById(products[0].product._id);
    changedProduct.variants[0].pricePaise = 3000;
    await changedProduct.save();
    const beforeReview = await client.get('/api/v1/users/me/cart');
    const lineIds = beforeReview.body.data.lines.map((line) => line.lineId);
    const review = await client
      .post('/api/v1/users/me/cart/commercial-review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', beforeReview.headers.etag)
      .send({ lineIds });
    expect(review.status).toBe(200);
    const firstReview = review.body.data.lines.find((line) => line.lineId === firstLine.lineId);
    expect(firstReview.previous.commercial.pricePaise).toBe(2500);
    expect(firstReview.current.commercial.pricePaise).toBe(3000);
    expect(firstReview.priceDifferencePaise).toBe(50000);
    expect(firstReview.acknowledgmentRequired).toBe(true);

    const failedCombined = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/commercial-acknowledgments',
      beforeReview.headers.etag,
    ).send({
      acknowledgments: [
        { lineId: firstLine.lineId, revision: revisions[0] },
        {
          lineId: lineIds.find((id) => id !== firstLine.lineId),
          revision: review.body.data.lines.find((line) => line.lineId !== firstLine.lineId).current
            .revision,
        },
      ],
    });
    expect(failedCombined.status).toBe(409);
    let afterFailure = await Cart.findOne({ customerId: customer.user._id });
    expect(
      afterFailure.lines.find((line) => line.lineId === firstLine.lineId).commercial.pricePaise,
    ).toBe(2500);
    expect(
      afterFailure.lines.find((line) => line.lineId === firstLine.lineId).commercialHistory,
    ).toHaveLength(8);

    const acknowledged = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/commercial-acknowledgments',
      beforeReview.headers.etag,
    ).send({
      acknowledgments: review.body.data.lines.map((line) => ({
        lineId: line.lineId,
        revision: line.current.revision,
      })),
    });
    expect(acknowledged.status).toBe(200);
    afterFailure = await Cart.findOne({ customerId: customer.user._id });
    expect(
      afterFailure.lines.find((line) => line.lineId === firstLine.lineId).commercial.pricePaise,
    ).toBe(3000);
    expect(
      afterFailure.lines.find((line) => line.lineId === firstLine.lineId).commercialHistory,
    ).toHaveLength(0);

    const cosmetic = await Product.findById(products[0].product._id);
    cosmetic.displayOrder = 77;
    await cosmetic.save();
    const cosmeticReview = await client
      .post('/api/v1/users/me/cart/commercial-review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', acknowledged.headers.etag)
      .send({ lineIds: [firstLine.lineId] });
    expect(cosmeticReview.body.data.lines[0].acknowledgmentRequired).toBe(false);

    const decreased = await Product.findById(products[0].product._id);
    decreased.variants[0].pricePaise = 1500;
    await decreased.save();
    const beforeDecreaseReview = await client.get('/api/v1/users/me/cart');
    const decreaseReview = await client
      .post('/api/v1/users/me/cart/commercial-review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', beforeDecreaseReview.headers.etag)
      .send({ lineIds: [firstLine.lineId] });
    expect(decreaseReview.body.data.lines[0].priceDifferencePaise).toBe(-150000);
    const acceptedDecrease = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/commercial-acknowledgments',
      beforeDecreaseReview.headers.etag,
    ).send({
      acknowledgments: [
        { lineId: firstLine.lineId, revision: decreaseReview.body.data.lines[0].current.revision },
      ],
    });
    expect(acceptedDecrease.status).toBe(200);
    const finalLine = (await Cart.findOne({ customerId: customer.user._id })).lines.find(
      (line) => line.lineId === firstLine.lineId,
    );
    expect(finalLine.commercial.pricePaise).toBe(1500);
    expect(finalLine.commercialHistory).toHaveLength(0);
  });

  it('previews and atomically confirms only explicitly reviewed expired daily reschedules', async () => {
    const client = agent();
    const empty = await client.get('/api/v1/users/me/cart');
    const first = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision: revisions[0],
    });
    const second = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      first.headers.etag,
    ).send({
      productId: String(products[1].product._id),
      variantId: products[1].variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision: revisions[1],
    });
    const packageSelections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
    }));
    const packageReview = await client
      .post('/api/v1/users/me/cart/weekly/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({
        packageId: weeklyPackage.id,
        bookingSunday: '2026-12-20',
        selections: packageSelections,
      });
    const packageAdded = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/weekly',
      second.headers.etag,
    ).send({
      packageId: weeklyPackage.id,
      bookingSunday: '2026-12-20',
      selections: packageReview.body.data.reviewedSelections,
      packageRevision: packageReview.body.data.commercialRevision,
      quantity: 1,
    });
    const comboReview = await client
      .post('/api/v1/users/me/cart/combos/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ comboId: combo.id, slot: 'noon' });
    const comboAdded = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/combos',
      packageAdded.headers.etag,
    ).send({
      comboId: combo.id,
      slot: 'noon',
      quantity: 1,
      commercialRevision: comboReview.body.data.commercialRevision,
    });
    expect(comboAdded.status).toBe(201);
    clock = businessDateTimeToUtc('2026-12-21', '15:00:00');
    const staleCart = await client.get('/api/v1/users/me/cart');
    const originalDates = Object.fromEntries(
      staleCart.body.data.lines.map((line) => [
        line.lineId,
        line.deliveryDate ?? line.deliveryWeek,
      ]),
    );
    const preview = await client
      .post('/api/v1/users/me/cart/reschedule/preview')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', staleCart.headers.etag)
      .send({
        selections: staleCart.body.data.lines.map((line) => ({
          lineId: line.lineId,
          slot: 'noon',
        })),
      });
    expect(preview.status).toBe(200);
    expect(preview.body.data.proposedDate).toBe('2026-12-22');
    expect(preview.body.data.eligible).toHaveLength(2);
    expect(preview.body.data.blocked.map((item) => item.reasonCode)).toEqual(
      expect.arrayContaining([
        'WEEKLY_PACKAGE_RESCHEDULE_REQUIRES_NEW_CONFIGURATION',
        'COMBO_REQUIRES_FRESH_SELECTION',
      ]),
    );
    expect(preview.body.data.eligible[0]).toMatchObject({
      originalDate: '2026-12-21',
      proposedDate: '2026-12-22',
    });
    const reviewed = preview.body.data.eligible.map((item) => ({
      lineId: item.lineId,
      targetDate: item.proposedDate,
      slot: item.slot,
      commercialRevision: item.current.revision,
      reviewRevision: item.reviewRevision,
    }));
    const staleCombined = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/reschedule',
      staleCart.headers.etag,
    ).send({
      selections: reviewed.map((item, index) =>
        index === 1 ? { ...item, reviewRevision: '0'.repeat(64) } : item,
      ),
    });
    expect(staleCombined.status).toBe(409);
    let persisted = await Cart.findOne({ customerId: customer.user._id });
    expect(
      Object.fromEntries(
        persisted.lines.map((line) => [line.lineId, line.deliveryDate ?? line.deliveryWeek]),
      ),
    ).toEqual(originalDates);
    const confirmed = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/reschedule',
      staleCart.headers.etag,
    ).send({ selections: reviewed });
    expect(confirmed.status).toBe(200);
    persisted = await Cart.findOne({ customerId: customer.user._id });
    expect(
      persisted.lines.filter((line) => line.type === 'daily').map((line) => line.deliveryDate),
    ).toEqual(['2026-12-22', '2026-12-22']);
    expect(persisted.lines.find((line) => line.type === 'weekly').deliveryWeek).toBe('2026-12-21');
    expect(persisted.lines.find((line) => line.type === 'combo').deliveryDate).toBe('2026-12-21');
    expect(second.status).toBe(201);
  });

  it('applies real daily and weekly ordering boundaries, slot rules, expiry, and cutoff warnings', async () => {
    const regular = await makeRegularProduct(admin.user._id);
    const client = agent();
    const lunchSelections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
    }));
    const breakfastSelections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: String(breakfastProduct.product._id),
      variantId: breakfastProduct.variantId,
    }));

    clock = businessDateTimeToUtc('2026-12-20', '14:29:00');
    expect((await publicScheduling.getStatus()).warningCodes).not.toContain(
      'ORDERING_OPENING_SOON',
    );
    clock = businessDateTimeToUtc('2026-12-20', '14:30:00');
    const warningCart = await client.get('/api/v1/users/me/cart');
    expect(warningCart.body.data.orderingWarnings).toContainEqual(
      expect.objectContaining({ code: 'ORDERING_OPENING_SOON' }),
    );
    clock = businessDateTimeToUtc('2026-12-20', '14:59:00');
    const beforeOpen = await publicScheduling.getAvailability({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      deliveryDate: getNextBusinessDate(clock),
      slot: 'morning',
    });
    expect(beforeOpen.eligible).toBe(false);
    expect(beforeOpen.reasonCodes).toContain('ORDERING_NOT_OPEN');
    const empty = await client.get('/api/v1/users/me/cart');
    const rejected = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'morning',
      quantity: 1,
      commercialRevision: beforeOpen.commercialRevision,
    });
    expect(rejected.status).toBe(409);
    expect(await Cart.countDocuments({ customerId: customer.user._id })).toBe(0);

    clock = businessDateTimeToUtc('2026-12-20', '15:00:00');
    const atOpen = await publicScheduling.getAvailability({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      deliveryDate: getNextBusinessDate(clock),
      slot: 'morning',
    });
    expect(atOpen.eligible).toBe(true);
    const morning = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'morning',
      quantity: 1,
      commercialRevision: atOpen.commercialRevision,
    });
    expect(morning.status).toBe(201);
    expect(morning.body.data.lines[0].deliveryDate).toBe('2026-12-21');

    clock = businessDateTimeToUtc('2026-12-20', '20:59:00');
    const morningStillOpen = await publicScheduling.getAvailability({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'morning',
    });
    expect(morningStillOpen.selectedSlotEligible).toBe(true);
    const breakfastBeforeCutoff = await publicScheduling.getAvailability({
      productId: String(breakfastProduct.product._id),
      variantId: breakfastProduct.variantId,
      slot: 'morning',
    });
    expect(breakfastBeforeCutoff.selectedSlotEligible).toBe(true);
    const breakfast = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      morning.headers.etag,
    ).send({
      productId: String(breakfastProduct.product._id),
      variantId: breakfastProduct.variantId,
      slot: 'morning',
      quantity: 1,
      commercialRevision: breakfastBeforeCutoff.commercialRevision,
    });
    expect(breakfast.status).toBe(201);

    clock = businessDateTimeToUtc('2026-12-20', '21:00:00');
    const morningClosed = await publicScheduling.getAvailability({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'morning',
    });
    const noonOpen = await publicScheduling.getAvailability({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'noon',
    });
    expect(morningClosed.selectedSlotEligible).toBe(false);
    expect(noonOpen.selectedSlotEligible).toBe(true);
    const regularLine = breakfast.body.data.lines.find((line) => line.type === 'daily');
    const regularSource = breakfast.body.data.lines.find(
      (line) => line.productId === String(regular.product._id),
    );
    const moved = await unsafe(
      client,
      'patch',
      `/api/v1/users/me/cart/lines/${regularSource.lineId}`,
      breakfast.headers.etag,
    ).send({ slot: 'noon' });
    expect(moved.status).toBe(200);
    expect(
      moved.body.data.lines.find((line) => line.productId === String(regular.product._id)),
    ).toMatchObject({ deliveryDate: '2026-12-21', slot: 'noon' });

    const breakfastLine = moved.body.data.lines.find(
      (line) => line.productId === String(breakfastProduct.product._id),
    );
    const incompatible = await unsafe(
      client,
      'patch',
      `/api/v1/users/me/cart/lines/${breakfastLine.lineId}`,
      moved.headers.etag,
    ).send({ slot: 'noon' });
    expect(incompatible.status).toBe(400);
    const afterIncompatible = await Cart.findOne({ customerId: customer.user._id });
    expect(
      afterIncompatible.lines.find((line) => line.lineId === breakfastLine.lineId),
    ).toMatchObject({
      deliveryDate: '2026-12-21',
      slot: 'morning',
    });
    expect(regularLine.deliveryDate).toBe('2026-12-21');

    clock = businessDateTimeToUtc('2026-12-20', '14:59:00');
    const lunchBeforeThree = await weeklyService.eligibility(weeklyPackage.id, {
      bookingSunday: '2026-12-20',
      selections: lunchSelections,
    });
    expect(lunchBeforeThree.bookingState).toBe('not_open');
    clock = businessDateTimeToUtc('2026-12-20', '15:00:00');
    expect(
      (
        await weeklyService.eligibility(weeklyPackage.id, {
          bookingSunday: '2026-12-20',
          selections: lunchSelections,
        })
      ).packageEligible,
    ).toBe(true);
    clock = businessDateTimeToUtc('2026-12-20', '20:59:00');
    expect(
      (
        await weeklyService.eligibility(breakfastPackage.id, {
          bookingSunday: '2026-12-20',
          selections: breakfastSelections,
        })
      ).bookingState,
    ).toBe('open');
    clock = businessDateTimeToUtc('2026-12-20', '21:00:00');
    expect(
      (
        await weeklyService.eligibility(breakfastPackage.id, {
          bookingSunday: '2026-12-20',
          selections: breakfastSelections,
        })
      ).bookingState,
    ).toBe('closed');
    clock = businessDateTimeToUtc('2026-12-20', '23:59:00');
    expect(
      (
        await weeklyService.eligibility(weeklyPackage.id, {
          bookingSunday: '2026-12-20',
          selections: lunchSelections,
        })
      ).bookingState,
    ).toBe('open');
    clock = businessDateTimeToUtc('2026-12-21', '00:00:00');
    await expect(
      weeklyService.eligibility(weeklyPackage.id, {
        bookingSunday: '2026-12-20',
        selections: lunchSelections,
      }),
    ).rejects.toMatchObject({ code: 'STALE_DELIVERY_WEEK' });
    const afterMidnight = await publicScheduling.getAvailability({
      productId: String(regular.product._id),
      variantId: regular.variantId,
      slot: 'noon',
    });
    expect(afterMidnight.eligible).toBe(false);

    const dailyLine = moved.body.data.lines.find(
      (line) => line.productId === String(regular.product._id),
    );
    const reducedAfterExpiry = await unsafe(
      client,
      'patch',
      `/api/v1/users/me/cart/lines/${dailyLine.lineId}`,
      moved.headers.etag,
    ).send({ quantity: 1 });
    expect(reducedAfterExpiry.status).toBe(200);
    expect(
      reducedAfterExpiry.body.data.lines.find(
        (line) => line.productId === String(regular.product._id),
      ),
    ).toMatchObject({ deliveryDate: '2026-12-21', quantity: 1 });
  });

  it('persists large bounded weekly and combo history configurations without exceeding the document guard', async () => {
    const commercial = (revision) => ({
      name: 'P'.repeat(120),
      variantName: 'V'.repeat(80),
      pricePaise: 100_000_000,
      quantityAmount: 1_000_000,
      quantityUnit: 'servings',
      dietaryClassification: 'vegan',
      ingredients: Array(50).fill('I'.repeat(100)),
      allergenStatus: 'known',
      allergens: Array(30).fill('A'.repeat(80)),
      revision,
      materialRevision: revision,
    });
    const selections = Array.from({ length: 5 }, (_, index) => ({
      deliveryDate: `2026-12-${String(21 + index).padStart(2, '0')}`,
      productId: new mongoose.Types.ObjectId(),
      variantId: randomUUID(),
      commercial: commercial('a'.repeat(64)),
    }));
    const components = Array.from({ length: 20 }, () => ({
      productId: new mongoose.Types.ObjectId(),
      variantId: randomUUID(),
      quantity: 1,
      name: 'N'.repeat(120),
      variantName: 'V'.repeat(80),
      commercial: commercial('b'.repeat(64)),
    }));
    const weeklyHistory = Array.from({ length: 8 }, (_, index) => ({
      commercial: commercial(index.toString(16).padStart(64, '0')),
      quantity: 1,
      selections,
    }));
    const comboHistory = Array.from({ length: 8 }, (_, index) => ({
      commercial: commercial(index.toString(16).padStart(64, '0')),
      quantity: 1,
      components,
    }));
    const cart = await Cart.create({
      customerId: customer.user._id,
      expiresAt: new Date(clock.getTime() + 30 * 86400000),
      lines: [
        {
          lineId: randomUUID(),
          type: 'weekly',
          packageId: randomUUID(),
          mealPeriod: 'lunch',
          deliveryWeek: '2026-12-21',
          quantity: 10,
          selections,
          commercial: commercial('c'.repeat(64)),
          commercialHistory: weeklyHistory,
          acknowledgedAt: clock,
        },
        {
          lineId: randomUUID(),
          type: 'combo',
          comboId: randomUUID(),
          deliveryDate: '2026-12-21',
          slot: 'noon',
          quantity: 8,
          components,
          commercial: commercial('d'.repeat(64)),
          commercialHistory: comboHistory,
          acknowledgedAt: clock,
        },
      ],
    });
    const bytes = Buffer.byteLength(JSON.stringify(cart.lines), 'utf8');
    expect(bytes).toBeGreaterThan(384 * 1024);
    expect(bytes).toBeLessThan(CART_MAX_LINE_DATA_BYTES);
    expect(cart.lines[0].commercialHistory).toHaveLength(8);
    expect(cart.lines[1].commercialHistory).toHaveLength(8);
    expect(await Cart.countDocuments({ customerId: customer.user._id })).toBe(1);
  });
});
