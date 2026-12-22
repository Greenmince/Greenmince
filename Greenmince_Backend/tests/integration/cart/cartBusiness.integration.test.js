import { createOrderPersistenceService } from '../../../src/modules/orders/orderPersistence.service.js';
import PurchaseSnapshotBucket from '../../../src/models/PurchaseSnapshotBucket.js';
import mongoose from 'mongoose';
import request from 'supertest';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import Cart, { CART_MAX_LINE_DATA_BYTES } from '../../../src/models/Cart.js';
import Category from '../../../src/models/Category.js';
import Ingredient from '../../../src/models/Ingredient.js';
import Product from '../../../src/models/Product.js';
import MenuSchedule from '../../../src/models/MenuSchedule.js';
import SpecialDay from '../../../src/models/SpecialDay.js';
import WeeklyMealPackage from '../../../src/models/WeeklyMealPackage.js';
import ComboOffer from '../../../src/models/ComboOffer.js';
import VariantCapacityLimit from '../../../src/models/VariantCapacityLimit.js';
import CustomerAddressBook from '../../../src/models/CustomerAddressBook.js';
import DeliveryConfiguration from '../../../src/models/DeliveryConfiguration.js';
import AuditLog from '../../../src/models/AuditLog.js';
import Order, { OrderSequence } from '../../../src/models/Order.js';
import Fulfillment from '../../../src/models/Fulfillment.js';
import FulfillmentEvent from '../../../src/models/FulfillmentEvent.js';
import {
  FULFILLMENT_BSON_MAX_BYTES,
  ORDER_BSON_MAX_BYTES,
} from '../../../src/constants/order.constants.js';
import Payment from '../../../src/models/Payment.js';
import PaymentEvent from '../../../src/models/PaymentEvent.js';
import PaymentPolicy from '../../../src/models/PaymentPolicy.js';
import CodCollection from '../../../src/models/CodCollection.js';
import CheckoutConfirmation from '../../../src/models/CheckoutConfirmation.js';
import PurchaseSubmission from '../../../src/models/PurchaseSubmission.js';
import PurchaseEvent from '../../../src/models/PurchaseEvent.js';
import {
  Cancellation,
  CancellationConfirmation,
  CancellationEvent,
  FinancialAdjustment,
  RefundObligation,
} from '../../../src/models/Cancellation.js';
import CapacityAuthority from '../../../src/models/CapacityAuthority.js';
import CapacityAllocation from '../../../src/models/CapacityAllocation.js';
import { CapacityAllocationEvent } from '../../../src/models/CapacityAllocation.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import AuthRefreshToken from '../../../src/models/auth/AuthRefreshToken.js';
import User from '../../../src/models/User.js';
import { createAuthService } from '../../../src/modules/auth/auth.service.js';
import { createSchedulingAdminService } from '../../../src/modules/scheduling/schedulingAdmin.service.js';
import { createSchedulingPublicService } from '../../../src/modules/scheduling/schedulingPublic.service.js';
import { createWeeklyPackagesService } from '../../../src/modules/weeklyPackages/weeklyPackages.service.js';
import { createComboOffersService } from '../../../src/modules/combos/comboOffers.service.js';
import { createCartService } from '../../../src/modules/cart/cart.service.js';
import { createCheckoutService } from '../../../src/modules/orders/checkout.service.js';
import { createReservationExpiryRunner } from '../../../src/modules/orders/reservationExpiryRunner.js';
import { createFulfillmentLifecycleService } from '../../../src/modules/orders/fulfillmentLifecycle.service.js';
import { createFulfillmentOperationsService } from '../../../src/modules/orders/fulfillmentOperations.service.js';
import { createAdminFulfillmentsService } from '../../../src/modules/orders/adminFulfillments.service.js';
import { createCancellationService } from '../../../src/modules/orders/cancellation.service.js';
import { createCapacityLimitsService } from '../../../src/modules/combos/capacityLimits.service.js';
import { withCatalogTransaction } from '../../../src/utils/catalog/catalogTransactions.js';
import { authorizeLifecycleWrite } from '../../../src/modules/orders/lifecyclePersistence.js';
import { createCatalogPublicService } from '../../../src/modules/catalog/catalogPublic.service.js';
import { createCustomerAddressesService } from '../../../src/modules/addresses/customerAddresses.service.js';
import { createDeliveryService } from '../../../src/modules/delivery/delivery.service.js';
import { signAccessToken, createSessionCsrfToken } from '../../../src/utils/auth/authTokens.js';
import {
  createOfferingRevision,
  getProductCommercialSnapshots,
} from '../../../src/utils/catalog/commercialSnapshot.js';
import {
  addBusinessDays,
  businessDateTimeToUtc,
  getNextBusinessDate,
  getWeeklyPackageWeek,
} from '../../../src/utils/scheduling/businessTime.js';
import {
  getNextWeekendBusinessDates,
  getNextWeeklyBusinessFixture,
} from '../../fixtures/scheduling/cartBusinessDateFixtures.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  validateTestDatabaseTopology,
} from '../../fixtures/auth/testDatabase.js';

assertRequiredAuthDatabase();
const suite = process.env.AUTH_TEST_MONGODB_URI ? describe : describe.skip;
const configuration = createEnabledAuthConfiguration();
const origin = 'http://localhost:3000';
const testModels = [
  PurchaseSnapshotBucket,
  AuthSession,
  AuthRefreshToken,
  Cart,
  AuditLog,
  Category,
  ComboOffer,
  Ingredient,
  MenuSchedule,
  SpecialDay,
  Product,
  User,
  VariantCapacityLimit,
  WeeklyMealPackage,
  CustomerAddressBook,
  DeliveryConfiguration,
  Order,
  OrderSequence,
  Fulfillment,
  FulfillmentEvent,
  Payment,
  PaymentEvent,
  PaymentPolicy,
  CodCollection,
  CheckoutConfirmation,
  PurchaseSubmission,
  PurchaseEvent,
  Cancellation,
  CancellationConfirmation,
  CancellationEvent,
  FinancialAdjustment,
  RefundObligation,
  CapacityAuthority,
  CapacityAllocation,
  CapacityAllocationEvent,
];
const syntheticClockTtlIndexes = [
  { model: Cart, name: 'cart_inactivity_ttl' },
  { model: CheckoutConfirmation, name: 'checkout_confirmation_expiry_ttl' },
  { model: CancellationConfirmation, name: 'cancellation_confirmation_expiry_ttl' },
];
const removedSyntheticClockTtlIndexes = [];

async function assertGuardedTtlIndexManagement() {
  if (mongoose.connection.readyState !== 1 || mongoose.connection.name !== 'greenmince_auth_test')
    throw new Error('Synthetic-clock TTL index management requires the guarded test database.');
  const topology = await mongoose.connection.db.admin().command({ hello: 1 });
  validateTestDatabaseTopology(topology);
}

async function suspendSyntheticClockTtlIndexes() {
  await assertGuardedTtlIndexManagement();
  for (const { model, name } of syntheticClockTtlIndexes) {
    const index = (await model.collection.indexes()).find((row) => row.name === name);
    if (!index || index.expireAfterSeconds !== 0)
      throw new Error(`Expected guarded TTL index ${name} was not initialized.`);
    await model.collection.dropIndex(name);
    removedSyntheticClockTtlIndexes.push({
      model,
      key: index.key,
      options: {
        name,
        expireAfterSeconds: index.expireAfterSeconds,
        ...(index.partialFilterExpression
          ? { partialFilterExpression: index.partialFilterExpression }
          : {}),
      },
    });
  }
}

async function restoreSyntheticClockTtlIndexes() {
  if (removedSyntheticClockTtlIndexes.length === 0) return;
  await assertGuardedTtlIndexManagement();
  for (const { model, key, options } of removedSyntheticClockTtlIndexes)
    await model.collection.createIndex(key, options);
  removedSyntheticClockTtlIndexes.length = 0;
}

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

function modelWithOversizedCandidate(Model, expansionBytes) {
  const wrap = (target, args) => {
    const document = Reflect.construct(target, args, target);
    const toObject = document.toObject.bind(document);
    document.toObject = (options) => ({
      ...toObject(options),
      testOnlyCandidateExpansion: 'x'.repeat(expansionBytes),
    });
    return document;
  };
  return new Proxy(Model, {
    construct: wrap,
    get(target, property, receiver) {
      if (property === 'create')
        return async (input, options) => {
          const rows = Array.isArray(input) ? input : [input];
          const saved = [];
          for (const row of rows) saved.push(await new receiver(row).save(options));
          return Array.isArray(input) ? saved : saved[0];
        };
      return Reflect.get(target, property, receiver);
    },
  });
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
  let checkoutService;
  let injectedPurchaseStage;
  let deliveryServiceError;
  let distanceProviderCalls;
  let distanceProviderStatus;
  let distanceProviderClockAdvanceMs;
  let distanceProviderAdvanceOnCall;
  let beforePurchaseTransactionHook;
  let afterPurchaseAuthoritiesAcquiredHook;
  let beforeFinalizationTransactionHook;
  let beforePurchaseResolutionTransactionHook;
  let cartService;
  let cancellationFailureStage;
  let cancellationService;
  let afterCancellationReadHook;
  let cancellationTimingContext;
  let beforeEachDurationMs = 0;

  const setNextWeeklyBookingClock = () => {
    const week = getNextWeeklyBusinessFixture();
    clock = week.clock;
    return week;
  };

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

  function waitForMongoWrite() {
    const client = mongoose.connection.getClient();
    let cleanup;
    const promise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out waiting for a transactional MongoDB write.'));
      }, 15_000);
      timeout.unref?.();
      cleanup = () => {
        clearTimeout(timeout);
        client.off('commandStarted', onCommand);
      };
      const onCommand = (event) => {
        if (event.databaseName !== 'greenmince_auth_test') return;
        if (
          !['update', 'insert', 'delete', 'findAndModify', 'bulkWrite'].includes(event.commandName)
        )
          return;
        if (!event.command.lsid) return;
        cleanup();
        resolve(event);
      };
      client.on('commandStarted', onCommand);
    });
    promise.cancel = () => cleanup?.();
    return promise;
  }

  async function persistSyntheticProviderEvidence(rows) {
    await withCatalogTransaction(async (session) => {
      for (const row of rows) {
        const event = new PaymentEvent(row);
        authorizeLifecycleWrite(event, {
          model: 'PaymentEvent',
          operation: row.eventType,
          session,
        });
        await event.save({ session });
      }
    });
  }

  async function readyDailyReview(
    _paymentMethod = 'online',
    principal = customer,
    extraType = null,
    quantity = 1,
  ) {
    const client = request.agent(app).set('Cookie', `gm_customer_access=${principal.token}`);
    const dailyProduct = extraType === 'morning' ? breakfastProduct : products[0];
    const dailySlot = extraType === 'morning' ? 'morning' : 'noon';
    const dailyDeliveryDate = getNextBusinessDate(clock);
    const mutate = (method, path, etag) =>
      client[method](path)
        .set('Origin', origin)
        .set('X-CSRF-Token', principal.csrf)
        .set('If-Match', etag)
        .set('Idempotency-Key', randomUUID().replaceAll('-', ''));
    const empty = await client.get('/api/v1/users/me/cart');
    let selectedCartEtag = empty.headers.etag;
    if (extraType !== 'combo-only') {
      const availability = await publicScheduling.getAvailability({
        productId: String(dailyProduct.product._id),
        variantId: dailyProduct.variantId,
        deliveryDate: dailyDeliveryDate,
        slot: dailySlot,
      });
      const added = await mutate('post', '/api/v1/users/me/cart/daily', empty.headers.etag).send({
        productId: String(dailyProduct.product._id),
        variantId: dailyProduct.variantId,
        slot: dailySlot,
        quantity,
        commercialRevision: availability.commercialRevision,
      });
      expect(added.status).toBe(201);
      selectedCartEtag = added.headers.etag;
    }
    if (
      extraType === 'weekly' ||
      extraType === 'breakfast-weekly' ||
      extraType === 'weekly-combo'
    ) {
      const packageForWeek = extraType === 'breakfast-weekly' ? breakfastPackage : weeklyPackage;
      const selectionProduct = extraType === 'breakfast-weekly' ? breakfastProduct : products[0];
      const week = getWeeklyPackageWeek(clock, packageForWeek.mealPeriod);
      const selections = week.deliveryDates.map((deliveryDate) => ({
        deliveryDate,
        productId: String(selectionProduct.product._id),
        variantId: selectionProduct.variantId,
      }));
      const weeklyReview = await client
        .post('/api/v1/users/me/cart/weekly/review')
        .set('Origin', origin)
        .set('X-CSRF-Token', principal.csrf)
        .send({ packageId: packageForWeek.id, bookingSunday: week.bookingSunday, selections });
      const weekly = await mutate('post', '/api/v1/users/me/cart/weekly', selectedCartEtag).send({
        packageId: packageForWeek.id,
        bookingSunday: week.bookingSunday,
        selections: weeklyReview.body.data.reviewedSelections,
        packageRevision: weeklyReview.body.data.commercialRevision,
        quantity,
      });
      expect(weekly.status).toBe(201);
      selectedCartEtag = weekly.headers.etag;
    }
    if (extraType === 'combo' || extraType === 'combo-only' || extraType === 'weekly-combo') {
      const comboReview = await client
        .post('/api/v1/users/me/cart/combos/review')
        .set('Origin', origin)
        .set('X-CSRF-Token', principal.csrf)
        .send({ comboId: combo.id, slot: 'noon' });
      const comboAdded = await mutate(
        'post',
        '/api/v1/users/me/cart/combos',
        selectedCartEtag,
      ).send({
        comboId: combo.id,
        slot: 'noon',
        quantity,
        commercialRevision: comboReview.body.data.commercialRevision,
      });
      expect(comboAdded.status).toBe(201);
      selectedCartEtag = comboAdded.headers.etag;
    }
    const addressBook = await client.get('/api/v1/users/me/addresses');
    const address = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', principal.csrf)
      .set('If-Match', addressBook.headers.etag)
      .send({
        type: 'home',
        recipientName: 'Race recipient',
        recipientMobile: '+919876543210',
        houseBuilding: 'House 9',
        area: 'Central',
        city: 'Thiruvananthapuram',
        pinCode: '695004',
        state: 'Kerala',
        latitude: 8.5,
        longitude: 76.9,
      });
    expect(address.status).toBe(201);
    const selected = await mutate('put', '/api/v1/users/me/cart/address', selectedCartEtag).send({
      addressId: address.body.data.addresses[0].addressId,
    });
    expect(selected.status).toBe(200);
    const estimate = await mutate(
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      selected.headers.etag,
    ).send({});
    expect(estimate.status).toBe(200);
    const acknowledged = await mutate(
      'post',
      '/api/v1/users/me/cart/delivery-acknowledgment',
      estimate.headers.etag,
    ).send({ revision: estimate.body.data.delivery.currentReviewRevision });
    expect(acknowledged.status).toBe(200);
    const review = await client
      .post('/api/v1/users/me/checkout/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', principal.csrf)
      .set('If-Match', acknowledged.headers.etag)
      .send({});
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    expect(review.body.data.state, JSON.stringify(review.body.data.blockingIssues)).toBe(
      'ready_for_confirmation',
    );
    return {
      client,
      merchandiseSubtotalPaise: review.body.data.financial.merchandiseSubtotalPaise,
      confirmation: {
        confirmationId: review.body.data.confirmation.confirmationId,
        confirmationToken: review.body.data.confirmation.token,
      },
    };
  }

  async function acceptPurchase(
    paymentMethod,
    offering = null,
    principal = customer,
    quantity = 1,
  ) {
    const policy = await PaymentPolicy.findById('primary').lean();
    if (!policy?.onlineEnabled)
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: policy?.__v ?? 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
    const { confirmation } = await readyDailyReview('online', principal, offering, quantity);
    const submitted = await checkoutService.submit(
      principal.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: submitted.orderId }).lean();
    const capturedAt = new Date(clock.getTime() + 1000);
    const verifiedAt = new Date(clock.getTime() + 2000);
    clock = verifiedAt;
    const finalized = await checkoutService.finalizeOnline(submitted.orderId, payment.paymentId, {
      verified: true,
      amountPaise: payment.amountPaise,
      currency: 'INR',
      capturedAt,
      verifiedAt,
      referenceDigest: randomBytes(32).toString('hex'),
    });
    return {
      ...submitted,
      ...finalized,
      order: await Order.findOne({ orderId: submitted.orderId }).lean(),
    };
  }

  async function progressFulfillmentToOutForDelivery(fulfillmentId) {
    for (const status of ['preparing', 'prepared', 'packed', 'out_for_delivery']) {
      const current = await Fulfillment.findOne({ fulfillmentId }).lean();
      const response = await adminCall(
        'patch',
        `/api/v1/admin/fulfillments/${fulfillmentId}/status`,
      ).send({ operationId: randomUUID(), expectedVersion: current.__v, status });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
    }
    return Fulfillment.findOne({ fulfillmentId }).lean();
  }

  beforeAll(async () => {
    await connectTestDatabase(undefined, { monitorCommands: true });
    await clearTestDatabase();
    await Promise.all(testModels.map((model) => model.init()));
    await suspendSyntheticClockTtlIndexes();
  });

  beforeEach(async () => {
    const beforeEachStartedAt = performance.now();
    cancellationTimingContext = null;
    await clearTestDatabase({ preserveIndexes: true });
    injectedPurchaseStage = null;
    beforePurchaseTransactionHook = async () => {};
    afterPurchaseAuthoritiesAcquiredHook = async () => {};
    beforeFinalizationTransactionHook = async () => {};
    beforePurchaseResolutionTransactionHook = async () => {};
    cancellationFailureStage = null;
    afterCancellationReadHook = async () => {};
    clock = new Date('2026-12-20T09:30:00.000Z'); // Sunday 15:00 Asia/Kolkata.
    distanceProviderCalls = 0;
    distanceProviderStatus = 'ok';
    distanceProviderClockAdvanceMs = 0;
    distanceProviderAdvanceOnCall = 0;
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
          if (
            distanceProviderClockAdvanceMs &&
            distanceProviderCalls === distanceProviderAdvanceOnCall
          ) {
            clock = new Date(clock.getTime() + distanceProviderClockAdvanceMs);
            distanceProviderClockAdvanceMs = 0;
          }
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
    cartService = createCartService({
      schedulingService: publicScheduling,
      weeklyPackagesService: weeklyService,
      comboOffersService: comboService,
      addressesService,
      deliveryService,
      clock: () => clock,
    });
    checkoutService = createCheckoutService({
      cartService,
      deliveryService,
      clock: () => clock,
      onlineProviderReady: true,
      failureInjector: async (stage) => {
        if (stage === injectedPurchaseStage)
          throw new Error(`Injected checkout failure at ${stage}`);
      },
      beforePurchaseTransaction: (...args) => beforePurchaseTransactionHook(...args),
      afterPurchaseAuthoritiesAcquired: (...args) => afterPurchaseAuthoritiesAcquiredHook(...args),
      beforeFinalizationTransaction: (...args) => beforeFinalizationTransactionHook(...args),
      beforePurchaseResolutionTransaction: (...args) =>
        beforePurchaseResolutionTransactionHook(...args),
      financialConfiguration: () => ({
        taxTreatment: 'configured',
        taxConfigurationVersion: 'synthetic-test-v1',
      }),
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
    cancellationService = createCancellationService({
      clock: () => clock,
      afterCancellationRead: async (...args) => {
        if (cancellationTimingContext)
          cancellationTimingContext.events.push({
            stage: 'after_order_read',
            elapsedMs: performance.now() - cancellationTimingContext.startedAt,
          });
        return afterCancellationReadHook(...args);
      },
      failureInjector: async (stage) => {
        if (cancellationTimingContext)
          cancellationTimingContext.events.push({
            stage,
            elapsedMs: performance.now() - cancellationTimingContext.startedAt,
          });
        if (stage === cancellationFailureStage)
          throw new Error(`Injected cancellation failure at ${stage}`);
      },
    });
    app = createApp({
      configuration,
      cartService,
      addressService: addressesService,
      deliveryService,
      checkoutService,
      cancellationService,
      databaseConnected: () => true,
      startupReady: () => true,
      apiRateLimiter: (_req, _res, next) => next(),
    });
    beforeEachDurationMs = performance.now() - beforeEachStartedAt;
  });

  afterAll(async () => {
    const cleanupStartedAt = performance.now();
    try {
      if (mongoose.connection.readyState === 1) await clearTestDatabase();
    } finally {
      try {
        await restoreSyntheticClockTtlIndexes();
      } finally {
        await disconnectTestDatabase();
      }
    }
    if (cancellationTimingContext)
      console.info(
        '[cancellation-four-date-cleanup]',
        JSON.stringify({ elapsedMs: performance.now() - cleanupStartedAt }),
      );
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
  }, 60_000);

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
  }, 60_000);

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

  it('rejects legacy COD checkout input without creating purchase effects', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const client = request.agent(app).set('Cookie', `gm_customer_access=${customer.token}`);
    const cart = await client.get('/api/v1/users/me/cart');
    const before = {
      orders: await Order.countDocuments(),
      payments: await Payment.countDocuments(),
      allocations: await CapacityAllocation.countDocuments(),
      paymentEvents: await PaymentEvent.countDocuments(),
      purchaseEvents: await PurchaseEvent.countDocuments(),
    };
    const rejected = await client
      .post('/api/v1/users/me/checkout/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', cart.headers.etag)
      .send({ paymentMethod: 'cod' });
    expect(rejected.status).toBe(400);
    const collectionRoute = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${randomUUID()}/collections`,
    ).send({});
    const correctionRoute = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${randomUUID()}/collections/corrections`,
    ).send({});
    expect(collectionRoute.status).toBe(404);
    expect(correctionRoute.status).toBe(404);
    expect(await Order.countDocuments()).toBe(before.orders);
    expect(await Payment.countDocuments()).toBe(before.payments);
    expect(await CapacityAllocation.countDocuments()).toBe(before.allocations);
    expect(await PaymentEvent.countDocuments()).toBe(before.paymentEvents);
    expect(await PurchaseEvent.countDocuments()).toBe(before.purchaseEvents);
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean())?.purchaseProtection ?? null,
    ).toBeNull();
    const legacyPolicy = await PaymentPolicy.findById('primary').lean();
    await PaymentPolicy.collection.updateOne(
      { _id: 'primary' },
      { $set: { codEnabled: true, codMaximumPaise: 25_000 } },
    );
    const policyResponse = await adminCall('get', '/api/v1/admin/payment-policy');
    expect(policyResponse.status).toBe(200);
    expect(policyResponse.body.data).not.toHaveProperty('codEnabled');
    expect(policyResponse.body.data).not.toHaveProperty('codMaximumPaise');
    const obsoletePolicyUpdate = await adminCall('put', '/api/v1/admin/payment-policy').send({
      expectedVersion: policyResponse.body.data.version,
      onlineEnabled: true,
      codEnabled: true,
      codMaximumPaise: 25_000,
    });
    expect(obsoletePolicyUpdate.status).toBe(400);
    expect((await PaymentPolicy.findById('primary').lean()).onlineEnabled).toBe(
      legacyPolicy.onlineEnabled,
    );
    const onlineReview = await readyDailyReview('online');
    expect(onlineReview.confirmation.confirmationId).toBeDefined();
  });

  it('rejects historical COD confirmation use while preserving synthetic legacy receipt history', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const staleReview = await readyDailyReview('online');
    await CheckoutConfirmation.collection.updateOne(
      { confirmationId: staleReview.confirmation.confirmationId },
      { $set: { paymentMethod: 'cod' } },
    );
    const beforeStaleSubmission = {
      orders: await Order.countDocuments(),
      payments: await Payment.countDocuments(),
      allocations: await CapacityAllocation.countDocuments(),
    };
    await expect(
      checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        staleReview.confirmation,
      ),
    ).rejects.toMatchObject({ code: 'ONLINE_PAYMENT_REQUIRED' });
    expect(await Order.countDocuments()).toBe(beforeStaleSubmission.orders);
    expect(await Payment.countDocuments()).toBe(beforeStaleSubmission.payments);
    expect(await CapacityAllocation.countDocuments()).toBe(beforeStaleSubmission.allocations);
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection,
    ).toBeNull();

    const accepted = await acceptPurchase('online');
    const order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const payment = await Payment.findOne({ orderId: accepted.orderId }).lean();
    const fulfillment = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const expectedPaise = 2500;
    await Order.collection.updateOne(
      { orderId: order.orderId },
      {
        $set: {
          paymentMethod: 'cod',
          paymentState: 'cod_due',
          'termsSnapshot.financial.fulfillmentAllocations.0.codDuePaise': expectedPaise,
        },
      },
    );
    await Payment.collection.updateOne(
      { paymentId: payment.paymentId },
      {
        $set: {
          method: 'cod',
          status: 'cod_due',
          capturedAt: null,
          verifiedAt: null,
          verifiedAmountPaise: null,
          verifiedCurrency: null,
          verificationEvidenceDigest: null,
        },
      },
    );
    await Fulfillment.collection.updateOne(
      { fulfillmentId: fulfillment.fulfillmentId },
      { $set: { 'financialAllocation.codDuePaise': expectedPaise } },
    );
    const collectionId = randomUUID();
    const occurredAt = new Date(clock);
    await CodCollection.collection.insertMany([
      {
        operationId: randomUUID(),
        operationDigest: 'a'.repeat(64),
        collectionId,
        collectionVersion: 1,
        eventType: 'collection_recorded',
        orderId: order.orderId,
        fulfillmentId: fulfillment.fulfillmentId,
        paymentId: payment.paymentId,
        actorId: admin.user._id,
        actorRole: 'admin',
        channel: 'cash',
        reference: 'legacy-cash-receipt',
        expectedPaise,
        amountPaise: 500,
        discrepancy: 'undercollection',
        expectedFulfillmentVersion: fulfillment.__v,
        resultingFulfillmentVersion: fulfillment.__v,
        financialRevision: 0,
        occurredAt,
        recordedAt: occurredAt,
      },
      {
        operationId: randomUUID(),
        operationDigest: 'b'.repeat(64),
        collectionId,
        collectionVersion: 2,
        eventType: 'collection_corrected',
        orderId: order.orderId,
        fulfillmentId: fulfillment.fulfillmentId,
        paymentId: payment.paymentId,
        actorId: admin.user._id,
        actorRole: 'admin',
        reference: 'legacy-cash-receipt',
        expectedPaise,
        previousAmountPaise: 500,
        correctedAmountPaise: 700,
        discrepancy: 'undercollection',
        correctionReason: 'legacy_correction',
        note: 'Preserved historical correction record.',
        expectedFulfillmentVersion: fulfillment.__v,
        resultingFulfillmentVersion: fulfillment.__v,
        financialRevision: 0,
        occurredAt: new Date(occurredAt.getTime() + 1000),
        recordedAt: new Date(occurredAt.getTime() + 1000),
      },
    ]);
    const historyBefore = await CodCollection.collection
      .find({ orderId: order.orderId })
      .sort({ collectionVersion: 1 })
      .toArray();
    const orderBefore = await Order.collection.findOne({ orderId: order.orderId });
    const paymentBefore = await Payment.collection.findOne({ paymentId: payment.paymentId });
    const historyResponse = await agent().get(`/api/v1/users/me/purchases/${order.orderId}`);
    expect(historyResponse.status).toBe(200);
    expect(historyResponse.body.data.cancellation).toMatchObject({
      codOutstandingPaise: 1800,
      collections: [
        {
          fulfillmentId: fulfillment.fulfillmentId,
          expectedPaise,
          collectedPaise: 700,
          outstandingPaise: 1800,
          overcollectionPaise: 0,
        },
      ],
    });
    expect(
      await CodCollection.collection
        .find({ orderId: order.orderId })
        .sort({ collectionVersion: 1 })
        .toArray(),
    ).toEqual(historyBefore);
    expect(await Order.collection.findOne({ orderId: order.orderId })).toEqual(orderBefore);
    expect(await Payment.collection.findOne({ paymentId: payment.paymentId })).toEqual(
      paymentBefore,
    );
    await expect(
      CodCollection.updateOne({ collectionId }, { $set: { amountPaise: 900 } }),
    ).rejects.toThrow(/append-only/u);
    await expect(
      CodCollection.create({
        operationId: randomUUID(),
        operationDigest: 'c'.repeat(64),
        collectionId: randomUUID(),
        collectionVersion: 1,
        eventType: 'collection_recorded',
        orderId: order.orderId,
        fulfillmentId: fulfillment.fulfillmentId,
        paymentId: payment.paymentId,
        actorId: admin.user._id,
        actorRole: 'admin',
        channel: 'cash',
        reference: 'unauthorized-new-receipt',
        expectedPaise,
        amountPaise: 100,
        discrepancy: 'undercollection',
        expectedFulfillmentVersion: fulfillment.__v,
        resultingFulfillmentVersion: fulfillment.__v,
        financialRevision: 0,
        occurredAt,
        recordedAt: occurredAt,
      }),
    ).rejects.toThrow(/CodCollection lifecycle changes require an authorized domain transaction/u);
  }, 60_000);

  it('records delivery failure, permits explicit safe same-fulfillment retry, and closes unresolved delivery', async () => {
    const accepted = await acceptPurchase('online');
    const original = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const status = async (next) => {
      const current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
      return adminCall('patch', `/api/v1/admin/fulfillments/${original.fulfillmentId}/status`).send(
        { operationId: randomUUID(), expectedVersion: current.__v, status: next },
      );
    };
    for (const next of ['preparing', 'prepared', 'packed', 'out_for_delivery'])
      expect((await status(next)).status).toBe(200);
    let current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const failRequest = {
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'customer_unavailable',
      customerSafeReason: 'Delivery could not be completed.',
      note: 'Recipient was not available at the delivery location.',
    };
    const failed = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-failures`,
    ).send(failRequest);
    expect(failed.status).toBe(200);
    expect(failed.body.data.parentOrderStatus).toBe('in_progress');
    const failureReplay = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-failures`,
    ).send(failRequest);
    expect(failureReplay.status).toBe(200);
    expect(failureReplay.body.data.idempotent).toBe(true);
    current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const retried = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-retries`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'food_safe_same_fulfillment',
      safeToRetry: true,
      note: 'Operations confirmed this prepared food remains suitable for same-day retry.',
    });
    expect(retried.status).toBe(200);
    expect(
      await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean(),
    ).toMatchObject({
      status: 'out_for_delivery',
      fulfillmentId: original.fulfillmentId,
      deliveryDate: original.deliveryDate,
      address: original.address,
      productionCommittedAt: expect.any(Date),
    });
    current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const failedAgain = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-failures`,
    ).send({ ...failRequest, operationId: randomUUID(), expectedVersion: current.__v });
    expect(failedAgain.status).toBe(200);
    current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const closed = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/closure`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'customer_unavailable',
      responsibility: 'customer_related',
      note: 'Delivery operations exhausted the permitted attempt for this date.',
    });
    expect(closed.status).toBe(200);
    expect(
      await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean(),
    ).toMatchObject({ status: 'closed_unfulfilled' });
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'closed_unfulfilled',
    });
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: original.fulfillmentId,
        eventType: 'delivery_failure',
      }),
    ).toBe(2);
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: original.fulfillmentId,
        eventType: 'delivery_retry',
      }),
    ).toBe(1);
    expect(
      await CapacityAuthority.findOne({ productId: original.items[0].productId }).lean(),
    ).toMatchObject({ consumedQuantity: 1, committedQuantity: 1 });
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const resolutionRequest = {
      operationId: randomUUID(),
      expectedVersion: current.__v,
      treatment: 'none',
      reasonCode: 'customer_related',
      note: 'Administrator reviewed the customer-related unsuccessful attempt.',
    };
    const resolution = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/financial-resolutions`,
    ).send(resolutionRequest);
    expect(resolution.status, JSON.stringify(resolution.body)).toBe(200);
    expect(resolution.body.data).toMatchObject({
      financialTreatment: 'no_adjustment',
      adjustmentPaise: 0,
    });
    const resolutionReplay = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/financial-resolutions`,
    ).send(resolutionRequest);
    expect(resolutionReplay.body.data.idempotent).toBe(true);
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: original.fulfillmentId,
        eventType: 'delivery_financial_resolution',
      }),
    ).toBe(1);
  }, 90_000);

  it('atomically refunds the original remaining online allocation for Greenmince-caused closure', async () => {
    const accepted = await acceptPurchase('online');
    const original = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    for (const status of ['preparing', 'prepared', 'packed', 'out_for_delivery']) {
      const current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
      const response = await adminCall(
        'patch',
        `/api/v1/admin/fulfillments/${original.fulfillmentId}/status`,
      ).send({ operationId: randomUUID(), expectedVersion: current.__v, status });
      expect(response.status).toBe(200);
    }
    let current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const failed = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-failures`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'business_unable_to_deliver',
      customerSafeReason: 'We could not complete this delivery.',
      note: 'Food quality issue made delivery unsafe.',
    });
    expect(failed.status).toBe(200);
    current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const closure = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/closure`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'business_unable_to_deliver',
      responsibility: 'greenmince',
      note: 'Food quality issue made delivery unsafe.',
    });
    expect(closure.status, JSON.stringify(closure.body)).toBe(200);
    const expectedRefund =
      original.financialAllocation.merchandisePaise + original.financialAllocation.deliveryFeePaise;
    expect(closure.body.data).toMatchObject({
      resultingStatus: 'closed_unfulfilled',
      financialTreatment: 'full_refund',
      adjustmentPaise: expectedRefund,
      refundObligation: { status: 'pending_execution', amountPaise: expectedRefund },
    });
    expect(
      await FinancialAdjustment.findOne({
        deliveryEventId: closure.body.data.event.operationId,
      }).lean(),
    ).toMatchObject({
      merchandiseReductionPaise: original.financialAllocation.merchandisePaise,
      deliveryFeeReductionPaise: original.financialAllocation.deliveryFeePaise,
      payableReductionPaise: expectedRefund,
    });
    expect(
      await RefundObligation.findOne({
        deliveryEventId: closure.body.data.event.operationId,
      }).lean(),
    ).toMatchObject({
      source: 'delivery_closure',
      status: 'pending_execution',
      amountPaise: expectedRefund,
    });
    expect(await Payment.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'captured',
      verifiedAmountPaise: accepted.order.termsSnapshot.financial.totalPaise,
    });
    expect(
      await CapacityAuthority.findOne({ productId: original.items[0].productId }).lean(),
    ).toMatchObject({
      consumedQuantity: 1,
      committedQuantity: 1,
    });
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'closed_unfulfilled',
      termsSnapshot: accepted.order.termsSnapshot,
    });
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(1);
  }, 90_000);

  it('serializes delivery failure against explicit prepaid delivery completion', async () => {
    const accepted = await acceptPurchase('online');
    const original = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const ready = await progressFulfillmentToOutForDelivery(original.fulfillmentId);
    const failure = {
      operationId: randomUUID(),
      expectedVersion: ready.__v,
      reasonCode: 'business_unable_to_deliver',
      customerSafeReason: 'We could not complete this delivery.',
      note: 'A dispatch issue prevented handover.',
    };
    const delivered = {
      operationId: randomUUID(),
      expectedVersion: ready.__v,
      status: 'delivered',
    };
    const outcomes = await Promise.all([
      adminCall(
        'post',
        `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-failures`,
      ).send(failure),
      adminCall('patch', `/api/v1/admin/fulfillments/${original.fulfillmentId}/status`).send(
        delivered,
      ),
    ]);
    expect(outcomes.filter((result) => result.status === 200)).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === 409)).toHaveLength(1);
    const persisted = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    expect(['delivered', 'delivery_failed']).toContain(persisted.status);
    expect(persisted.__v).toBe(ready.__v + 1);
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: original.fulfillmentId,
        eventType: 'delivery_failure',
      }),
    ).toBe(persisted.status === 'delivery_failed' ? 1 : 0);
    const parent = await Order.findOne({ orderId: accepted.orderId }).lean();
    expect(parent.status).toBe(persisted.status === 'delivered' ? 'completed' : 'in_progress');
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    const allocation = await CapacityAllocation.findOne({
      orderId: accepted.orderId,
      fulfillmentSources: { $elemMatch: { fulfillmentId: original.fulfillmentId } },
    }).lean();
    expect(allocation.consumedQuantity).toBe(allocation.demandQuantity);
    expect(allocation.releasedQuantity).toBe(0);
  }, 60_000);

  it('serializes safe retry against permanent closure without terminal reactivation', async () => {
    const accepted = await acceptPurchase('online');
    const original = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    let current = await progressFulfillmentToOutForDelivery(original.fulfillmentId);
    const failure = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-failures`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'customer_unavailable',
      customerSafeReason: 'We could not complete this delivery.',
      note: 'Customer was unavailable at the delivery location.',
    });
    expect(failure.status, JSON.stringify(failure.body)).toBe(200);
    current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const retry = adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-retries`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'food_safe_same_fulfillment',
      safeToRetry: true,
      note: 'Operations confirmed the same prepared food remains safe to deliver.',
    });
    const closure = adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/closure`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'customer_unavailable',
      responsibility: 'customer_related',
      note: 'Delivery cannot be completed after the approved customer contact attempts.',
    });
    const outcomes = await Promise.all([retry, closure]);
    expect(outcomes.filter((result) => result.status === 200)).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === 409)).toHaveLength(1);
    const persisted = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    expect(['out_for_delivery', 'closed_unfulfilled']).toContain(persisted.status);
    expect(persisted.__v).toBe(current.__v + 1);
    expect(persisted.deliveryDate).toBe(original.deliveryDate);
    expect(persisted.addressSnapshot).toEqual(original.addressSnapshot);
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: original.fulfillmentId,
        eventType: 'delivery_retry',
      }),
    ).toBe(persisted.status === 'out_for_delivery' ? 1 : 0);
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: original.fulfillmentId,
        eventType: 'delivery_closure',
      }),
    ).toBe(persisted.status === 'closed_unfulfilled' ? 1 : 0);
    const allocations = await CapacityAllocation.find({ orderId: accepted.orderId }).lean();
    expect(allocations.every((allocation) => allocation.releasedQuantity === 0)).toBe(true);
    expect(
      allocations.every((allocation) => allocation.consumedQuantity === allocation.demandQuantity),
    ).toBe(true);
  }, 60_000);

  it('requires explicit audited resolution for customer-related closure and rejects unsupported partial allocation', async () => {
    const accepted = await acceptPurchase('online');
    const original = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    let current = await progressFulfillmentToOutForDelivery(original.fulfillmentId);
    const failure = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-failures`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'customer_unavailable',
      customerSafeReason: 'We could not reach you to complete delivery.',
      note: 'The customer could not be reached after the approved attempts.',
    });
    expect(failure.status, JSON.stringify(failure.body)).toBe(200);
    current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const closure = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/closure`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      reasonCode: 'customer_unavailable',
      responsibility: 'customer_related',
      note: 'Customer-related delivery failure requires financial review.',
    });
    expect(closure.status, JSON.stringify(closure.body)).toBe(200);
    expect(closure.body.data).toMatchObject({
      resultingStatus: 'closed_unfulfilled',
      financialReconciliation: 'pending_review',
      financialTreatment: 'pending_review',
      adjustmentPaise: 0,
    });
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);

    current = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const unsupportedPartial = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/financial-resolutions`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: current.__v,
      treatment: 'partial',
      amountPaise: 1,
      reasonCode: 'uncertain_review',
      note: 'Requested partial treatment cannot be safely allocated.',
    });
    expect(unsupportedPartial.status).toBe(409);
    expect(unsupportedPartial.body.code).toBe('DELIVERY_PARTIAL_ADJUSTMENT_UNSUPPORTED');
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);

    const resolutionRequest = {
      operationId: randomUUID(),
      expectedVersion: current.__v,
      treatment: 'full',
      reasonCode: 'customer_related',
      note: 'Authorized full adjustment after individual financial review.',
    };
    const resolved = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/financial-resolutions`,
    ).send(resolutionRequest);
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    const expected =
      original.financialAllocation.merchandisePaise + original.financialAllocation.deliveryFeePaise;
    expect(resolved.body.data).toMatchObject({
      financialTreatment: 'full_refund',
      adjustmentPaise: expected,
      refundObligation: { status: 'pending_execution', amountPaise: expected },
    });
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    const replay = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/financial-resolutions`,
    ).send(resolutionRequest);
    expect(replay.status).toBe(200);
    expect(replay.body.data.idempotent).toBe(true);
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: original.fulfillmentId,
        eventType: 'delivery_financial_resolution',
      }),
    ).toBe(1);
    expect((await Order.findOne({ orderId: accepted.orderId }).lean()).termsSnapshot).toEqual(
      accepted.order.termsSnapshot,
    );
  }, 60_000);

  it('serializes concurrent competing financial resolutions for one closed fulfillment', async () => {
    const accepted = await acceptPurchase('online');
    const original = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const ready = await progressFulfillmentToOutForDelivery(original.fulfillmentId);
    const failure = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/delivery-failures`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: ready.__v,
      reasonCode: 'customer_unavailable',
      customerSafeReason: 'We could not reach you to complete delivery.',
      note: 'The customer could not be reached after the approved attempts.',
    });
    expect(failure.status, JSON.stringify(failure.body)).toBe(200);
    const failed = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const closure = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/closure`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: failed.__v,
      reasonCode: 'customer_unavailable',
      responsibility: 'customer_related',
      note: 'Customer-related delivery failure requires financial review.',
    });
    expect(closure.status, JSON.stringify(closure.body)).toBe(200);
    const closed = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const competing = [
      {
        operationId: randomUUID(),
        expectedVersion: closed.__v,
        treatment: 'full',
        reasonCode: 'customer_related',
        note: 'Full adjustment approved after review.',
      },
      {
        operationId: randomUUID(),
        expectedVersion: closed.__v,
        treatment: 'none',
        reasonCode: 'customer_related',
        note: 'No additional adjustment approved after review.',
      },
    ];
    const responses = await Promise.all(
      competing.map((body) =>
        adminCall(
          'post',
          `/api/v1/admin/fulfillments/${original.fulfillmentId}/financial-resolutions`,
        ).send(body),
      ),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);

    const resolution = await FulfillmentEvent.findOne({
      fulfillmentId: original.fulfillmentId,
      eventType: 'delivery_financial_resolution',
    }).lean();
    expect(resolution).toBeTruthy();
    expect(resolution.expectedVersion).toBe(closed.__v);
    expect(resolution.resultingVersion).toBe(closed.__v + 1);
    const winner = competing.find((item) => item.operationId === resolution.operationId);
    expect(winner).toBeTruthy();
    const expectedAmount =
      original.financialAllocation.merchandisePaise + original.financialAllocation.deliveryFeePaise;
    const adjustments = await FinancialAdjustment.find({ orderId: accepted.orderId }).lean();
    const refunds = await RefundObligation.find({ orderId: accepted.orderId }).lean();
    if (winner.treatment === 'full') {
      expect(adjustments).toHaveLength(1);
      expect(adjustments[0].payableReductionPaise).toBe(expectedAmount);
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({
        amountPaise: expectedAmount,
        status: 'pending_execution',
      });
    } else {
      expect(adjustments).toHaveLength(0);
      expect(refunds).toHaveLength(0);
    }
    const replay = await adminCall(
      'post',
      `/api/v1/admin/fulfillments/${original.fulfillmentId}/financial-resolutions`,
    ).send(winner);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.data.idempotent).toBe(true);
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: original.fulfillmentId,
        eventType: 'delivery_financial_resolution',
      }),
    ).toBe(1);
    expect(
      await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean(),
    ).toMatchObject({
      status: 'closed_unfulfilled',
      __v: closed.__v + 1,
    });
    expect((await Order.findOne({ orderId: accepted.orderId }).lean()).termsSnapshot).toEqual(
      accepted.order.termsSnapshot,
    );
  }, 60_000);

  it('atomically rolls back delivery event, adjustment and refund writes before safe retry', async () => {
    const accepted = await acceptPurchase('online');
    const original = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const ready = await progressFulfillmentToOutForDelivery(original.fulfillmentId);
    const failureInput = {
      fulfillmentId: original.fulfillmentId,
      operationId: randomUUID(),
      expectedVersion: ready.__v,
      reasonCode: 'business_unable_to_deliver',
      customerSafeReason: 'We could not complete this delivery.',
      note: 'A dispatch issue prevented handover.',
    };
    const failingOperations = createFulfillmentOperationsService({
      failureInjector: async (stage) => {
        if (stage === 'after_delivery_event') throw new Error('Injected delivery event failure.');
      },
    });
    await expect(
      failingOperations.recordDeliveryFailure(failureInput, admin.user._id),
    ).rejects.toThrow('Injected delivery event failure.');
    expect(
      await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean(),
    ).toMatchObject({
      status: 'out_for_delivery',
      __v: ready.__v,
    });
    expect(
      await FulfillmentEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'delivery_failure',
      }),
    ).toBe(0);
    const operations = createFulfillmentOperationsService();
    await operations.recordDeliveryFailure(failureInput, admin.user._id);
    const failed = await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean();
    const closureInput = {
      fulfillmentId: original.fulfillmentId,
      operationId: randomUUID(),
      expectedVersion: failed.__v,
      reasonCode: 'business_unable_to_deliver',
      responsibility: 'greenmince',
      note: 'Food quality prevented safe handover.',
    };
    for (const stopAfter of [
      'after_delivery_financial_adjustment',
      'after_delivery_refund_obligation',
      'after_delivery_parent',
    ]) {
      const failingClosure = createFulfillmentOperationsService({
        failureInjector: async (stage) => {
          if (stage === stopAfter) throw new Error(stopAfter);
        },
      });
      await expect(failingClosure.closeDelivery(closureInput, admin.user._id)).rejects.toThrow(
        stopAfter,
      );
      expect(
        await Fulfillment.findOne({ fulfillmentId: original.fulfillmentId }).lean(),
      ).toMatchObject({
        status: 'delivery_failed',
        __v: failed.__v,
      });
      expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
        status: 'in_progress',
        financialRevision: 0,
      });
      expect(
        await FulfillmentEvent.countDocuments({
          orderId: accepted.orderId,
          eventType: 'delivery_closure',
        }),
      ).toBe(0);
      expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    }
    const retried = await operations.closeDelivery(closureInput, admin.user._id);
    expect(retried).toMatchObject({
      resultingStatus: 'closed_unfulfilled',
      financialTreatment: 'full_refund',
      refundObligation: { status: 'pending_execution' },
    });
    expect(
      await FulfillmentEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'delivery_failure',
      }),
    ).toBe(1);
    expect(
      await FulfillmentEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'delivery_closure',
      }),
    ).toBe(1);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    for (const [Model, idField] of [
      [FinancialAdjustment, 'adjustmentId'],
      [RefundObligation, 'obligationId'],
      [FulfillmentEvent, 'operationId'],
    ]) {
      const record = await Model.findOne({
        orderId: accepted.orderId,
        ...(Model === FulfillmentEvent ? { eventType: 'delivery_closure' } : {}),
      });
      const identity = { _id: record._id };
      const stored = await Model.findOne(identity).lean();
      await expect(record.save()).rejects.toThrow(/append-only|immutable/u);
      await expect(Model.updateOne(identity, { $set: { orderId: randomUUID() } })).rejects.toThrow(
        /append-only/u,
      );
      await expect(Model.replaceOne(identity, stored)).rejects.toThrow(/append-only/u);
      await expect(Model.bulkWrite([{ deleteOne: { filter: identity } }])).rejects.toThrow(
        /append-only/u,
      );
      await expect(Model.deleteOne(identity)).rejects.toThrow(/append-only/u);
      const copy = {
        ...stored,
        _id: new mongoose.Types.ObjectId(),
        operationId: randomUUID(),
        [idField]: randomUUID(),
      };
      if (Model !== FulfillmentEvent) copy.deliveryEventId = randomUUID();
      await expect(Model.insertMany([copy])).rejects.toThrow(/authorized domain/u);
      expect(await Model.findById(record._id).lean()).toEqual(stored);
    }
  }, 60_000);

  it('enforces administrator CSRF, origin and durable persistence on delivery-detail corrections', async () => {
    const accepted = await acceptPurchase('online');
    const fulfillment = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    expect(fulfillment.status).toBe('scheduled');
    const path = `/api/v1/admin/fulfillments/${fulfillment.fulfillmentId}/delivery-details`;
    const body = {
      operationId: randomUUID(),
      expectedVersion: fulfillment.__v,
      reasonCode: 'customer_contact_update',
      note: 'Customer confirmed updated recipient contact',
      recipientName: 'Verified Alternate Recipient',
    };
    const authCookie = `gm_admin_access=${admin.token}`;
    for (const { requestOrigin, csrf } of [
      { requestOrigin: origin },
      { requestOrigin: origin, csrf: 'invalid' },
      { requestOrigin: 'https://attacker.invalid', csrf: admin.csrf },
    ]) {
      let call = request(app).patch(path).set('Cookie', authCookie).set('Origin', requestOrigin);
      if (csrf) call = call.set('X-CSRF-Token', csrf);
      const response = await call.send({ ...body, operationId: randomUUID() });
      expect(response.status).toBe(403);
      if (requestOrigin === origin)
        expect(response.headers['cache-control']).toBe('private, no-store');
    }
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillment.fulfillmentId }).lean(),
    ).toMatchObject({
      __v: fulfillment.__v,
      status: 'scheduled',
    });
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: fulfillment.fulfillmentId,
        eventType: 'delivery_details_corrected',
      }),
    ).toBe(0);
    expect(
      await AuditLog.countDocuments({
        targetId: fulfillment.fulfillmentId,
        eventName: 'order.fulfillment.delivery_details_corrected',
      }),
    ).toBe(0);

    const response = await adminCall('patch', path).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillment.fulfillmentId }).lean(),
    ).toMatchObject({
      __v: fulfillment.__v + 1,
      address: { recipientName: fulfillment.address.recipientName },
      effectiveDeliveryDetails: { recipientName: 'Verified Alternate Recipient' },
    });
    expect(await FulfillmentEvent.countDocuments({ operationId: body.operationId })).toBe(1);
    expect(
      await AuditLog.countDocuments({
        targetId: fulfillment.fulfillmentId,
        eventName: 'order.fulfillment.delivery_details_corrected',
      }),
    ).toBe(1);
  }, 60_000);

  it('serializes delivery correction against purchase cancellation without losing attribution', async () => {
    const accepted = await acceptPurchase('online');
    const order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const fulfillment = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const line = order.termsSnapshot.lines[0];
    const preview = await cancellationService.preview(
      {
        orderId: order.orderId,
        expectedOrderVersion: order.__v,
        reasonCode: 'business_unable_to_fulfil',
        note: 'Approved cancellation for an unavailable item.',
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      admin.user._id,
      'admin',
    );
    expect(preview.confirmation).toBeDefined();
    const confirmation = preview.confirmation;
    const allocationBefore = await CapacityAllocation.find({ orderId: order.orderId }).lean();
    const correctionService = createAdminFulfillmentsService({
      clock: () => clock,
      failureInjector: async (stage) => {
        if (stage === 'after_delivery_details_fulfillment') {
          correctionEntered.resolve();
          await releaseCorrection.promise;
        }
      },
    });
    const correctionEntered = Promise.withResolvers();
    const releaseCorrection = Promise.withResolvers();
    const correctionInput = {
      fulfillmentId: fulfillment.fulfillmentId,
      operationId: randomUUID(),
      expectedVersion: fulfillment.__v,
      reasonCode: 'customer_contact_update',
      note: 'Customer confirmed recipient correction',
      recipientName: 'Cancellation Race Recipient',
    };
    let correctionPromise;
    let cancellationPromise;
    let cancellationRead;
    let releaseCancellation;
    try {
      correctionPromise = correctionService.correctDeliveryDetails(correctionInput, admin.user._id);
      let correctionTimeout;
      await Promise.race([
        correctionEntered.promise,
        new Promise((_, reject) => {
          correctionTimeout = setTimeout(
            () => reject(new Error('Timed out waiting for correction transaction gate.')),
            15_000,
          );
        }),
      ]).finally(() => clearTimeout(correctionTimeout));
      cancellationRead = Promise.withResolvers();
      releaseCancellation = Promise.withResolvers();
      afterCancellationReadHook = async () => {
        cancellationRead.resolve();
        await releaseCancellation.promise;
      };
      cancellationPromise = cancellationService.confirm(
        { confirmationId: confirmation.confirmationId, confirmationToken: confirmation.token },
        admin.user._id,
        'admin',
        randomUUID(),
      );
      let cancellationTimeout;
      await Promise.race([
        cancellationRead.promise,
        cancellationPromise.then(() => {
          throw new Error('Cancellation passed its read gate unexpectedly.');
        }),
        new Promise((_, reject) => {
          cancellationTimeout = setTimeout(
            () => reject(new Error('Timed out waiting for cancellation read gate.')),
            15_000,
          );
        }),
      ]).finally(() => clearTimeout(cancellationTimeout));
      releaseCorrection.resolve();
      await correctionPromise;
      releaseCancellation.resolve();
      await expect(cancellationPromise).rejects.toMatchObject({
        code: 'CANCELLATION_VERSION_CONFLICT',
      });
    } finally {
      releaseCorrection.resolve();
      releaseCancellation?.resolve();
      afterCancellationReadHook = async () => {};
      await Promise.allSettled([correctionPromise, cancellationPromise].filter(Boolean));
    }
    expect(
      await FulfillmentEvent.countDocuments({ operationId: correctionInput.operationId }),
    ).toBe(1);
    expect(await Cancellation.countDocuments({ orderId: order.orderId })).toBe(0);
    expect(await FinancialAdjustment.countDocuments({ orderId: order.orderId })).toBe(0);
    expect(await RefundObligation.countDocuments({ orderId: order.orderId })).toBe(0);
    expect(await CapacityAllocation.find({ orderId: order.orderId }).lean()).toMatchObject(
      allocationBefore.map(
        ({ allocationId, committedQuantity, consumedQuantity, releasedQuantity }) =>
          expect.objectContaining({
            allocationId,
            committedQuantity,
            consumedQuantity,
            releasedQuantity,
          }),
      ),
    );
  }, 60_000);

  it('serializes delivery correction against closure, then preserves terminal and replay rules', async () => {
    const accepted = await acceptPurchase('online');
    const initial = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const ready = await progressFulfillmentToOutForDelivery(initial.fulfillmentId);
    await createFulfillmentOperationsService({ clock: () => clock }).recordDeliveryFailure(
      {
        fulfillmentId: ready.fulfillmentId,
        operationId: randomUUID(),
        expectedVersion: ready.__v,
        reasonCode: 'business_unable_to_deliver',
        note: 'Business operation prevented delivery.',
        customerSafeReason: 'Unable to complete delivery.',
      },
      admin.user._id,
    );
    const failed = await Fulfillment.findOne({ fulfillmentId: ready.fulfillmentId }).lean();
    expect(failed.status).toBe('delivery_failed');
    const allocationBefore = await CapacityAllocation.find({ orderId: accepted.orderId }).lean();
    const adjustmentCountBefore = await FinancialAdjustment.countDocuments({
      orderId: accepted.orderId,
    });
    const refundCountBefore = await RefundObligation.countDocuments({ orderId: accepted.orderId });
    const correctionEntered = Promise.withResolvers();
    const releaseCorrection = Promise.withResolvers();
    const correctionService = createAdminFulfillmentsService({
      clock: () => clock,
      failureInjector: async (stage) => {
        if (stage === 'after_delivery_details_fulfillment') {
          correctionEntered.resolve();
          await releaseCorrection.promise;
        }
      },
    });
    const correctionInput = {
      fulfillmentId: failed.fulfillmentId,
      operationId: randomUUID(),
      expectedVersion: failed.__v,
      reasonCode: 'delivery_guidance_update',
      note: 'Customer clarified a delivery instruction.',
      deliveryInstructions: 'Call at the main entrance.',
    };
    const closureInput = {
      fulfillmentId: failed.fulfillmentId,
      operationId: randomUUID(),
      expectedVersion: failed.__v,
      reasonCode: 'business_unable_to_deliver',
      responsibility: 'greenmince',
      note: 'Approved full adjustment after failed delivery.',
    };
    const operations = createFulfillmentOperationsService({ clock: () => clock });
    let correctionPromise;
    let closurePromise;
    let writeObserved;
    try {
      correctionPromise = correctionService.correctDeliveryDetails(correctionInput, admin.user._id);
      let timeout;
      await Promise.race([
        correctionEntered.promise,
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Timed out waiting for correction transaction gate.')),
            15_000,
          );
        }),
      ]).finally(() => clearTimeout(timeout));
      writeObserved = waitForMongoWrite();
      closurePromise = operations.closeDelivery(closureInput, admin.user._id);
      await writeObserved;
      releaseCorrection.resolve();
      const corrected = await correctionPromise;
      expect(corrected.resultingVersion).toBe(failed.__v + 1);
      await expect(closurePromise).rejects.toMatchObject({ code: 'FULFILLMENT_VERSION_CONFLICT' });
    } finally {
      releaseCorrection.resolve();
      await Promise.allSettled([correctionPromise, closurePromise].filter(Boolean));
    }
    const correctedState = await Fulfillment.findOne({
      fulfillmentId: failed.fulfillmentId,
    }).lean();
    expect(correctedState).toMatchObject({
      status: 'delivery_failed',
      __v: failed.__v + 1,
      address: { recipientName: failed.address.recipientName },
      effectiveDeliveryDetails: { deliveryInstructions: 'Call at the main entrance.' },
    });
    const closeAtFreshVersion = {
      ...closureInput,
      operationId: randomUUID(),
      expectedVersion: correctedState.__v,
    };
    const closed = await operations.closeDelivery(closeAtFreshVersion, admin.user._id);
    expect(closed.resultingStatus).toBe('closed_unfulfilled');
    expect(
      await correctionService.correctDeliveryDetails(correctionInput, admin.user._id),
    ).toMatchObject({ idempotent: true, resultingVersion: failed.__v + 1 });
    await expect(
      correctionService.correctDeliveryDetails(
        {
          ...correctionInput,
          operationId: randomUUID(),
          expectedVersion: closed.event.resultingVersion,
          recipientName: 'A new terminal-state correction',
        },
        admin.user._id,
      ),
    ).rejects.toMatchObject({ code: 'FULFILLMENT_STATE_CONFLICT' });
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(
      adjustmentCountBefore + 1,
    );
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(
      refundCountBefore + 1,
    );
    const allocationAfter = await CapacityAllocation.find({ orderId: accepted.orderId }).lean();
    expect(
      allocationAfter.map(
        ({ allocationId, committedQuantity, consumedQuantity, releasedQuantity }) => ({
          allocationId,
          committedQuantity,
          consumedQuantity,
          releasedQuantity,
        }),
      ),
    ).toEqual(
      allocationBefore.map(
        ({ allocationId, committedQuantity, consumedQuantity, releasedQuantity }) => ({
          allocationId,
          committedQuantity,
          consumedQuantity,
          releasedQuantity,
        }),
      ),
    );
    expect(
      await FulfillmentEvent.countDocuments({
        fulfillmentId: failed.fulfillmentId,
        eventType: 'delivery_details_corrected',
      }),
    ).toBe(1);
  }, 60_000);

  it.each(['closure', 'cancellation'])(
    'reconciles prior partial cancellation and sibling refunds when %s commits first',
    async (winner) => {
      const { order, orderId } = await acceptPurchase('online', 'weekly', customer, 2);
      const [daily, weekly] = ['daily', 'weekly'].map((type) =>
        order.termsSnapshot.lines.find((row) => row.type === type),
      );
      const preview = async (line, quantity, deliveryDates) => {
        const { __v } = await Order.findOne({ orderId }).lean();
        const result = await cancellationService.preview(
          {
            orderId,
            expectedOrderVersion: __v,
            reasonCode: 'business_unable_to_fulfil',
            note: 'Approved adjustment of undelivered items.',
            selections: [
              { lineId: line.lineId, quantity, ...(deliveryDates ? { deliveryDates } : {}) },
            ],
          },
          admin.user._id,
          'admin',
        );
        expect(result.confirmation, JSON.stringify(result.issues)).toBeDefined();
        return result.confirmation;
      };
      const confirm = (confirmation) =>
        cancellationService.confirm(
          {
            confirmationId: confirmation.confirmationId,
            confirmationToken: confirmation.token,
          },
          admin.user._id,
          'admin',
          randomUUID(),
        );
      const partial = await confirm(await preview(daily, 1));
      expect(partial.financial.payableReductionPaise).toBe(daily.unitPricePaise);
      const target = await Fulfillment.findOne({
        orderId,
        deliveryDate: daily.deliveryDate,
      }).lean();
      const ready = await progressFulfillmentToOutForDelivery(target.fulfillmentId);

      // Hold the losing transaction after its snapshot read (and before its parent write).
      const arrived = Promise.withResolvers();
      const gate = Promise.withResolvers();
      const hold = async () => {
        arrived.resolve();
        await gate.promise;
      };
      const operations = createFulfillmentOperationsService({
        clock: () => clock,
        failureInjector: async (stage) => {
          if (winner === 'cancellation' && stage === 'after_delivery_event') await hold();
        },
      });
      const failure = await createFulfillmentOperationsService({
        clock: () => clock,
      }).recordDeliveryFailure(
        {
          fulfillmentId: target.fulfillmentId,
          operationId: randomUUID(),
          expectedVersion: ready.__v,
          reasonCode: 'business_unable_to_deliver',
          note: 'Food could not safely be delivered.',
          customerSafeReason: 'Unable to complete delivery.',
        },
        admin.user._id,
      );
      const closureInput = {
        fulfillmentId: target.fulfillmentId,
        operationId: randomUUID(),
        expectedVersion: failure.event.resultingVersion,
        reasonCode: 'business_unable_to_deliver',
        responsibility: 'greenmince',
        note: 'Full remaining adjustment approved.',
      };
      const close = () => operations.closeDelivery(closureInput, admin.user._id);
      const otherDate = weekly.selections[1].deliveryDate;
      const sibling = await Fulfillment.findOne({ orderId, deliveryDate: otherDate }).lean();
      const siblingPreview = () => preview(weekly, weekly.quantity, [otherDate]);
      const confirmation = await siblingPreview();
      if (winner === 'closure') afterCancellationReadHook = hold;
      const loser = winner === 'closure' ? confirm(confirmation) : close();
      let timeout;
      try {
        await Promise.race([
          arrived.promise,
          loser.then(() => {
            throw new Error('Operation completed before synchronization');
          }),
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error('Timed out waiting for the financial transaction')),
              10000,
            );
          }),
        ]);
        if (winner === 'closure') await close();
        else await confirm(confirmation);
      } finally {
        clearTimeout(timeout);
        afterCancellationReadHook = async () => {};
        gate.resolve();
        await Promise.allSettled([loser]);
      }
      if (winner === 'closure') {
        await expect(loser).rejects.toMatchObject({ code: 'CANCELLATION_VERSION_CONFLICT' });
        await confirm(await siblingPreview());
      } else await loser;
      expect((await close()).idempotent).toBe(true);
      const amount = (group) =>
        group.financialAllocation.merchandisePaise + group.financialAllocation.deliveryFeePaise;
      const finalRemaining =
        order.termsSnapshot.financial.totalPaise - amount(target) - amount(sibling);
      const adjustments = await FinancialAdjustment.find({ orderId }).lean();
      expect(adjustments).toHaveLength(3);
      expect(
        adjustments.find((row) => row.deliveryEventId === closureInput.operationId),
      ).toMatchObject({
        merchandiseReductionPaise:
          target.financialAllocation.merchandisePaise - daily.unitPricePaise,
        deliveryFeeReductionPaise: target.financialAllocation.deliveryFeePaise,
      });
      const last =
        winner === 'closure'
          ? adjustments.find((row) => row.allocations[0].fulfillmentId === sibling.fulfillmentId)
          : adjustments.find((row) => row.deliveryEventId === closureInput.operationId);
      expect(last.remainingPayablePaise).toBe(finalRemaining);
      const refunds = await RefundObligation.find({ orderId }).lean();
      expect(refunds.map((row) => row.amountPaise).sort((a, b) => a - b)).toEqual(
        [daily.unitPricePaise, amount(target) - daily.unitPricePaise, amount(sibling)].sort(
          (a, b) => a - b,
        ),
      );
      expect(refunds.every((row) => row.status === 'pending_execution')).toBe(true);
      expect(await Payment.findOne({ orderId }).lean()).toMatchObject({
        status: 'captured',
        verifiedAmountPaise: order.termsSnapshot.financial.totalPaise,
      });
      expect(await Order.findOne({ orderId }).lean()).toMatchObject({
        status: 'in_progress',
        termsSnapshot: order.termsSnapshot,
      });
      expect(await Fulfillment.countDocuments({ orderId, status: 'closed_unfulfilled' })).toBe(1);
      expect(await Fulfillment.countDocuments({ orderId, status: 'cancelled' })).toBe(1);
      expect(await Fulfillment.countDocuments({ orderId, status: 'scheduled' })).toBe(3);
      const allocation = await CapacityAllocation.findOne({
        orderId,
        deliveryDate: daily.deliveryDate,
      }).lean();
      expect(allocation.committedQuantity).toBe(allocation.consumedQuantity);
      expect(allocation.releasedQuantity).toBe(1);
      expect(allocation.committedQuantity).toBeGreaterThan(0);
    },
    60000,
  );

  it('serializes concurrent sibling closures under the shared captured-payment refund ceiling', async () => {
    const accepted = await acceptPurchase('online', 'weekly');
    const order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const weekly = order.termsSnapshot.lines.find((line) => line.type === 'weekly');
    const siblings = await Fulfillment.find({
      orderId: accepted.orderId,
      deliveryDate: { $in: weekly.selections.slice(0, 2).map((item) => item.deliveryDate) },
    })
      .sort({ deliveryDate: 1 })
      .lean();
    expect(siblings).toHaveLength(2);
    const closures = [];
    for (const sibling of siblings) {
      const ready = await progressFulfillmentToOutForDelivery(sibling.fulfillmentId);
      const failure = await adminCall(
        'post',
        `/api/v1/admin/fulfillments/${sibling.fulfillmentId}/delivery-failures`,
      ).send({
        operationId: randomUUID(),
        expectedVersion: ready.__v,
        reasonCode: 'business_unable_to_deliver',
        customerSafeReason: 'We could not complete this delivery.',
        note: 'A business operation prevented handover.',
      });
      expect(failure.status, JSON.stringify(failure.body)).toBe(200);
      const failed = await Fulfillment.findOne({ fulfillmentId: sibling.fulfillmentId }).lean();
      closures.push(
        adminCall('post', `/api/v1/admin/fulfillments/${sibling.fulfillmentId}/closure`).send({
          operationId: randomUUID(),
          expectedVersion: failed.__v,
          reasonCode: 'business_unable_to_deliver',
          responsibility: 'greenmince',
          note: 'A business operation prevented handover.',
        }),
      );
    }
    const responses = await Promise.all(closures);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 200]);
    const closed = await Fulfillment.find({
      fulfillmentId: { $in: siblings.map((item) => item.fulfillmentId) },
    })
      .sort({ fulfillmentId: 1 })
      .lean();
    expect(closed.every((item) => item.status === 'closed_unfulfilled')).toBe(true);
    const adjustments = await FinancialAdjustment.find({ orderId: accepted.orderId }).lean();
    const refunds = await RefundObligation.find({ orderId: accepted.orderId }).lean();
    const expectedAdjustment = siblings.reduce((sum, item) => {
      const source = order.termsSnapshot.financial.fulfillmentAllocations.find(
        (allocation) => allocation.fulfillmentId === item.fulfillmentId,
      );
      return sum + source.merchandisePaise + source.deliveryFeePaise;
    }, 0);
    expect(adjustments).toHaveLength(2);
    expect(refunds).toHaveLength(2);
    expect(adjustments.reduce((sum, item) => sum + item.payableReductionPaise, 0)).toBe(
      expectedAdjustment,
    );
    expect(refunds.reduce((sum, item) => sum + item.amountPaise, 0)).toBe(expectedAdjustment);
    expect(expectedAdjustment).toBeLessThanOrEqual(order.termsSnapshot.financial.totalPaise);
    expect(expectedAdjustment).toBeLessThanOrEqual(
      accepted.order.termsSnapshot.financial.totalPaise,
    );
    expect(refunds.every((item) => item.status === 'pending_execution')).toBe(true);
    const payment = await Payment.findOne({ orderId: accepted.orderId }).lean();
    expect(payment.verifiedAmountPaise).toBe(order.termsSnapshot.financial.totalPaise);
    const parent = await Order.findOne({ orderId: accepted.orderId }).lean();
    expect(parent.status).toBe('in_progress');
  }, 90_000);

  it.each(['distinct', 'repeated'])(
    'accepts the formerly oversized %s-product cart through trusted checkout',
    async (shape) => {
      const repeated = shape === 'repeated';
      const actor = admin.user._id;
      const fields = { createdBy: actor, updatedBy: actor, status: 'active' };
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        actor,
        randomUUID(),
      );
      const ingredients = await Ingredient.insertMany(
        Array.from({ length: 50 }, (_, i) => ({
          ...fields,
          name:
            String.fromCodePoint(0x7c73).repeat(repeated ? 10 : 98) + String(i).padStart(2, '0'),
          dimension: 'mass',
          baseUnit: 'mg',
        })),
      );
      const composition = ingredients.map((row, i) => ({
        ingredientId: row._id,
        quantityBaseUnits: 1000 + i,
      }));
      const regular = await Product.insertMany(
        Array.from({ length: repeated ? 19 : 120 }, (_, i) => ({
          ...fields,
          name: 'Snapshot product ' + i,
          slug: 'snapshot-product-' + i,
          categoryId: products[0].product.categoryId,
          type: 'prepared_ingredient',
          dietaryClassification: 'vegan',
          orderingPolicy: 'regular',
          allowedDeliverySlots: ['noon'],
          variants: [
            {
              id: randomUUID(),
              name: 'Large pack',
              quantity: { amount: '500', unit: 'g', baseQuantity: 500000, baseUnit: 'mg' },
              pricePaise: 2500,
              status: 'active',
              composition,
            },
          ],
        })),
      );
      if (repeated) {
        const meal = await Product.findById(products[0].product._id);
        meal.variants[0].composition = composition;
        await meal.save();
        regular.unshift(meal);
        const limit = await VariantCapacityLimit.findOne({ productId: meal._id });
        limit.maxQuantity = 3000;
        await limit.save();
      }
      const { client } = await readyDailyReview(
        'online',
        customer,
        repeated ? 'weekly' : null,
        repeated ? 10 : 1,
      );
      const cart = await Cart.findOne({ customerId: customer.user._id });
      if (repeated) cart.lines.find((row) => row.type === 'daily').quantity = 100;
      else cart.lines = [];
      const offers = await ComboOffer.insertMany(
        Array.from({ length: repeated ? 98 : 6 }, (_, i) => ({
          ...fields,
          slug: 'snapshot-offer-' + i,
          name: 'Combo ' + i,
          pricePaise: 5000,
          components: Array.from({ length: 20 }, (_, j) => {
            const product = regular[(i * 20 + j) % regular.length];
            return { productId: product._id, variantId: product.variants[0].id, quantity: 1 };
          }),
        })),
      );
      const firstReview = await cartService.comboReview({
        comboId: offers[0].comboId,
        slot: 'noon',
      });
      // Seed shared components once. The authoritative review and submission independently recheck every offer.
      const commonComponents = firstReview.reviewedComponents
        .map(({ productId, variantId, quantity, commercial }) => ({
          productId,
          variantId,
          quantity,
          commercial: { ...commercial, pricePaise: undefined },
        }))
        .sort((a, b) =>
          (a.productId + ':' + a.variantId).localeCompare(b.productId + ':' + b.variantId),
        );
      for (const offer of offers) {
        const reviewed = repeated
          ? {
              ...firstReview,
              commercialRevision: createOfferingRevision({
                id: offer.comboId,
                name: offer.name,
                pricePaise: offer.pricePaise,
                components: commonComponents,
              }),
            }
          : await cartService.comboReview({ comboId: offer.comboId, slot: 'noon' });
        expect(reviewed.eligible, JSON.stringify(reviewed.reasonCodes)).toBe(true);
        cart.lines.push({
          type: 'combo',
          quantity: 10,
          comboId: offer.comboId,
          deliveryDate: '2026-12-21',
          slot: 'noon',
          commercial: {
            name: offer.name,
            variantName: 'Combo',
            pricePaise: 5000,
            quantityAmount: 1,
            quantityUnit: 'combo',
            dietaryClassification: 'unspecified',
            ingredients: [],
            allergenStatus: 'unknown',
            allergens: [],
            revision: reviewed.commercialRevision,
          },
          components: reviewed.reviewedComponents.map((row) => ({
            ...row,
            name: row.commercial.name,
            variantName: row.commercial.variantName,
          })),
          acknowledgedAt: clock,
        });
      }
      cart.deliveryVerification = null;
      cart.deliveryChargeAcknowledgment = null;
      await cart.save();
      const expected = { cartId: cart.cartId, version: cart.__v };
      const estimate = await cartService.estimateDelivery(
        customer.user._id,
        expected,
        randomUUID(),
      );
      const estimatedCart = await Cart.findById(cart._id).lean();
      await cartService.acknowledgeDeliveryCharges(
        customer.user._id,
        { cartId: cart.cartId, version: estimatedCart.__v },
        randomUUID(),
        estimate.cart.delivery.currentReviewRevision,
      );
      const current = await Cart.findById(cart._id).lean();
      const review = await checkoutService.review(customer.user._id, {
        cartId: cart.cartId,
        version: current.__v,
      });
      expect(review.state, JSON.stringify(review.blockingIssues)).toBe('ready_for_confirmation');
      const confirmation = {
        confirmationId: review.confirmation.confirmationId,
        confirmationToken: review.confirmation.token,
      };
      const key = randomUUID();
      const pending = await checkoutService.submit(customer.user._id, key, confirmation);
      const { orderId } = pending;
      expect(pending.status).toBe('pending_payment');
      const payment = await Payment.findOne({ orderId }).lean();
      const groups = await Fulfillment.find({ orderId }).lean();
      expect(groups).toHaveLength(repeated ? 5 : 1);
      expect(
        groups.every((group) => group.status === 'planned' && group.compositionVersion === 2),
      ).toBe(true);
      const allocations = await CapacityAllocation.find({ orderId }).lean();
      expect(payment.amountPaise).toBe(repeated ? 5562500 : 302500);
      expect(allocations).toHaveLength(repeated ? 24 : 120);
      for (const allocation of allocations) {
        const monday = allocation.deliveryDate === '2026-12-21';
        const main = String(allocation.productId) === String(products[0].product._id);
        const expectedUnits = repeated ? (monday ? (main ? 1090 : 980) : 10) : 10;
        expect(allocation.demandQuantity).toBe(expectedUnits);
        expect(
          allocation.fulfillmentSources.reduce((sum, source) => sum + source.quantity, 0),
        ).toBe(expectedUnits);
      }
      expect(
        allocations.every(
          (row) => row.reservedQuantity === row.demandQuantity && row.consumedQuantity === 0,
        ),
      ).toBe(true);
      const protectedCart = await Cart.findById(cart._id).lean();
      expect(protectedCart.purchaseProtection.lines).toHaveLength(repeated ? 100 : 6);
      const buckets = await PurchaseSnapshotBucket.find({ orderId }).lean();
      expect(buckets.flatMap((row) => row.products)).toHaveLength(repeated ? 20 : 120);
      const capture = {
        verified: true,
        currency: 'INR',
        amountPaise: payment.amountPaise,
        capturedAt: clock,
        verifiedAt: clock,
        referenceDigest: randomBytes(32).toString('hex'),
      };
      expect(
        (await checkoutService.finalizeOnline(orderId, payment.paymentId, capture)).status,
      ).toBe('confirmed');
      expect(
        (await checkoutService.finalizeOnline(orderId, payment.paymentId, capture)).status,
      ).toBe('confirmed');
      expect((await checkoutService.submit(customer.user._id, key, confirmation)).orderId).toBe(
        orderId,
      );
      expect(await Fulfillment.countDocuments({ orderId, status: 'scheduled' })).toBe(
        groups.length,
      );
      expect(await PurchaseSnapshotBucket.countDocuments({ orderId })).toBe(buckets.length);
      expect(await PaymentEvent.countDocuments({ orderId, eventType: 'capture_verified' })).toBe(1);
      const converted = await CapacityAllocation.find({ orderId }).lean();
      expect(
        converted.every(
          (row) => row.consumedQuantity === row.demandQuantity && row.reservedQuantity === 0,
        ),
      ).toBe(true);
      expect((await Cart.findById(cart._id).lean()).lines).toHaveLength(0);
      const detail = await client.get('/api/v1/users/me/purchases/' + orderId);
      expect(detail.status).toBe(200);
      expect(JSON.stringify(detail.body)).not.toContain('productRef');
    },
    480_000,
  );

  it('holds reservations and reconciles trusted money when an owned snapshot bucket is missing', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation } = await readyDailyReview();
    const { orderId } = await checkoutService.submit(customer.user._id, randomUUID(), confirmation);
    const payment = await Payment.findOne({ orderId }).lean();
    const reserved = await CapacityAllocation.findOne({ orderId }).lean();
    const beforeCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    // Simulate damaged storage in the isolated database; ordinary model deletion is prohibited.
    await PurchaseSnapshotBucket.collection.deleteOne({ orderId });
    const capturedAt = clock;
    clock = reserved.reservationExpiresAt;
    await expect(
      checkoutService.resolveUnpaidPurchase({
        orderId,
        paymentId: payment.paymentId,
        operationId: randomUUID(),
        evidence: { evidenceId: randomUUID(), type: 'no_external_attempt', authoritativeAt: clock },
      }),
    ).rejects.toMatchObject({ code: 'PURCHASE_SNAPSHOT_INCONSISTENT' });
    const evidence = {
      verified: true,
      evidenceId: randomUUID(),
      amountPaise: payment.amountPaise,
      currency: 'INR',
      capturedAt,
      verifiedAt: clock,
    };
    await checkoutService.finalizeOnline(orderId, payment.paymentId, evidence);
    await checkoutService.finalizeOnline(orderId, payment.paymentId, evidence);
    expect(await Order.findOne({ orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'reconciliation_required',
    });
    expect(await Payment.findOne({ orderId }).lean()).toMatchObject({
      status: 'reconciliation_required',
    });
    expect(
      await PaymentEvent.countDocuments({
        orderId,
        eventType: 'capture_observed',
        reasonCode: 'PURCHASE_SNAPSHOT_INCONSISTENT',
      }),
    ).toBe(1);
    expect(await CapacityAllocation.findOne({ orderId }).lean()).toEqual(reserved);
    expect(await Fulfillment.findOne({ orderId }).lean()).toMatchObject({ status: 'planned' });
    expect(await Cart.findById(beforeCart._id).lean()).toEqual(beforeCart);
  });

  it('reserves and finalizes a mixed weekly online purchase without repricing or double counting', async () => {
    const purchaseWeek = setNextWeeklyBookingClock();
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-online-policy-0001',
    );
    // Exercise accepted snapshots with the catalog's full 50-ingredient composition bound.
    // These are ordinary persisted catalog records and the purchase still uses the public cart,
    // checkout review, submission and trusted finalization paths below.
    const expandedIngredients = await Ingredient.insertMany(
      Array.from({ length: 50 }, (_, index) => {
        const name = `Large fixture ingredient ${String(index).padStart(2, '0')} ${'x'.repeat(65)}`;
        return {
          name,
          dimension: 'mass',
          baseUnit: 'mg',
          status: 'active',
          createdBy: admin.user._id,
          updatedBy: admin.user._id,
        };
      }),
    );
    const extraProducts = await Promise.all(
      Array.from({ length: 18 }, (_, index) =>
        makeMealProduct(admin.user._id, {
          name: `Large fixture meal ${String(index).padStart(2, '0')}`,
          slug: `large-fixture-${String(index).padStart(2, '0')}-${randomUUID()}`,
          pricePaise: 2500 + index,
        }),
      ),
    );
    products = [...products, ...extraProducts];
    for (const { product } of products) {
      const expanded = await Product.findById(product._id);
      expanded.variants[0].composition = expandedIngredients.map((ingredient, index) => ({
        ingredientId: ingredient._id,
        quantityBaseUnits: (index + 1) * 1000,
      }));
      await expanded.save();
    }
    const dateMenu = await adminScheduling.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate: purchaseWeek.deliveryDates[0],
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
      id: dateMenu.id,
      expectedVersion: dateMenu.version,
      request: serviceRequest(admin.user._id),
    });
    revisions = await Promise.all(
      products.map(async ({ product, variantId }) => {
        const result = await publicScheduling.getAvailability({
          productId: String(product._id),
          variantId,
          deliveryDate: purchaseWeek.deliveryDates[0],
          slot: 'noon',
        });
        return result.commercialRevision;
      }),
    );
    const client = agent();
    const empty = await client.get('/api/v1/users/me/cart');
    const daily = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      empty.headers.etag,
    ).send({
      productId: String(products[1].product._id),
      variantId: products[1].variantId,
      slot: 'noon',
      quantity: 2,
      commercialRevision: revisions[1],
    });
    expect(daily.status).toBe(201);
    let cartEtag = daily.headers.etag;
    for (const productIndex of [0, ...Array.from({ length: 18 }, (_, index) => index + 2)]) {
      const availability = await publicScheduling.getAvailability({
        productId: String(products[productIndex].product._id),
        variantId: products[productIndex].variantId,
        deliveryDate: purchaseWeek.deliveryDates[0],
        slot: 'noon',
      });
      const line = await unsafe(client, 'post', '/api/v1/users/me/cart/daily', cartEtag).send({
        productId: String(products[productIndex].product._id),
        variantId: products[productIndex].variantId,
        slot: 'noon',
        quantity: 1,
        commercialRevision: availability.commercialRevision,
      });
      expect(line.status, JSON.stringify(line.body)).toBe(201);
      cartEtag = line.headers.etag;
    }
    const selections = purchaseWeek.deliveryDates.map((deliveryDate) => ({
      deliveryDate,
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
    }));
    const weeklyReview = await client
      .post('/api/v1/users/me/cart/weekly/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ packageId: weeklyPackage.id, bookingSunday: purchaseWeek.bookingSunday, selections });
    expect(weeklyReview.status).toBe(200);
    const weekly = await unsafe(client, 'post', '/api/v1/users/me/cart/weekly', cartEtag).send({
      packageId: weeklyPackage.id,
      bookingSunday: purchaseWeek.bookingSunday,
      selections: weeklyReview.body.data.reviewedSelections,
      packageRevision: weeklyReview.body.data.commercialRevision,
      quantity: 1,
    });
    expect(weekly.status).toBe(201);
    const comboReview = await client
      .post('/api/v1/users/me/cart/combos/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .send({ comboId: combo.id, slot: 'noon' });
    expect(comboReview.status).toBe(200);
    const comboAdded = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/combos',
      weekly.headers.etag,
    ).send({
      comboId: combo.id,
      slot: 'noon',
      quantity: 2,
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
        recipientName: 'Online recipient',
        recipientMobile: '+919876543210',
        houseBuilding: 'House 12',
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
    const estimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      selected.headers.etag,
    ).send({});
    expect(estimate.status).toBe(200);
    const acknowledgment = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-acknowledgment',
      estimate.headers.etag,
    ).send({ revision: estimate.body.data.delivery.currentReviewRevision });
    expect(acknowledgment.status).toBe(200);
    const purchasedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const cartBeforePurchaseBytes = mongoose.mongo.BSON.calculateObjectSize(
      await Cart.collection.findOne({ customerId: customer.user._id }),
    );
    const purchasedLines = purchasedCart.lines.map((line) => ({
      lineId: line.lineId,
      quantity: line.quantity,
    }));

    const review = await client
      .post('/api/v1/users/me/checkout/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', acknowledgment.headers.etag)
      .send({});
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    expect(review.body.data.state, JSON.stringify(review.body.data.blockingIssues)).toBe(
      'ready_for_confirmation',
    );
    expect(await Order.countDocuments()).toBe(0);
    const submission = {
      confirmationId: review.body.data.confirmation.confirmationId,
      confirmationToken: review.body.data.confirmation.token,
    };
    const accepted = await client
      .post('/api/v1/users/me/purchases')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('Idempotency-Key', randomUUID().replaceAll('-', ''))
      .send(submission);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(202);
    const order = await Order.findOne({ orderId: accepted.body.data.orderId }).lean();
    expect(order).toMatchObject({ status: 'pending_payment', paymentMethod: 'online' });
    expect(order.termsSnapshot.lines).toHaveLength(22);
    expect(order.termsSnapshot.lines.filter((line) => line.type === 'daily')).toHaveLength(20);
    expect(order.termsSnapshot.lines.filter((line) => line.type === 'weekly')).toHaveLength(1);
    expect(order.termsSnapshot.lines.filter((line) => line.type === 'combo')).toHaveLength(1);
    const pendingFulfillments = await Fulfillment.find({ orderId: order.orderId }).lean();
    expect(pendingFulfillments).toHaveLength(5);
    expect(pendingFulfillments.every((row) => row.status === 'planned')).toBe(true);
    const firstPendingItem = pendingFulfillments[0].items[0];
    const capacityBeforeDirectMutation = await CapacityAuthority.findOne({
      productId: firstPendingItem.productId,
      variantId: firstPendingItem.variantId,
      deliveryDate: pendingFulfillments[0].deliveryDate,
    }).lean();
    const directPendingOrderMutation = await Order.findOne({ orderId: order.orderId });
    directPendingOrderMutation.status = 'confirmed';
    await expect(directPendingOrderMutation.save()).rejects.toThrow(
      /authorized domain transaction/u,
    );
    expect(await Order.findOne({ orderId: order.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'pending',
    });
    const directPendingPayment = await Payment.findOne({ orderId: order.orderId });
    directPendingPayment.status = 'captured';
    directPendingPayment.verifiedAmountPaise = directPendingPayment.amountPaise;
    directPendingPayment.verifiedCurrency = 'INR';
    directPendingPayment.verificationEvidenceDigest = 'a'.repeat(64);
    await expect(directPendingPayment.save()).rejects.toThrow(/authorized domain transaction/u);
    expect(await Payment.findOne({ orderId: order.orderId }).lean()).toMatchObject({
      status: 'pending',
      verifiedAmountPaise: null,
      verifiedCurrency: null,
      verificationEvidenceDigest: null,
    });
    const directPlannedMutation = await Fulfillment.findById(pendingFulfillments[0]._id);
    directPlannedMutation.status = 'preparing';
    await expect(directPlannedMutation.save()).rejects.toThrow(/authorized domain transaction/u);
    expect(await Fulfillment.findById(pendingFulfillments[0]._id).lean()).toMatchObject({
      status: 'planned',
      __v: pendingFulfillments[0].__v,
      productionCommittedAt: null,
    });
    expect(
      await CapacityAuthority.findOne({
        productId: firstPendingItem.productId,
        variantId: firstPendingItem.variantId,
        deliveryDate: pendingFulfillments[0].deliveryDate,
      }).lean(),
    ).toMatchObject({
      reservedQuantity: capacityBeforeDirectMutation.reservedQuantity,
      consumedQuantity: capacityBeforeDirectMutation.consumedQuantity,
      committedQuantity: capacityBeforeDirectMutation.committedQuantity,
    });
    expect(await FulfillmentEvent.countDocuments({ orderId: order.orderId })).toBe(0);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: order.orderId,
        eventType: 'committed',
      }),
    ).toBe(0);
    const plannedProductionAttempt = await adminCall(
      'patch',
      `/api/v1/admin/fulfillments/${pendingFulfillments[0].fulfillmentId}/status`,
    ).send({
      operationId: randomUUID(),
      expectedVersion: pendingFulfillments[0].__v,
      status: 'preparing',
    });
    expect(plannedProductionAttempt.status).toBe(409);
    expect(plannedProductionAttempt.body.code).toBe('ORDER_STATE_CONFLICT');
    expect(await FulfillmentEvent.countDocuments({ orderId: order.orderId })).toBe(0);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: order.orderId,
        eventType: 'committed',
      }),
    ).toBe(0);
    expect(pendingFulfillments.every((row) => row.financialAllocation.codDuePaise === 0)).toBe(
      true,
    );
    const allocations = await CapacityAllocation.find({ orderId: order.orderId }).lean();
    expect(allocations).toHaveLength(24);
    expect(allocations.every((row) => row.reservedQuantity === row.demandQuantity)).toBe(true);
    expect(allocations.every((row) => row.consumedQuantity === 0)).toBe(true);
    const reservationStartedAt = allocations[0].reservationStartedAt;
    expect(
      allocations.every(
        (row) => row.reservationStartedAt.getTime() === reservationStartedAt.getTime(),
      ),
    ).toBe(true);
    expect(
      allocations.every(
        (row) =>
          row.reservationExpiresAt.getTime() - row.reservationStartedAt.getTime() === 600_000,
      ),
    ).toBe(true);
    const protectedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const protectedCartBytes = mongoose.mongo.BSON.calculateObjectSize(
      await Cart.collection.findOne({ customerId: customer.user._id }),
    );
    const confirmationRecord = await CheckoutConfirmation.collection.findOne({
      confirmationId: review.body.data.confirmation.confirmationId,
    });
    const orderRecord = await Order.collection.findOne({ orderId: order.orderId });
    const fulfillmentRecords = await Fulfillment.collection
      .find({ orderId: order.orderId })
      .toArray();
    const submissionRecord = await PurchaseSubmission.collection.findOne({
      orderId: order.orderId,
    });
    const purchaseEventRecord = await PurchaseEvent.collection.findOne({ orderId: order.orderId });
    const paymentEventRecord = await PaymentEvent.collection.findOne({ orderId: order.orderId });
    const paymentRecord = await Payment.collection.findOne({ orderId: order.orderId });
    const allocationRecords = await CapacityAllocation.collection
      .find({ orderId: order.orderId })
      .toArray();
    const bsonMeasurements = {
      cartBeforePurchase: cartBeforePurchaseBytes,
      protectedCart: protectedCartBytes,
      checkoutConfirmation: mongoose.mongo.BSON.calculateObjectSize(confirmationRecord),
      parentOrder: mongoose.mongo.BSON.calculateObjectSize(orderRecord),
      largestFulfillment: Math.max(
        ...fulfillmentRecords.map((record) => mongoose.mongo.BSON.calculateObjectSize(record)),
      ),
      purchaseSubmission: mongoose.mongo.BSON.calculateObjectSize(submissionRecord),
      purchaseEvent: mongoose.mongo.BSON.calculateObjectSize(purchaseEventRecord),
      paymentEvent: mongoose.mongo.BSON.calculateObjectSize(paymentEventRecord),
      payment: mongoose.mongo.BSON.calculateObjectSize(paymentRecord),
      largestCapacityAllocation: Math.max(
        ...allocationRecords.map((record) => mongoose.mongo.BSON.calculateObjectSize(record)),
      ),
    };
    expect(bsonMeasurements.cartBeforePurchase).toBeLessThan(12 * 1024 * 1024);
    expect(bsonMeasurements.protectedCart).toBeLessThan(12 * 1024 * 1024);
    expect(bsonMeasurements.checkoutConfirmation).toBeLessThan(1024 * 1024);
    expect(bsonMeasurements.parentOrder).toBeLessThan(8 * 1024 * 1024);
    expect(bsonMeasurements.largestFulfillment).toBeLessThan(2 * 1024 * 1024);
    expect(bsonMeasurements.purchaseSubmission).toBeLessThan(1024 * 1024);
    expect(bsonMeasurements.purchaseEvent).toBeLessThan(1024 * 1024);
    expect(bsonMeasurements.paymentEvent).toBeLessThan(1024 * 1024);
    expect(bsonMeasurements.payment).toBeLessThan(1024 * 1024);
    expect(bsonMeasurements.largestCapacityAllocation).toBeLessThan(1024 * 1024);
    console.info(`STEP26_3G_LARGE_MIXED_PURCHASE_BSON_BYTES ${JSON.stringify(bsonMeasurements)}`);
    const productBuckets = await PurchaseSnapshotBucket.find({ orderId: order.orderId }).lean();
    const productVersions = productBuckets.flatMap((row) => row.products);
    expect(productVersions).toHaveLength(20);
    expect(productVersions.every((product) => product.ingredients.length === 50)).toBe(true);
    expect(
      productBuckets.every((row) => mongoose.mongo.BSON.calculateObjectSize(row) < 1024 * 1024),
    ).toBe(true);
    expect(
      protectedCart.lines.map((line) => ({ lineId: line.lineId, quantity: line.quantity })),
    ).toEqual(purchasedLines);
    expect(protectedCart.purchaseProtection.orderId).toBe(order.orderId);
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(1);
    const activeRecovery = await client.get('/api/v1/users/me/purchases/active');
    expect(activeRecovery.status).toBe(200);
    expect(activeRecovery.headers['cache-control']).toContain('no-store');
    expect(activeRecovery.body.data).toMatchObject({
      active: true,
      purchase: { orderId: order.orderId, outcome: 'pending_payment' },
    });
    await expect(
      checkoutService.cart.clear(
        customer.user._id,
        { cartId: protectedCart.cartId, version: protectedCart.__v },
        `protected-clear-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });

    const originalTotal = order.termsSnapshot.financial.totalPaise;
    const mutableProduct = await Product.findById(products[0].product._id);
    const originalName = mutableProduct.name;
    const originalQuantity = mutableProduct.variants[0].composition[0].quantityBaseUnits;
    mutableProduct.name += ' changed after booking';
    mutableProduct.variants[0].pricePaise += 777;
    mutableProduct.variants[0].composition[0].quantityBaseUnits += 123;
    await mutableProduct.save();
    const historical = await createOrderPersistenceService().readPurchaseComposition(
      customer.user._id,
      order.orderId,
    );
    const historicalProduct = historical.lines.find(
      (line) =>
        line.type === 'daily' && String(line.product.productId) === String(mutableProduct._id),
    ).product;
    expect(historicalProduct.productName).toBe(originalName);
    expect(
      historicalProduct.ingredients.find(
        (row) =>
          String(row.ingredientId) ===
          String(mutableProduct.variants[0].composition[0].ingredientId),
      ).quantityBaseUnits,
    ).toBe(originalQuantity);
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 1, onlineEnabled: false },
      admin.user._id,
      'checkout-online-policy-0002',
    );
    const payment = await Payment.findOne({ orderId: order.orderId }).lean();
    const evidence = {
      verified: true,
      amountPaise: payment.amountPaise,
      currency: 'INR',
      capturedAt: new Date(clock.getTime() + 60_000),
      verifiedAt: new Date(clock.getTime() + 120_000),
      referenceDigest: 'test-capture-reference-digest',
    };
    const finalized = await checkoutService.finalizeOnline(
      order.orderId,
      payment.paymentId,
      evidence,
    );
    expect(finalized).toMatchObject({ orderId: order.orderId, status: 'confirmed' });
    const confirmed = await Order.findOne({ orderId: order.orderId }).lean();
    expect(confirmed.termsSnapshot.financial.totalPaise).toBe(originalTotal);
    expect(confirmed.paymentState).toBe('captured');
    expect(await Fulfillment.countDocuments({ orderId: order.orderId, status: 'scheduled' })).toBe(
      5,
    );
    const resolvedAllocations = await CapacityAllocation.find({ orderId: order.orderId }).lean();
    expect(resolvedAllocations.every((row) => row.reservedQuantity === 0)).toBe(true);
    expect(resolvedAllocations.every((row) => row.consumedQuantity === row.demandQuantity)).toBe(
      true,
    );
    expect(
      await CapacityAuthority.aggregate([
        { $match: { _id: { $in: resolvedAllocations.map((row) => row.authorityId) } } },
        {
          $group: {
            _id: null,
            reserved: { $sum: '$reservedQuantity' },
            consumed: { $sum: '$consumedQuantity' },
          },
        },
      ]),
    ).toEqual([expect.objectContaining({ reserved: 0, consumed: 32 })]);
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(0);
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(0);
    const ownedRecovery = await client.get(`/api/v1/users/me/purchases/${order.orderId}`);
    expect(ownedRecovery.status).toBe(200);
    expect(ownedRecovery.headers['cache-control']).toContain('no-store');
    expect(ownedRecovery.body.data).toMatchObject({ orderId: order.orderId, outcome: 'confirmed' });
    expect(
      await PurchaseEvent.countDocuments({
        orderId: order.orderId,
        eventType: 'purchase_accepted',
      }),
    ).toBe(1);
    expect(
      await checkoutService.finalizeOnline(order.orderId, payment.paymentId, evidence),
    ).toMatchObject({ orderId: order.orderId, status: 'confirmed' });
    expect(
      await PaymentEvent.countDocuments({ orderId: order.orderId, eventType: 'capture_verified' }),
    ).toBe(1);
    const onlineFulfillment = await Fulfillment.findOne({ orderId: order.orderId })
      .sort({ deliveryDate: 1, slot: 1 })
      .lean();
    let onlineVersion = onlineFulfillment.__v;
    const concurrentFulfillments = await Fulfillment.find({ orderId: order.orderId })
      .sort({ deliveryDate: 1, slot: 1 })
      .limit(2)
      .lean();
    let differentFulfillmentReads = 0;
    let releaseDifferentFulfillmentRace;
    const differentFulfillmentBarrier = new Promise((resolve) => {
      releaseDifferentFulfillmentRace = resolve;
    });
    const concurrentLifecycle = createFulfillmentLifecycleService({
      afterFulfillmentRead: async () => {
        differentFulfillmentReads += 1;
        if (differentFulfillmentReads === 2) releaseDifferentFulfillmentRace();
        if (differentFulfillmentReads <= 2) await differentFulfillmentBarrier;
      },
    });
    const differentFulfillmentRace = await Promise.all(
      concurrentFulfillments.map((fulfillment) =>
        concurrentLifecycle.transition(
          {
            fulfillmentId: fulfillment.fulfillmentId,
            operationId: randomUUID(),
            expectedVersion: fulfillment.__v,
            status: 'preparing',
          },
          admin.user._id,
        ),
      ),
    );
    expect(differentFulfillmentReads).toBeGreaterThanOrEqual(2);
    expect(differentFulfillmentRace.every((result) => !result.idempotent)).toBe(true);
    expect(await Order.findOne({ orderId: order.orderId }).lean()).toMatchObject({
      status: 'in_progress',
    });
    onlineVersion = (await Fulfillment.findById(onlineFulfillment._id).lean()).__v;
    for (const status of ['prepared', 'packed', 'out_for_delivery', 'delivered']) {
      const operational = await adminCall(
        'patch',
        `/api/v1/admin/fulfillments/${onlineFulfillment.fulfillmentId}/status`,
      ).send({ operationId: randomUUID(), expectedVersion: onlineVersion, status });
      expect(operational.status, JSON.stringify(operational.body)).toBe(200);
      onlineVersion += 1;
    }
    expect(await Fulfillment.findById(onlineFulfillment._id).lean()).toMatchObject({
      status: 'delivered',
      productionCommittedAt: expect.any(Date),
    });
    expect(await Order.findOne({ orderId: order.orderId }).lean()).toMatchObject({
      status: 'in_progress',
      paymentState: 'captured',
    });
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: order.orderId,
        eventType: 'committed',
        fulfillmentId: onlineFulfillment.fulfillmentId,
      }),
    ).toBeGreaterThan(0);
    expect(
      await FulfillmentEvent.countDocuments({ fulfillmentId: onlineFulfillment.fulfillmentId }),
    ).toBe(5);
  }, 180_000);

  it('rejects an oversized fulfillment candidate inside purchase orchestration and rolls back staged order writes', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-bson-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const cartBefore = await Cart.findOne({ customerId: customer.user._id }).lean();
    const sequenceValue = async () =>
      (
        await OrderSequence.aggregate([{ $group: { _id: null, total: { $sum: '$nextSequence' } } }])
      ).at(0)?.total ?? 0;
    const sequenceBeforeRejection = await sequenceValue();
    const oversizedOrderModel = modelWithOversizedCandidate(Order, ORDER_BSON_MAX_BYTES + 1);
    const oversizedFulfillmentModel = modelWithOversizedCandidate(
      Fulfillment,
      FULFILLMENT_BSON_MAX_BYTES + 1,
    );
    const guardedOptions = {
      cartService,
      deliveryService,
      clock: () => clock,
      onlineProviderReady: true,
      financialConfiguration: () => ({
        taxTreatment: 'configured',
        taxConfigurationVersion: 'synthetic-test-v1',
      }),
    };
    const idempotencyKey = randomUUID().replaceAll('-', '');
    await expect(
      createCheckoutService({
        ...guardedOptions,
        models: { Order: oversizedOrderModel },
      }).submit(customer.user._id, idempotencyKey, confirmation),
    ).rejects.toThrow(/Order exceeds the supported BSON size/u);

    expect(await Order.countDocuments()).toBe(0);
    expect(await Fulfillment.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await PaymentEvent.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
    expect(await CapacityAllocationEvent.countDocuments()).toBe(0);
    expect(await CapacityAuthority.countDocuments({ reservedQuantity: { $gt: 0 } })).toBe(0);
    expect(await CapacityAuthority.countDocuments({ consumedQuantity: { $gt: 0 } })).toBe(0);
    expect(await PurchaseSubmission.countDocuments()).toBe(0);
    expect(await PurchaseEvent.countDocuments()).toBe(0);
    expect(await sequenceValue()).toBe(sequenceBeforeRejection);
    expect(
      await CheckoutConfirmation.countDocuments({
        confirmationId: confirmation.confirmationId,
        state: 'issued',
      }),
    ).toBe(1);
    const cartAfter = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(cartAfter.lines).toEqual(cartBefore.lines);
    expect(cartAfter.purchaseProtection).toBeNull();

    await expect(
      createCheckoutService({
        ...guardedOptions,
        models: { Fulfillment: oversizedFulfillmentModel },
      }).submit(customer.user._id, idempotencyKey, confirmation),
    ).rejects.toThrow(/Fulfillment exceeds the supported BSON size/u);
    expect(await Order.countDocuments()).toBe(0);
    expect(await Fulfillment.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await PaymentEvent.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
    expect(await CapacityAllocationEvent.countDocuments()).toBe(0);
    expect(await CapacityAuthority.countDocuments({ reservedQuantity: { $gt: 0 } })).toBe(0);
    expect(await CapacityAuthority.countDocuments({ consumedQuantity: { $gt: 0 } })).toBe(0);
    expect(await PurchaseSubmission.countDocuments()).toBe(0);
    expect(await PurchaseEvent.countDocuments()).toBe(0);
    expect(await sequenceValue()).toBe(sequenceBeforeRejection);
    expect(
      await CheckoutConfirmation.countDocuments({
        confirmationId: confirmation.confirmationId,
        state: 'issued',
      }),
    ).toBe(1);
    const cartAfterFulfillmentRejection = await Cart.findOne({
      customerId: customer.user._id,
    }).lean();
    expect(cartAfterFulfillmentRejection.lines).toEqual(cartBefore.lines);
    expect(cartAfterFulfillmentRejection.purchaseProtection).toBeNull();

    const retry = await checkoutService.submit(customer.user._id, idempotencyKey, confirmation);
    expect(retry.status).toBe('pending_payment');
    expect(await Order.countDocuments()).toBe(1);
    expect(await sequenceValue()).toBe(sequenceBeforeRejection + 1);
    expect(await Fulfillment.countDocuments({ orderId: retry.orderId })).toBe(1);
    expect(await Payment.countDocuments({ orderId: retry.orderId })).toBe(1);
    expect(await CapacityAllocation.countDocuments({ orderId: retry.orderId })).toBeGreaterThan(0);
    expect(
      await CheckoutConfirmation.countDocuments({
        confirmationId: confirmation.confirmationId,
        state: 'consumed',
      }),
    ).toBe(1);
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection,
    ).toMatchObject({ orderId: retry.orderId });
  }, 30_000);

  it('serializes overlapping duplicate online submissions and replays the pending purchase', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-concurrent-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    let arrivals = 0;
    let release;
    const overlap = new Promise((resolve) => {
      release = resolve;
    });
    beforePurchaseTransactionHook = async () => {
      arrivals += 1;
      if (arrivals === 2) release();
      await overlap;
    };
    const key = randomUUID().replaceAll('-', '');
    const attempts = await Promise.allSettled([
      checkoutService.submit(customer.user._id, key, confirmation),
      checkoutService.submit(customer.user._id, key, confirmation),
    ]);
    beforePurchaseTransactionHook = async () => {};
    expect(arrivals).toBe(2);
    const recovered = await checkoutService.submit(customer.user._id, key, confirmation);
    expect(recovered.status).toBe('pending_payment');
    expect(await Order.countDocuments()).toBe(1);
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(1);
    expect(await PurchaseSubmission.countDocuments()).toBe(1);
    expect(await Payment.countDocuments()).toBe(1);
    expect(await Fulfillment.countDocuments({ orderId: recovered.orderId })).toBe(1);
    expect(await PurchaseEvent.countDocuments({ orderId: recovered.orderId })).toBe(1);
    expect(await CapacityAllocation.countDocuments({ orderId: recovered.orderId })).toBe(1);
    expect(await CapacityAllocationEvent.countDocuments({ orderId: recovered.orderId })).toBe(1);
    expect(
      await CheckoutConfirmation.countDocuments({
        confirmationId: confirmation.confirmationId,
        state: 'consumed',
      }),
    ).toBe(1);
    const resultIds = attempts
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value.orderId);
    expect(resultIds.every((orderId) => orderId === recovered.orderId)).toBe(true);
    const protectedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(protectedCart.lines).toHaveLength(1);
    expect(protectedCart.purchaseProtection.orderId).toBe(recovered.orderId);
    const numbers = await Order.distinct('orderNumber');
    expect(numbers).toHaveLength(1);
  }, 30_000);

  it('recovers online initiation after the transaction committed but its result was lost', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-unknown-commit-policy-0001',
    );
    const { client, confirmation } = await readyDailyReview('online');
    const idempotencyKey = randomUUID().replaceAll('-', '');
    let loseCommittedResult = true;
    const uncertainCommitService = createCheckoutService({
      cartService: checkoutService.cart,
      deliveryService,
      clock: () => clock,
      onlineProviderReady: true,
      financialConfiguration: () => ({
        taxTreatment: 'configured',
        taxConfigurationVersion: 'synthetic-test-v1',
      }),
      transaction: async (work) => {
        const committedResult = await withCatalogTransaction(work);
        if (loseCommittedResult) {
          loseCommittedResult = false;
          const error = new Error('Commit completed; application acknowledgement was lost.');
          error.hasErrorLabel = (label) => label === 'UnknownTransactionCommitResult';
          throw error;
        }
        return committedResult;
      },
    });
    const result = await uncertainCommitService.submit(
      customer.user._id,
      idempotencyKey,
      confirmation,
    );
    expect(result).toMatchObject({ status: 'pending_payment', outcome: 'pending_payment' });
    expect(await Order.countDocuments()).toBe(1);
    expect(await PurchaseSubmission.countDocuments()).toBe(1);
    expect(await Payment.countDocuments()).toBe(1);
    expect(await PurchaseEvent.countDocuments({ orderId: result.orderId })).toBe(1);
    expect(await CapacityAllocation.countDocuments({ orderId: result.orderId })).toBe(1);
    const orderNumber = (await Order.findOne({ orderId: result.orderId }).lean()).orderNumber;
    expect(orderNumber).toMatch(/^GM-20261220-\d{6}$/u);
    const recovered = await client.get(`/api/v1/users/me/purchases/${result.orderId}`);
    expect(recovered.status).toBe(200);
    expect(recovered.headers['cache-control']).toContain('no-store');
    expect(recovered.body.data).toMatchObject({
      orderId: result.orderId,
      outcome: 'pending_payment',
    });
    clock = new Date(clock.getTime() + 6 * 60_000);
    const replay = await uncertainCommitService.submit(
      customer.user._id,
      idempotencyKey,
      confirmation,
    );
    expect(replay.orderId).toBe(result.orderId);
    expect(await Order.countDocuments()).toBe(1);
    expect((await Order.findOne({ orderId: result.orderId }).lean()).orderNumber).toBe(orderNumber);
  }, 30_000);

  it('recovers online initiation after commit acknowledgement loss without extending reservation', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-online-unknown-commit-policy-0001',
    );
    const { client, confirmation } = await readyDailyReview('online');
    const idempotencyKey = randomUUID().replaceAll('-', '');
    let loseCommittedResult = true;
    const uncertainCommitService = createCheckoutService({
      cartService: checkoutService.cart,
      deliveryService,
      clock: () => clock,
      onlineProviderReady: true,
      financialConfiguration: () => ({
        taxTreatment: 'configured',
        taxConfigurationVersion: 'synthetic-test-v1',
      }),
      transaction: async (work) => {
        const committedResult = await withCatalogTransaction(work);
        if (loseCommittedResult) {
          loseCommittedResult = false;
          const error = new Error('Online initiation committed; response was lost.');
          error.hasErrorLabel = (label) => label === 'UnknownTransactionCommitResult';
          throw error;
        }
        return committedResult;
      },
    });
    const pending = await uncertainCommitService.submit(
      customer.user._id,
      idempotencyKey,
      confirmation,
    );
    expect(pending).toMatchObject({ status: 'pending_payment', outcome: 'pending_payment' });
    const order = await Order.findOne({ orderId: pending.orderId }).lean();
    expect(await Order.countDocuments()).toBe(1);
    expect(await PurchaseSubmission.countDocuments()).toBe(1);
    expect(await Payment.countDocuments({ orderId: order.orderId })).toBe(1);
    const allocation = await CapacityAllocation.findOne({ orderId: order.orderId }).lean();
    expect(allocation.reservedQuantity).toBe(allocation.demandQuantity);
    expect(allocation.consumedQuantity).toBe(0);
    expect(
      allocation.reservationExpiresAt.getTime() - allocation.reservationStartedAt.getTime(),
    ).toBe(600_000);
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(1);
    const recovery = await client.get(`/api/v1/users/me/purchases/${order.orderId}`);
    expect(recovery.status).toBe(200);
    expect(recovery.body.data).toMatchObject({
      orderId: order.orderId,
      outcome: 'pending_payment',
    });
    clock = new Date(clock.getTime() + 6 * 60_000);
    const replay = await uncertainCommitService.submit(
      customer.user._id,
      idempotencyKey,
      confirmation,
    );
    expect(replay.orderId).toBe(order.orderId);
    expect(await Order.countDocuments()).toBe(1);
    expect(
      (await CapacityAllocation.findOne({ orderId: order.orderId }).lean()).reservationExpiresAt,
    ).toEqual(allocation.reservationExpiresAt);
    expect(
      await client
        .get('/api/v1/users/me/purchases/active')
        .then((response) => response.body.data.active),
    ).toBe(true);
  }, 30_000);

  it('allows only one of two overlapping online initiations for the same customer', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-payment-race-policy-0001',
    );
    const { client, confirmation: codConfirmation } = await readyDailyReview('online');
    const cart = await client.get('/api/v1/users/me/cart');
    const onlineReview = await client
      .post('/api/v1/users/me/checkout/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', cart.headers.etag)
      .send({});
    expect(onlineReview.status, JSON.stringify(onlineReview.body)).toBe(200);
    expect(onlineReview.body.data.state).toBe('ready_for_confirmation');
    const onlineConfirmation = {
      confirmationId: onlineReview.body.data.confirmation.confirmationId,
      confirmationToken: onlineReview.body.data.confirmation.token,
    };
    let arrivals = 0;
    let release;
    const overlap = new Promise((resolve) => {
      release = resolve;
    });
    beforePurchaseTransactionHook = async () => {
      arrivals += 1;
      if (arrivals === 2) release();
      await overlap;
    };
    const results = await Promise.allSettled([
      checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), codConfirmation),
      checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        onlineConfirmation,
      ),
    ]);
    beforePurchaseTransactionHook = async () => {};
    expect(arrivals).toBe(2);
    const orders = await Order.find({ customerId: customer.user._id }).lean();
    expect(orders).toHaveLength(1);
    expect(await Payment.countDocuments()).toBe(1);
    expect(await Fulfillment.countDocuments({ orderId: orders[0].orderId })).toBe(1);
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(
      orders[0].status === 'pending_payment' ? 1 : 0,
    );
    expect(orders[0].status).toMatch(/^(confirmed|pending_payment)$/u);
    expect(await CapacityAllocation.countDocuments({ orderId: orders[0].orderId })).toBe(1);
    const [authority] = await CapacityAuthority.find({ productId: products[0].product._id }).lean();
    expect(authority.reservedQuantity + authority.consumedQuantity).toBe(1);
    expect(authority.reservedQuantity).toBe(orders[0].status === 'pending_payment' ? 1 : 0);
    expect(authority.consumedQuantity).toBe(orders[0].status === 'confirmed' ? 1 : 0);
    expect(await PurchaseSubmission.countDocuments()).toBe(1);
    expect(await PurchaseEvent.countDocuments({ orderId: orders[0].orderId })).toBe(1);
    expect(await Order.distinct('orderNumber')).toHaveLength(1);
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    if (orders[0].status === 'pending_payment') {
      expect(
        await Cart.countDocuments({
          customerId: customer.user._id,
          'purchaseProtection.orderId': orders[0].orderId,
        }),
      ).toBe(1);
    } else {
      expect(
        await Cart.countDocuments({ customerId: customer.user._id, purchaseProtection: null }),
      ).toBe(1);
    }
  }, 30_000);

  it('deduplicates overlapping submissions with distinct keys for one confirmation', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-confirmation-race-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    let arrivals = 0;
    let release;
    const overlap = new Promise((resolve) => {
      release = resolve;
    });
    beforePurchaseTransactionHook = async () => {
      arrivals += 1;
      if (arrivals === 2) release();
      await overlap;
    };
    const attempts = await Promise.allSettled(
      [0, 1].map(() =>
        checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), confirmation),
      ),
    );
    beforePurchaseTransactionHook = async () => {};
    expect(arrivals).toBe(2);
    const orders = await Order.find().lean();
    expect(orders).toHaveLength(1);
    const orderId = orders[0].orderId;
    expect(attempts.some((row) => row.status === 'fulfilled')).toBe(true);
    expect(
      attempts
        .filter((row) => row.status === 'fulfilled')
        .every((row) => row.value.orderId === orderId),
    ).toBe(true);
    expect(await PurchaseSubmission.countDocuments({ orderId })).toBe(1);
    expect(await Payment.countDocuments({ orderId })).toBe(1);
    expect(await Fulfillment.countDocuments({ orderId })).toBe(1);
    expect(await CapacityAllocation.countDocuments({ orderId })).toBe(1);
    expect(await PurchaseEvent.countDocuments({ orderId, eventType: 'purchase_pending' })).toBe(1);
    expect(await Order.distinct('orderNumber')).toHaveLength(1);
    expect(
      await CheckoutConfirmation.countDocuments({ confirmationId: confirmation.confirmationId }),
    ).toBe(1);
  }, 30_000);

  it('allows at most one of two overlapping online initiations with different confirmations', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-online-online-race-policy-0001',
    );
    const { client, confirmation: firstConfirmation } = await readyDailyReview('online');
    const cart = await client.get('/api/v1/users/me/cart');
    const secondReview = await client
      .post('/api/v1/users/me/checkout/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', cart.headers.etag)
      .send({});
    expect(secondReview.status, JSON.stringify(secondReview.body)).toBe(200);
    const secondConfirmation = {
      confirmationId: secondReview.body.data.confirmation.confirmationId,
      confirmationToken: secondReview.body.data.confirmation.token,
    };
    let arrivals = 0;
    let release;
    const overlap = new Promise((resolve) => {
      release = resolve;
    });
    beforePurchaseTransactionHook = async () => {
      arrivals += 1;
      if (arrivals === 2) release();
      await overlap;
    };
    const attempts = await Promise.allSettled([
      checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        firstConfirmation,
      ),
      checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        secondConfirmation,
      ),
    ]);
    beforePurchaseTransactionHook = async () => {};
    expect(arrivals).toBe(2);
    const orders = await Order.find({ customerId: customer.user._id }).lean();
    expect(orders).toHaveLength(1);
    const order = orders[0];
    expect(order.status).toBe('pending_payment');
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(1);
    expect(await PurchaseSubmission.countDocuments()).toBe(1);
    expect(await Payment.countDocuments({ orderId: order.orderId })).toBe(1);
    expect(await Fulfillment.countDocuments({ orderId: order.orderId })).toBe(1);
    const allocation = await CapacityAllocation.findOne({ orderId: order.orderId }).lean();
    expect(allocation.reservedQuantity).toBe(allocation.demandQuantity);
    expect(allocation.consumedQuantity).toBe(0);
    const protectedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(protectedCart.purchaseProtection.orderId).toBe(order.orderId);
    const blocked = await checkoutService
      .submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        attempts.find((row) => row.status === 'rejected')?.reason?.details?.confirmation ??
          (order.checkoutConfirmationId === firstConfirmation.confirmationId
            ? secondConfirmation
            : firstConfirmation),
      )
      .catch((error) => error);
    expect(blocked).toMatchObject({
      code: expect.stringMatching(
        /CHECKOUT_CONFIRMATION_STALE|PURCHASE_ALREADY_PENDING|CART_VERSION_CONFLICT/u,
      ),
    });
  });

  it('rejects cancellation confirmation tampering, foreign actors, expiry and stale fulfillment versions', async () => {
    const accepted = await acceptPurchase('online');
    const line = accepted.order.termsSnapshot.lines[0];
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    const confirmationInput = {
      confirmationId: preview.confirmation.confirmationId,
      confirmationToken: preview.confirmation.token,
    };
    const otherCustomer = await makePrincipal('customer');
    await expect(
      cancellationService.confirm(
        confirmationInput,
        otherCustomer.user._id,
        'customer',
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'CANCELLATION_CONFIRMATION_INVALID' });
    await expect(
      cancellationService.confirm(
        { ...confirmationInput, confirmationToken: `${preview.confirmation.token}x` },
        customer.user._id,
        'customer',
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'CANCELLATION_CONFIRMATION_INVALID' });
    clock = new Date(preview.confirmation.expiresAt);
    await expect(
      cancellationService.confirm(confirmationInput, customer.user._id, 'customer', randomUUID()),
    ).rejects.toMatchObject({ code: 'CANCELLATION_CONFIRMATION_EXPIRED' });
    const currentOrder = await Order.findOne({ orderId: accepted.orderId }).lean();
    const fresh = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: currentOrder.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    const fulfillment = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    await createFulfillmentLifecycleService({ clock: () => clock }).commitProduction(
      {
        fulfillmentId: fulfillment.fulfillmentId,
        operationId: randomUUID(),
        expectedVersion: fulfillment.__v,
        reasonCode: 'procurement_committed',
        note: 'Commit production after cancellation preview.',
      },
      admin.user._id,
    );
    await expect(
      cancellationService.confirm(
        {
          confirmationId: fresh.confirmation.confirmationId,
          confirmationToken: fresh.confirmation.token,
        },
        customer.user._id,
        'customer',
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'CANCELLATION_VERSION_CONFLICT' });
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'confirmed',
    });
    expect(await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      consumedQuantity: 1,
      committedQuantity: 1,
      releasedQuantity: 0,
    });
  }, 60_000);

  it('recovers a committed cancellation when the transaction result acknowledgement is unknown', async () => {
    const accepted = await acceptPurchase('online');
    const order = accepted.order;
    let loseCommitAck = false;
    const uncertainCommitService = createCancellationService({
      clock: () => clock,
      transaction: async (callback) => {
        const result = await withCatalogTransaction(callback);
        if (!loseCommitAck) return result;
        loseCommitAck = false;
        const error = new Error('Injected unknown cancellation commit result.');
        error.hasErrorLabel = (label) => label === 'UnknownTransactionCommitResult';
        throw error;
      },
    });
    const line = order.termsSnapshot.lines[0];
    const preview = await uncertainCommitService.preview(
      {
        orderId: order.orderId,
        expectedOrderVersion: order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    const input = {
      confirmationId: preview.confirmation.confirmationId,
      confirmationToken: preview.confirmation.token,
    };
    const key = randomUUID().replaceAll('-', '');
    loseCommitAck = true;
    const recovered = await uncertainCommitService.confirm(
      input,
      customer.user._id,
      'customer',
      key,
    );
    const replay = await uncertainCommitService.confirm(input, customer.user._id, 'customer', key);
    expect(recovered).toMatchObject({
      orderId: order.orderId,
      orderStatus: 'cancelled',
      idempotent: true,
    });
    expect(replay).toMatchObject({ cancellationId: recovered.cancellationId, idempotent: true });
    expect(await Cancellation.countDocuments({ orderId: order.orderId })).toBe(1);
    expect(await FinancialAdjustment.countDocuments({ orderId: order.orderId })).toBe(1);
    expect(await CancellationEvent.countDocuments({ orderId: order.orderId })).toBe(1);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: order.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(1);
  }, 60_000);

  it.each([
    { maxQuantity: 1, acceptedCount: 1 },
    { maxQuantity: 2, acceptedCount: 2 },
  ])(
    'serializes two customers against capacity $maxQuantity and permits $acceptedCount reservation(s)',
    async ({ maxQuantity, acceptedCount }) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        `checkout-cross-customer-policy-${maxQuantity}`,
      );
      const limit = await VariantCapacityLimit.findOne({
        productId: products[0].product._id,
        variantId: products[0].variantId,
        deliveryDate: '2026-12-21',
      });
      const updatedLimit = await adminCall(
        'patch',
        `/api/v1/admin/capacity-limits/${limit.limitId}`,
        limit.__v,
      ).send({ maxQuantity });
      expect(updatedLimit.status).toBe(200);
      const secondCustomer = await makePrincipal('customer');
      const reviews = await Promise.all([
        readyDailyReview('online', customer),
        readyDailyReview('online', secondCustomer),
      ]);
      let arrivals = 0;
      let release;
      const overlap = new Promise((resolve) => {
        release = resolve;
      });
      beforePurchaseTransactionHook = async () => {
        arrivals += 1;
        if (arrivals === 2) release();
        await overlap;
      };
      const attempts = await Promise.allSettled(
        reviews.map(({ confirmation }, index) =>
          checkoutService.submit(
            index === 0 ? customer.user._id : secondCustomer.user._id,
            randomUUID().replaceAll('-', ''),
            confirmation,
          ),
        ),
      );
      beforePurchaseTransactionHook = async () => {};
      expect(arrivals).toBe(2);
      let orders = await Order.find().lean();
      if (acceptedCount === 2 && orders.length === 1) {
        const winnerId = orders[0].customerId.toString();
        const loser = [customer, secondCustomer].find(
          (principal) => principal.user._id.toString() !== winnerId,
        );
        const loserClient = request.agent(app).set('Cookie', `gm_customer_access=${loser.token}`);
        const currentCart = await loserClient.get('/api/v1/users/me/cart');
        const refreshedReview = await loserClient
          .post('/api/v1/users/me/checkout/review')
          .set('Origin', origin)
          .set('X-CSRF-Token', loser.csrf)
          .set('If-Match', currentCart.headers.etag)
          .send({});
        expect(refreshedReview.status, JSON.stringify(refreshedReview.body)).toBe(200);
        expect(refreshedReview.body.data.state).toBe('ready_for_confirmation');
        const retry = await checkoutService.submit(
          loser.user._id,
          randomUUID().replaceAll('-', ''),
          {
            confirmationId: refreshedReview.body.data.confirmation.confirmationId,
            confirmationToken: refreshedReview.body.data.confirmation.token,
          },
        );
        expect(retry.status).toBe('pending_payment');
        orders = await Order.find().lean();
      }
      expect(
        orders,
        JSON.stringify(
          attempts.map((attempt) => ({
            status: attempt.status,
            code: attempt.reason?.code,
            message: attempt.reason?.message,
          })),
        ),
      ).toHaveLength(acceptedCount);
      expect(attempts.some((attempt) => attempt.status === 'fulfilled')).toBe(true);
      const authority = await CapacityAuthority.findOne({
        productId: products[0].product._id,
        variantId: products[0].variantId,
        deliveryDate: '2026-12-21',
      }).lean();
      expect(authority.reservedQuantity + authority.consumedQuantity).toBe(acceptedCount);
      expect(authority.reservedQuantity + authority.consumedQuantity).toBeLessThanOrEqual(
        maxQuantity,
      );
      const allocations = await CapacityAllocation.find({ authorityId: authority._id }).lean();
      expect(allocations).toHaveLength(acceptedCount);
      expect(authority.consumedQuantity).toBe(0);
      expect(allocations.reduce((sum, row) => sum + row.consumedQuantity, 0)).toBe(0);
      expect(allocations.reduce((sum, row) => sum + row.reservedQuantity, 0)).toBe(
        authority.reservedQuantity,
      );
      expect(await Payment.countDocuments()).toBe(acceptedCount);
      expect(await Fulfillment.countDocuments()).toBe(acceptedCount);
      expect(await PurchaseEvent.countDocuments({ eventType: 'purchase_pending' })).toBe(
        acceptedCount,
      );
      expect(await Order.distinct('orderNumber')).toHaveLength(acceptedCount);
      for (const principal of [customer, secondCustomer]) {
        const ownOrder = orders.find(
          (order) => String(order.customerId) === String(principal.user._id),
        );
        const ownCart = await Cart.findOne({ customerId: principal.user._id }).lean();
        if (ownOrder) {
          expect(ownCart.lines).toHaveLength(1);
          expect(ownCart.purchaseProtection.orderId).toBe(ownOrder.orderId);
        } else {
          expect(ownCart.lines).toHaveLength(1);
          expect(ownCart.purchaseProtection).toBeNull();
        }
      }
    },
    30_000,
  );

  it('rolls back every online initiation stage and safely retries the same confirmation', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-online-rollback-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    for (const stage of [
      'after_purchase_snapshots',
      'after_order_insert',
      'after_fulfillment_persistence',
      'after_capacity_reservation',
      'after_payment_persistence',
      'after_cart_protection',
      'after_submission_identity',
      'after_confirmation_consumption',
      'after_acceptance_event',
      'after_audit_record',
    ]) {
      injectedPurchaseStage = stage;
      await expect(
        checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), confirmation),
      ).rejects.toThrow(`Injected checkout failure at ${stage}`);
      injectedPurchaseStage = null;
      expect(await PurchaseSnapshotBucket.countDocuments()).toBe(0);
      expect(await Order.countDocuments()).toBe(0);
      expect(await Fulfillment.countDocuments()).toBe(0);
      expect(await Payment.countDocuments()).toBe(0);
      expect(await PaymentEvent.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
      expect(await CapacityAllocationEvent.countDocuments()).toBe(0);
      expect(await PurchaseSubmission.countDocuments()).toBe(0);
      expect(await PurchaseEvent.countDocuments()).toBe(0);
      const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
      expect(cart.purchaseProtection).toBeNull();
      expect(cart.lines).toHaveLength(1);
      expect(
        await CheckoutConfirmation.findOne({ confirmationId: confirmation.confirmationId }).lean(),
      ).toMatchObject({ state: 'issued', orderId: null });
      const authority = await CapacityAuthority.findOne({
        productId: products[0].product._id,
      }).lean();
      expect(authority).toMatchObject({ reservedQuantity: 0, consumedQuantity: 0 });
    }
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    expect(pending).toMatchObject({ status: 'pending_payment' });
    expect(await Order.countDocuments()).toBe(1);
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(1);
  }, 30_000);

  it('rolls back online finalization stages and retries to exactly one acceptance', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-finalization-rollback-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    const evidence = {
      verified: true,
      amountPaise: payment.amountPaise,
      currency: 'INR',
      capturedAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
      verifiedAt: new Date(allocation.reservationExpiresAt.getTime() + 60_000),
      referenceDigest: randomUUID(),
    };
    for (const stage of [
      'after_finalization_capacity_conversion',
      'after_finalization_payment_state',
      'after_finalization_order_confirmation',
      'after_finalization_fulfillment_activation',
      'after_finalization_cart_consumption',
      'after_finalization_payment_event',
      'after_finalization_acceptance_event',
      'after_finalization_audit_record',
    ]) {
      injectedPurchaseStage = stage;
      await expect(
        checkoutService.finalizeOnline(pending.orderId, payment.paymentId, evidence),
      ).rejects.toThrow(`Injected checkout failure at ${stage}`);
      injectedPurchaseStage = null;
      expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
        status: 'pending_payment',
        paymentState: 'pending',
        activeCustomerId: customer.user._id,
      });
      expect(await Payment.findOne({ paymentId: payment.paymentId }).lean()).toMatchObject({
        status: 'pending',
        verificationEvidenceDigest: null,
      });
      expect(
        await Fulfillment.countDocuments({ orderId: pending.orderId, status: 'planned' }),
      ).toBe(1);
      expect(
        await Fulfillment.countDocuments({ orderId: pending.orderId, status: 'scheduled' }),
      ).toBe(0);
      expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
        reservedQuantity: 1,
        consumedQuantity: 0,
      });
      expect(
        await CapacityAuthority.findOne({ productId: products[0].product._id }).lean(),
      ).toMatchObject({
        reservedQuantity: 1,
        consumedQuantity: 0,
      });
      expect(
        await PaymentEvent.countDocuments({
          orderId: pending.orderId,
          eventType: 'capture_verified',
        }),
      ).toBe(0);
      expect(
        await PurchaseEvent.countDocuments({
          orderId: pending.orderId,
          eventType: 'purchase_accepted',
        }),
      ).toBe(0);
      expect(
        (await PurchaseSubmission.findOne({ orderId: pending.orderId }).lean()).cartConsumption,
      ).toBe('protected');
      expect(
        (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection.orderId,
      ).toBe(pending.orderId);
    }
    const accepted = await checkoutService.finalizeOnline(
      pending.orderId,
      payment.paymentId,
      evidence,
    );
    expect(accepted.status).toBe('confirmed');
    expect(await Order.countDocuments({ status: 'confirmed' })).toBe(1);
    expect(
      await PurchaseEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_accepted',
      }),
    ).toBe(1);
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'capture_verified',
      }),
    ).toBe(1);
    expect(
      await CapacityAllocation.countDocuments({
        orderId: pending.orderId,
        reservedQuantity: 0,
        consumedQuantity: 1,
      }),
    ).toBe(1);
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection,
    ).toBeNull();
  }, 30_000);

  it('finalizes the same online capture concurrently with one persisted acceptance', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-concurrent-finalize-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    const evidence = {
      verified: true,
      amountPaise: payment.amountPaise,
      currency: 'INR',
      capturedAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
      verifiedAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
      referenceDigest: 'same-captured-reference',
    };
    let arrivals = 0;
    let release;
    const overlap = new Promise((resolve) => {
      release = resolve;
    });
    beforeFinalizationTransactionHook = async () => {
      arrivals += 1;
      if (arrivals === 2) release();
      await overlap;
    };
    const results = await Promise.allSettled([
      checkoutService.finalizeOnline(pending.orderId, payment.paymentId, evidence),
      checkoutService.finalizeOnline(pending.orderId, payment.paymentId, evidence),
    ]);
    beforeFinalizationTransactionHook = async () => {};
    beforePurchaseResolutionTransactionHook = async () => {};
    expect(arrivals).toBe(2);
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    expect(await Order.countDocuments({ orderId: pending.orderId, status: 'confirmed' })).toBe(1);
    expect(
      await Fulfillment.countDocuments({ orderId: pending.orderId, status: 'scheduled' }),
    ).toBe(1);
    expect(await Payment.countDocuments({ orderId: pending.orderId, status: 'captured' })).toBe(1);
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'capture_verified',
      }),
    ).toBe(1);
    expect(
      await PurchaseEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_accepted',
      }),
    ).toBe(1);
    expect(
      await CapacityAllocation.countDocuments({
        orderId: pending.orderId,
        reservedQuantity: 0,
        consumedQuantity: 1,
      }),
    ).toBe(1);
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(0);
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(0);
  }, 30_000);

  it.each([-1, 0, 1])(
    'applies the exclusive capture deadline in checkout finalization at offset %i ms',
    async (offsetMs) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        `checkout-capture-boundary-policy-${offsetMs}`,
      );
      const { confirmation } = await readyDailyReview('online');
      const pending = await checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        confirmation,
      );
      const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
      const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
      const capturedAt = new Date(allocation.reservationExpiresAt.getTime() + offsetMs);
      clock = new Date(Math.max(clock.getTime(), capturedAt.getTime()));
      const outcome = await checkoutService.finalizeOnline(pending.orderId, payment.paymentId, {
        verified: true,
        amountPaise: payment.amountPaise,
        currency: 'INR',
        capturedAt,
        verifiedAt: clock,
        referenceDigest: `capture-boundary-${offsetMs}`,
      });
      if (offsetMs < 0) {
        expect(outcome.status).toBe('confirmed');
        expect(await Order.countDocuments({ orderId: pending.orderId, status: 'confirmed' })).toBe(
          1,
        );
        expect(
          await CapacityAllocation.countDocuments({
            orderId: pending.orderId,
            reservedQuantity: 0,
            consumedQuantity: 1,
          }),
        ).toBe(1);
        expect(await Payment.countDocuments({ orderId: pending.orderId, status: 'captured' })).toBe(
          1,
        );
      } else {
        expect(outcome.status).toBe('pending_payment');
        expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
          status: 'pending_payment',
          paymentState: 'reconciliation_required',
          activeCustomerId: customer.user._id,
        });
        expect(
          await Payment.countDocuments({
            orderId: pending.orderId,
            status: 'reconciliation_required',
          }),
        ).toBe(1);
        expect(
          await PaymentEvent.countDocuments({
            orderId: pending.orderId,
            eventType: 'capture_observed',
            reasonCode: 'PAYMENT_RESERVATION_EXPIRED',
          }),
        ).toBe(1);
        expect(
          await CapacityAllocation.countDocuments({
            orderId: pending.orderId,
            reservedQuantity: 1,
            consumedQuantity: 0,
          }),
        ).toBe(1);
        expect(
          (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection.orderId,
        ).toBe(pending.orderId);
      }
    },
  );

  it('finalizes a timely verified capture received after reservation expiry and ordinary cutoff', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-delayed-capture-policy-0001',
    );
    clock = new Date('2026-12-20T18:25:00.000Z');
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    const capturedAt = new Date('2026-12-20T18:32:00.000Z');
    expect(capturedAt.getTime()).toBeGreaterThan(new Date('2026-12-20T18:30:00.000Z').getTime());
    expect(capturedAt.getTime()).toBeLessThan(allocation.reservationExpiresAt.getTime());
    clock = new Date(allocation.reservationExpiresAt.getTime() + 1);
    const finalized = await checkoutService.finalizeOnline(pending.orderId, payment.paymentId, {
      verified: true,
      amountPaise: payment.amountPaise,
      currency: 'INR',
      capturedAt,
      verifiedAt: clock,
      referenceDigest: 'captured-before-deadline-notified-later',
    });
    expect(finalized.status).toBe('confirmed');
    expect(await Order.countDocuments({ orderId: pending.orderId, status: 'confirmed' })).toBe(1);
    expect(
      await CapacityAllocation.countDocuments({
        orderId: pending.orderId,
        reservedQuantity: 0,
        consumedQuantity: 1,
      }),
    ).toBe(1);
  }, 30_000);

  it('records verified amount and currency mismatches without accepting the purchase', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-capture-mismatch-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    const badEvidence = {
      verified: true,
      amountPaise: payment.amountPaise + 1,
      currency: 'USD',
      capturedAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
      verifiedAt: clock,
      referenceDigest: 'wrong-amount-and-currency',
    };
    const exception = await checkoutService.finalizeOnline(
      pending.orderId,
      payment.paymentId,
      badEvidence,
    );
    expect(exception.status).toBe('pending_payment');
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'reconciliation_required',
      activeCustomerId: customer.user._id,
    });
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'capture_observed',
        reasonCode: 'PAYMENT_CAPTURE_MISMATCH',
      }),
    ).toBe(1);
    expect(
      await CapacityAllocation.countDocuments({
        orderId: pending.orderId,
        reservedQuantity: 1,
        consumedQuantity: 0,
      }),
    ).toBe(1);
    await expect(
      checkoutService.finalizeOnline(pending.orderId, payment.paymentId, {
        ...badEvidence,
        verified: false,
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_EVIDENCE_INVALID' });
    await expect(
      checkoutService.finalizeOnline(pending.orderId, randomUUID(), {
        ...badEvidence,
        amountPaise: payment.amountPaise,
        currency: 'INR',
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(await Order.countDocuments()).toBe(1);
    expect(
      await CapacityAllocation.countDocuments({ orderId: pending.orderId, reservedQuantity: 1 }),
    ).toBe(1);
  }, 30_000);

  it('fails closed on allocation-counter drift during trusted finalization', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-counter-drift-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    await CapacityAuthority.collection.updateOne(
      { _id: allocation.authorityId },
      { $inc: { reservedQuantity: 1 } },
    );
    const result = await checkoutService.finalizeOnline(pending.orderId, payment.paymentId, {
      verified: true,
      amountPaise: payment.amountPaise,
      currency: 'INR',
      capturedAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
      verifiedAt: clock,
      referenceDigest: 'counter-drift-capture',
    });
    expect(result.status).toBe('pending_payment');
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'reconciliation_required',
    });
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        reasonCode: 'CAPACITY_COUNTER_DRIFT',
      }),
    ).toBe(1);
    expect(await CapacityAuthority.findById(allocation.authorityId).lean()).toMatchObject({
      reservedQuantity: 2,
      consumedQuantity: 0,
    });
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      reservedQuantity: 1,
      consumedQuantity: 0,
    });
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(1);
  }, 30_000);

  it('retains uncertain online payment protection after reservation expiry', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-uncertain-payment-policy-0001',
    );
    const { confirmation, client } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    clock = new Date(allocation.reservationExpiresAt.getTime() + 1);
    await checkoutService.markOnlineOutcomeUncertain(
      pending.orderId,
      payment.paymentId,
      randomUUID(),
    );
    const runner = createReservationExpiryRunner({
      processDuePurchases: checkoutService.processDuePurchases,
      scheduleTimeout: () => ({ unref() {} }),
      cancelTimeout: () => {},
      logger: { info() {}, error() {} },
    });
    runner.start();
    await runner.stop();
    expect(await Order.countDocuments({ activeCustomerId: customer.user._id })).toBe(1);
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'reconciliation_required',
    });
    expect(await Payment.findOne({ paymentId: payment.paymentId }).lean()).toMatchObject({
      status: 'reconciliation_required',
    });
    expect(
      (await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).reservedQuantity,
    ).toBe(1);
    expect(
      (await CapacityAuthority.findOne({ productId: products[0].product._id }).lean())
        .reservedQuantity,
    ).toBe(1);
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection.orderId,
    ).toBe(pending.orderId);
    const active = await client.get('/api/v1/users/me/purchases/active');
    expect(active.status).toBe(200);
    expect(active.body.data).toMatchObject({
      active: true,
      purchase: { orderId: pending.orderId, outcome: 'reconciliation_required' },
    });
    expect(await Order.countDocuments()).toBe(1);
  }, 30_000);

  it('runs authoritative expiry processing on schedule and releases capacity only once', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'runner-expiry-payment-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    clock = allocation.reservationExpiresAt;

    let releaseScheduled;
    const scheduledCycle = new Promise((resolve) => {
      releaseScheduled = resolve;
    });
    let timerCallback;
    const processDuePurchases = vi.fn(checkoutService.processDuePurchases);
    const runner = createReservationExpiryRunner({
      processDuePurchases,
      scheduleTimeout: (callback) => {
        timerCallback = callback;
        releaseScheduled();
        return { unref() {} };
      },
      cancelTimeout: () => {},
      logger: { info() {}, error() {} },
    });

    runner.start();
    await scheduledCycle;
    timerCallback();
    await runner.stop();

    expect(processDuePurchases).toHaveBeenCalledTimes(2);
    expect(processDuePurchases).toHaveBeenNthCalledWith(1, { batchSize: 100 });
    expect(processDuePurchases).toHaveBeenNthCalledWith(2, { batchSize: 100 });
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'expired',
      paymentState: 'failed',
    });
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      reservedQuantity: 0,
      releasedQuantity: allocation.demandQuantity,
    });
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'reservation_expired',
      }),
    ).toBe(1);
    expect(
      await PurchaseEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_expired',
      }),
    ).toBe(1);
  }, 30_000);

  it('blocks mutations of protected selections but permits unrelated cart changes', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-protected-mutations-policy-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    let cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const expected = { cartId: cart.cartId, version: cart.__v };
    const protectedLine = cart.lines[0];
    const operations = [
      {
        label: 'quantity increase',
        run: () =>
          checkoutService.cart.changeLine(
            customer.user._id,
            expected,
            randomUUID(),
            protectedLine.lineId,
            {
              quantity: protectedLine.quantity + 1,
            },
          ),
      },
      {
        label: 'removal',
        run: () =>
          checkoutService.cart.removeLine(
            customer.user._id,
            expected,
            randomUUID(),
            protectedLine.lineId,
          ),
      },
      {
        label: 'clear',
        run: () => checkoutService.cart.clear(customer.user._id, expected, randomUUID()),
      },
      {
        label: 'merge',
        run: () =>
          checkoutService.cart.addDaily(customer.user._id, expected, randomUUID(), {
            productId: String(protectedLine.productId),
            variantId: protectedLine.variantId,
            slot: protectedLine.slot,
            quantity: 1,
            commercialRevision: protectedLine.commercial.revision,
          }),
      },
      {
        label: 'commercial acknowledgment',
        run: () => {
          clock = new Date(clock.getTime() + 1);
          return checkoutService.cart.acknowledgeCommercial(
            customer.user._id,
            expected,
            randomUUID(),
            [{ lineId: protectedLine.lineId, revision: protectedLine.commercial.revision }],
          );
        },
      },
    ];
    for (const operation of operations)
      await expect(operation.run(), operation.label).rejects.toMatchObject({
        code: 'CART_SELECTION_PROTECTED',
      });
    const unrelated = await checkoutService.cart.addDaily(
      customer.user._id,
      expected,
      randomUUID(),
      {
        productId: String(products[1].product._id),
        variantId: products[1].variantId,
        slot: 'noon',
        quantity: 1,
        commercialRevision: revisions[1],
      },
    );
    cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const unrelatedLine = cart.lines.find(
      (line) => line.productId.toString() === String(products[1].product._id),
    );
    expect(unrelatedLine).toBeDefined();
    expect(cart.purchaseProtection.orderId).toBe(pending.orderId);
    const edited = await checkoutService.cart.changeLine(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      randomUUID(),
      unrelatedLine.lineId,
      { quantity: 2 },
    );
    cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(cart.lines.find((line) => line.lineId === protectedLine.lineId)).toMatchObject({
      quantity: protectedLine.quantity,
    });
    expect(cart.lines.find((line) => line.lineId === unrelatedLine.lineId)).toMatchObject({
      quantity: 2,
    });
    await checkoutService.cart.removeLine(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      randomUUID(),
      unrelatedLine.lineId,
    );
    cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(cart.lines.map((line) => line.lineId)).toEqual([protectedLine.lineId]);
    expect(cart.purchaseProtection.orderId).toBe(pending.orderId);
    expect(edited).toBeDefined();
    expect(unrelated).toBeDefined();
  }, 30_000);

  it.each(['online'])(
    'rejects stale %s acceptance when a real cart mutation wins during the transaction',
    async (paymentMethod) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        `checkout-cart-race-policy-${paymentMethod}`,
      );
      const { confirmation } = await readyDailyReview(paymentMethod);
      let entered;
      const transactionEntered = new Promise((resolve) => {
        entered = resolve;
      });
      let release;
      const hold = new Promise((resolve) => {
        release = resolve;
      });
      afterPurchaseAuthoritiesAcquiredHook = async () => {
        entered();
        await hold;
      };
      const submission = checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        confirmation,
      );
      let line;
      let barrierTimeout;
      try {
        const barrier = await Promise.race([
          transactionEntered.then(() => ({ entered: true })),
          submission.then(
            () => ({ submittedBeforeBarrier: true }),
            (error) => ({ submissionError: error }),
          ),
          new Promise((resolve) => {
            barrierTimeout = setTimeout(() => resolve({ timedOut: true }), 15_000);
          }),
        ]);
        clearTimeout(barrierTimeout);
        if (barrier.submissionError) throw barrier.submissionError;
        expect(barrier).toEqual({ entered: true });

        const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
        line = cart.lines[0];
        const mutation = await Promise.race([
          checkoutService.cart.changeLine(
            customer.user._id,
            { cartId: cart.cartId, version: cart.__v },
            randomUUID(),
            line.lineId,
            { quantity: line.quantity + 1 },
          ),
          new Promise((_, reject) => {
            barrierTimeout = setTimeout(
              () => reject(new Error('Cart mutation did not finish during the race window.')),
              15_000,
            );
          }),
        ]).finally(() => clearTimeout(barrierTimeout));
        expect(mutation).toBeDefined();
        release();
        await expect(submission).rejects.toMatchObject({
          code: expect.stringMatching(/CART_VERSION_CONFLICT|CART_SELECTION_CHANGED/u),
        });
      } finally {
        clearTimeout(barrierTimeout);
        release();
        afterPurchaseAuthoritiesAcquiredHook = async () => {};
        let cleanupTimeout;
        await Promise.race([
          submission.catch(() => {}),
          new Promise((resolve) => {
            cleanupTimeout = setTimeout(resolve, 15_000);
          }),
        ]).finally(() => clearTimeout(cleanupTimeout));
      }
      expect(await Order.countDocuments()).toBe(0);
      expect(await Fulfillment.countDocuments()).toBe(0);
      expect(await Payment.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
      expect(await PurchaseSubmission.countDocuments()).toBe(0);
      const changedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
      expect(changedCart.lines[0]).toMatchObject({
        lineId: line.lineId,
        quantity: line.quantity + 1,
      });
      expect(changedCart.purchaseProtection).toBeNull();
      expect(
        await CheckoutConfirmation.findOne({ confirmationId: confirmation.confirmationId }).lean(),
      ).toMatchObject({ state: 'issued', orderId: null });
      const authority = await CapacityAuthority.findOne({
        productId: products[0].product._id,
      }).lean();
      expect(authority).toMatchObject({ reservedQuantity: 0, consumedQuantity: 0 });
    },
  );

  it.each(['missing', 'expired', 'replacement', 'mismatch'])(
    'finalizes a valid capture safely when the original cart is %s',
    async (cartCondition) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        `checkout-cart-recovery-policy-${cartCondition}`,
      );
      const { confirmation } = await readyDailyReview('online');
      const pending = await checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        confirmation,
      );
      const originalCart = await Cart.findOne({ customerId: customer.user._id }).lean();
      if (cartCondition === 'missing') {
        await Cart.deleteOne({ _id: originalCart._id });
      } else if (cartCondition === 'expired') {
        await Cart.collection.updateOne(
          { _id: originalCart._id },
          { $set: { expiresAt: new Date(clock.getTime() - 1) } },
        );
      } else if (cartCondition === 'replacement') {
        await Cart.deleteOne({ _id: originalCart._id });
        const { _id: _oldId, __v: _version, ...replacement } = originalCart;
        await Cart.create({
          ...replacement,
          cartId: randomUUID(),
          purchaseProtection: null,
          expiresAt: new Date(clock.getTime() + 60 * 60_000),
        });
      } else {
        await Cart.collection.updateOne(
          { _id: originalCart._id },
          { $set: { 'purchaseProtection.lines.0.digest': 'f'.repeat(64) } },
        );
      }
      const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
      const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
      const evidence = {
        verified: true,
        amountPaise: payment.amountPaise,
        currency: 'INR',
        capturedAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
        verifiedAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
        referenceDigest: `cart-recovery-${cartCondition}`,
      };
      const accepted = await checkoutService.finalizeOnline(
        pending.orderId,
        payment.paymentId,
        evidence,
      );
      expect(accepted.status).toBe('confirmed');
      const expectedOutcome =
        cartCondition === 'replacement'
          ? 'replacement_preserved'
          : cartCondition === 'mismatch'
            ? 'reconciliation_required'
            : 'original_missing';
      expect(await PurchaseSubmission.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
        outcome: 'accepted',
        cartConsumption: expectedOutcome,
      });
      if (['missing', 'expired', 'replacement', 'mismatch'].includes(cartCondition))
        expect(
          await PurchaseEvent.countDocuments({
            orderId: pending.orderId,
            eventType: 'cart_consumption_exception',
          }),
        ).toBe(1);
      expect(await Order.countDocuments({ orderId: pending.orderId, status: 'confirmed' })).toBe(1);
      expect(
        await CapacityAllocation.countDocuments({
          orderId: pending.orderId,
          reservedQuantity: 0,
          consumedQuantity: 1,
        }),
      ).toBe(1);
      const resultingCart = await Cart.findOne({ customerId: customer.user._id }).lean();
      if (cartCondition === 'missing') expect(resultingCart).toBeNull();
      if (cartCondition === 'expired') {
        expect(resultingCart.cartId).toBe(originalCart.cartId);
        expect(resultingCart.expiresAt.getTime()).toBeLessThan(clock.getTime());
        expect(resultingCart.purchaseProtection).toBeNull();
        expect(resultingCart.lines).toHaveLength(1);
      }
      if (cartCondition === 'replacement') {
        expect(resultingCart.cartId).not.toBe(originalCart.cartId);
        expect(resultingCart.lines).toHaveLength(1);
        expect(resultingCart.purchaseProtection).toBeNull();
      }
      if (cartCondition === 'mismatch') {
        expect(resultingCart.purchaseProtection.orderId).toBe(pending.orderId);
        expect(resultingCart.lines).toHaveLength(1);
      }
    },
  );

  it.each([
    ['product price/material writer', 'catalogHierarchyFences'],
    ['ingredient master writer', 'ingredients'],
    ['ingredient archive writer', 'ingredients'],
    ['catalog hierarchy writer', 'catalogHierarchyFences'],
    ['category deactivation writer', 'catalogHierarchyFences'],
    ['menu publication writer', 'schedulingFences'],
    ['menu withdrawal writer', 'schedulingFences'],
    ['ordering-control writer', 'schedulingFences'],
    ['date-specific restriction writer', 'schedulingFences'],
    ['meal-period restriction writer', 'schedulingFences'],
    ['exact-date weekend exception writer', 'schedulingFences'],
    ['weekly-package writer', 'schedulingFences'],
    ['weekly-package configuration writer', 'schedulingFences'],
    ['weekly-package deactivation writer', 'schedulingFences'],
    ['combo-offer writer', 'schedulingFences'],
    ['combo-component writer', 'schedulingFences'],
    ['combo-deactivation writer', 'schedulingFences'],
    ['capacity-limit writer', 'variantcapacitylimits'],
    ['capacity-reduction writer', 'variantcapacitylimits'],
    ['capacity-disable writer', 'variantcapacitylimits'],
    ['capacity-re-enable writer', 'variantcapacitylimits'],
    ['selected address-book writer', 'customer_address_books'],
    ['selected address-book delete writer', 'customer_address_books'],
    ['delivery-configuration writer', 'delivery_configurations'],
    ['payment-policy writer', 'paymentPolicies'],
    ['online-disable payment-policy writer', 'paymentPolicies'],
  ])(
    'serializes checkout with the actual %s transaction',
    async (mutationName) => {
      const publicationWeek =
        mutationName === 'menu publication writer' ? setNextWeeklyBookingClock() : null;
      const controlWeek = [
        'ordering-control writer',
        'date-specific restriction writer',
        'meal-period restriction writer',
      ].includes(mutationName)
        ? getNextWeeklyBusinessFixture()
        : null;
      if (controlWeek) clock = controlWeek.clock;
      const weekendDates =
        mutationName === 'exact-date weekend exception writer'
          ? getNextWeekendBusinessDates()
          : null;
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      if (mutationName === 'capacity-re-enable writer') {
        const currentLimit = await VariantCapacityLimit.findOne({
          productId: products[0].product._id,
          variantId: products[0].variantId,
          deliveryDate: '2026-12-21',
        }).lean();
        const disabledLimit = await adminCall(
          'patch',
          `/api/v1/admin/capacity-limits/${currentLimit.limitId}`,
          currentLimit.__v,
        ).send({ state: 'disabled' });
        expect(disabledLimit.status).toBe(200);
      }
      const publicationDraft =
        mutationName === 'menu publication writer'
          ? await adminScheduling.createMenuDraft({
              input: {
                kind: 'date',
                deliveryDate: publicationWeek.deliveryDates[0],
                mealPeriod: 'lunch',
                offerings: [
                  {
                    productId: String(products[0].product._id),
                    variantId: products[0].variantId,
                    displayOrder: 0,
                  },
                ],
              },
              request: serviceRequest(admin.user._id),
            })
          : null;
      const paymentMethod = 'online';
      const { confirmation, merchandiseSubtotalPaise } = await readyDailyReview(
        paymentMethod,
        customer,
        mutationName.startsWith('weekly-package')
          ? 'weekly'
          : mutationName.startsWith('combo-')
            ? 'combo'
            : null,
      );
      const initialProduct = await Product.findById(products[0].product._id).lean();
      const initialCart = await Cart.findOne({ customerId: customer.user._id }).lean();
      const initialSelectedAddressId = initialCart.selectedAddressId;
      const unrelatedIngredient =
        mutationName === 'ingredient archive writer'
          ? await Ingredient.create({
              name: `Unreferenced archive race ${randomUUID()}`,
              dimension: 'mass',
              baseUnit: 'mg',
              status: 'active',
              createdBy: admin.user._id,
              updatedBy: admin.user._id,
            })
          : null;
      const initialPrice = initialProduct.variants.find(
        (row) => row.id === products[0].variantId,
      ).pricePaise;
      const initialHierarchyVersion = (
        await mongoose.connection.collection('catalogHierarchyFences').findOne({
          _id: 'category-hierarchy',
        })
      )?.version;
      let signalAcquired;
      let releaseTransaction;
      const acquired = new Promise((resolve) => {
        signalAcquired = resolve;
      });
      const held = new Promise((resolve) => {
        releaseTransaction = resolve;
      });
      let holdOnce = true;
      afterPurchaseAuthoritiesAcquiredHook = async () => {
        if (!holdOnce) return;
        holdOnce = false;
        signalAcquired();
        await held;
      };
      const submissionPromise = checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        confirmation,
      );
      const submissionObserved = submissionPromise.then(
        (value) => ({ status: 'fulfilled', value }),
        (reason) => ({ status: 'rejected', reason }),
      );

      const performMutation = async () => {
        if (mutationName === 'product price/material writer') {
          const current = await adminCall(
            'get',
            `/api/v1/admin/products/${products[0].product._id}`,
          );
          return adminCall(
            'patch',
            `/api/v1/admin/products/${products[0].product._id}/variants/${products[0].variantId}`,
            current.body.data.version,
          ).send({
            pricePaise: initialPrice + 100,
            composition: [
              {
                ingredientId: String(initialProduct.variants[0].composition[0].ingredientId),
                amount: '2',
                unit: 'g',
              },
            ],
          });
        }
        if (mutationName === 'ingredient master writer') {
          const ingredientId = initialProduct.variants[0].composition[0].ingredientId;
          const current = await adminCall('get', `/api/v1/admin/ingredients/${ingredientId}`);
          return adminCall(
            'patch',
            `/api/v1/admin/ingredients/${ingredientId}`,
            current.body.data.version,
          ).send({ name: `Raced ingredient ${randomUUID()}` });
        }
        if (mutationName === 'ingredient archive writer') {
          const current = await adminCall(
            'get',
            `/api/v1/admin/ingredients/${unrelatedIngredient._id}`,
          );
          return adminCall(
            'delete',
            `/api/v1/admin/ingredients/${unrelatedIngredient._id}`,
            current.body.data.version,
          );
        }
        if (mutationName === 'catalog hierarchy writer') {
          const categoryId = initialProduct.categoryId;
          const current = await adminCall('get', `/api/v1/admin/categories/${categoryId}`);
          return adminCall(
            'patch',
            `/api/v1/admin/categories/${categoryId}`,
            current.body.data.version,
          ).send({ name: `Raced category ${randomUUID()}` });
        }
        if (mutationName === 'category deactivation writer') {
          const current = await adminCall(
            'get',
            `/api/v1/admin/categories/${initialProduct.categoryId}`,
          );
          return adminCall(
            'patch',
            `/api/v1/admin/categories/${initialProduct.categoryId}/status`,
            current.body.data.version,
          ).send({ status: 'inactive' });
        }
        if (mutationName === 'menu publication writer') {
          const result = await adminCall(
            'post',
            `/api/v1/admin/scheduling/menus/${publicationDraft.id}/publish`,
            publicationDraft.version,
          ).send({});
          return result;
        }
        if (mutationName === 'menu withdrawal writer') {
          const menu = await MenuSchedule.findOne({
            kind: 'recurring',
            weekday: 1,
            mealPeriod: 'lunch',
            status: 'published',
            effective: true,
          }).lean();
          return adminCall(
            'post',
            `/api/v1/admin/scheduling/menus/${menu._id}/withdraw`,
            menu.__v,
          ).send({ reason: 'Coordinated checkout race' });
        }
        if (mutationName === 'ordering-control writer') {
          const effective = await adminCall(
            'get',
            `/api/v1/admin/scheduling/controls/effective?deliveryDate=${controlWeek.deliveryDates[0]}`,
          );
          const version = Number(effective.headers.etag.replaceAll('"', ''));
          return adminCall('put', '/api/v1/admin/scheduling/controls/global', version).send({
            newOrderAcceptance: false,
            reason: 'Coordinated checkout race',
          });
        }
        if (mutationName === 'date-specific restriction writer')
          return adminCall('post', '/api/v1/admin/scheduling/controls/restrictions').send({
            scope: 'date_product',
            deliveryDate: controlWeek.deliveryDates[0],
            targetId: String(products[0].product._id),
            open: false,
            reason: 'Coordinated checkout race',
          });
        if (mutationName === 'meal-period restriction writer') {
          const effective = await adminCall(
            'get',
            `/api/v1/admin/scheduling/controls/effective?deliveryDate=${controlWeek.deliveryDates[0]}`,
          );
          const version = Number(effective.headers.etag.replaceAll('"', ''));
          return adminCall('put', '/api/v1/admin/scheduling/controls/global', version).send({
            mealPeriodAcceptance: { lunch: false },
            reason: 'Coordinated checkout race',
          });
        }
        if (mutationName === 'exact-date weekend exception writer')
          return adminCall('post', '/api/v1/admin/scheduling/controls/weekend-exceptions').send({
            deliveryDate: weekendDates.saturday,
            mealPeriod: 'lunch',
            customerMessage: 'Coordinated checkout race',
          });
        if (mutationName.startsWith('weekly-package')) {
          const current = await adminCall(
            'get',
            `/api/v1/admin/weekly-packages/${weeklyPackage.id}`,
          );
          const change =
            mutationName === 'weekly-package configuration writer'
              ? { available: false }
              : mutationName === 'weekly-package deactivation writer'
                ? { status: 'archived' }
                : { pricePaise: current.body.data.pricePaise + 100 };
          return adminCall(
            'patch',
            `/api/v1/admin/weekly-packages/${weeklyPackage.id}`,
            current.body.data.version,
          ).send(change);
        }
        if (mutationName.startsWith('combo-')) {
          const current = await adminCall('get', `/api/v1/admin/combo-offers/${combo.id}`);
          const change =
            mutationName === 'combo-component writer'
              ? {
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
                }
              : mutationName === 'combo-deactivation writer'
                ? { status: 'archived' }
                : { pricePaise: current.body.data.pricePaise + 100 };
          return adminCall(
            'patch',
            `/api/v1/admin/combo-offers/${combo.id}`,
            current.body.data.version,
          ).send(change);
        }
        if (mutationName === 'capacity-limit writer') {
          const limit = await VariantCapacityLimit.findOne({
            productId: products[0].product._id,
            variantId: products[0].variantId,
            deliveryDate: '2026-12-21',
          }).lean();
          return adminCall(
            'patch',
            `/api/v1/admin/capacity-limits/${limit.limitId}`,
            limit.__v,
          ).send({
            maxQuantity: limit.maxQuantity + 1,
          });
        }
        if (
          mutationName === 'capacity-reduction writer' ||
          mutationName === 'capacity-disable writer' ||
          mutationName === 'capacity-re-enable writer'
        ) {
          const limit = await VariantCapacityLimit.findOne({
            productId: products[0].product._id,
            variantId: products[0].variantId,
            deliveryDate: '2026-12-21',
          }).lean();
          const change =
            mutationName === 'capacity-reduction writer'
              ? { maxQuantity: 1 }
              : { state: mutationName === 'capacity-disable writer' ? 'disabled' : 'enabled' };
          return adminCall(
            'patch',
            `/api/v1/admin/capacity-limits/${limit.limitId}`,
            limit.__v,
          ).send(change);
        }
        if (mutationName === 'selected address-book writer') {
          const book = await CustomerAddressBook.findOne({ customerId: customer.user._id }).lean();
          return request(app)
            .patch(`/api/v1/users/me/addresses/${book.addresses[0].addressId}`)
            .set('Origin', origin)
            .set('Cookie', `gm_customer_access=${customer.token}`)
            .set('X-CSRF-Token', customer.csrf)
            .set('If-Match', `"${book.__v}"`)
            .send({ houseBuilding: 'Raced address edit' });
        }
        if (mutationName === 'selected address-book delete writer') {
          const book = await CustomerAddressBook.findOne({ customerId: customer.user._id }).lean();
          return request(app)
            .delete(`/api/v1/users/me/addresses/${book.addresses[0].addressId}`)
            .set('Origin', origin)
            .set('Cookie', `gm_customer_access=${customer.token}`)
            .set('X-CSRF-Token', customer.csrf)
            .set('If-Match', `"${book.__v}"`);
        }
        if (mutationName === 'delivery-configuration writer') {
          const current = await adminCall('get', '/api/v1/admin/delivery/configuration');
          const value = current.body.data;
          return adminCall('put', '/api/v1/admin/delivery/configuration', value.version).send({
            hubName: value.hubName,
            hubAddress: Object.fromEntries(
              Object.entries(value.hubAddress).filter(([key]) => key !== 'country'),
            ),
            latitude: value.latitude,
            longitude: value.longitude,
            deliveryEnabled: value.deliveryEnabled,
            supportedPinCodes: value.supportedPinCodes,
            maximumDeliveryDistanceMeters: value.maximumDeliveryDistanceMeters,
            pricingSlabs: [{ upToDistanceMeters: 10000, feePaise: 2600 }],
          });
        }
        const current = await adminCall('get', '/api/v1/admin/payment-policy');
        if (mutationName === 'online-disable payment-policy writer')
          return adminCall('put', '/api/v1/admin/payment-policy').send({
            expectedVersion: current.body.data.version,
            onlineEnabled: false,
          });
        return adminCall('put', '/api/v1/admin/payment-policy').send({
          expectedVersion: current.body.data.version,
          onlineEnabled: current.body.data.onlineEnabled,
        });
      };

      let writeStarted;
      let mutationPromise;
      let submissionResult;
      let mutationResult;
      try {
        const checkoutGate = await Promise.race([
          acquired.then(() => ({ type: 'acquired' })),
          submissionObserved.then((result) => ({ type: 'submission', result })),
        ]);
        if (checkoutGate.type !== 'acquired') {
          const detail =
            checkoutGate.result.status === 'rejected'
              ? checkoutGate.result.reason?.message
              : 'checkout settled successfully before acquiring authorities';
          throw new Error(`Checkout did not reach the writer barrier: ${detail}`);
        }

        writeStarted = waitForMongoWrite();
        mutationPromise = performMutation();
        const mutationObserved = mutationPromise.then(
          (value) => ({ status: 'fulfilled', value }),
          (reason) => ({ status: 'rejected', reason }),
        );
        const writerGate = await Promise.race([
          writeStarted.then((command) => ({ type: 'write', command })),
          mutationObserved.then((result) => ({ type: 'mutation', result })),
        ]);
        if (writerGate.type !== 'write') {
          releaseTransaction();
          const outcome = writerGate.result;
          const response = outcome.status === 'fulfilled' ? outcome.value : null;
          throw new Error(
            outcome.status === 'rejected'
              ? `Writer mutation rejected before its transaction reached MongoDB: ${outcome.reason?.message}`
              : `Writer mutation completed before a transactional MongoDB write (HTTP ${response.status}: ${JSON.stringify(response.body)})`,
          );
        }
        const command = writerGate.command;
        expect(command.command.lsid).toBeDefined();
        releaseTransaction();
        [submissionResult, mutationResult] = await Promise.allSettled([
          submissionPromise,
          mutationPromise,
        ]);
      } finally {
        releaseTransaction();
        writeStarted?.cancel();
        afterPurchaseAuthoritiesAcquiredHook = async () => {};
        [submissionResult, mutationResult] = await Promise.allSettled(
          [submissionPromise, mutationPromise].filter(Boolean),
        ).then((results) => [results[0], results[1] ?? mutationResult]);
      }
      expect(mutationResult.status).toBe('fulfilled');
      expect(mutationResult.value.status).toBe(
        mutationName === 'category deactivation writer'
          ? 409
          : mutationName === 'ingredient archive writer'
            ? 204
            : ['date-specific restriction writer', 'exact-date weekend exception writer'].includes(
                  mutationName,
                )
              ? 201
              : 200,
      );
      if (mutationName === 'category deactivation writer')
        expect(mutationResult.value.body.code).toBe('CATEGORY_IN_USE');
      if (mutationName === 'category deactivation writer')
        expect(submissionResult.status).toBe('fulfilled');
      if (mutationName === 'ingredient archive writer') {
        const archived = await Ingredient.findById(unrelatedIngredient._id).lean();
        expect(archived.archivedAt).toBeInstanceOf(Date);
        expect(await Order.countDocuments({ customerId: customer.user._id })).toBe(1);
      }
      const order = await Order.findOne({ customerId: customer.user._id }).lean();
      if (submissionResult.status === 'fulfilled') {
        if (mutationName === 'selected address-book delete writer') {
          expect(order.termsSnapshot.address.addressId).toBe(initialSelectedAddressId);
          const currentBook = await CustomerAddressBook.findOne({
            customerId: customer.user._id,
          }).lean();
          expect(
            currentBook.addresses.some((item) => item.addressId === initialSelectedAddressId),
          ).toBe(false);
        }
        expect(order.termsSnapshot.financial.merchandiseSubtotalPaise).toBe(
          merchandiseSubtotalPaise,
        );
        expect(order).toMatchObject({ status: 'pending_payment', paymentMethod: 'online' });
        expect(
          await Fulfillment.countDocuments({ orderId: order.orderId, status: 'planned' }),
        ).toBe(mutationName.startsWith('weekly-package') ? 5 : 1);
        expect(await Payment.countDocuments({ orderId: order.orderId })).toBe(1);
        expect(
          await PurchaseEvent.countDocuments({
            orderId: order.orderId,
            eventType: 'purchase_pending',
          }),
        ).toBe(1);
        expect(
          await PaymentEvent.countDocuments({
            orderId: order.orderId,
            eventType: 'attempt_created',
          }),
        ).toBe(1);
        expect(await AuditLog.countDocuments({ actorId: admin.user._id })).toBeGreaterThan(0);
      } else {
        expect(order).toBeNull();
        expect(await Payment.countDocuments()).toBe(0);
        expect(await Fulfillment.countDocuments()).toBe(0);
        expect(await CapacityAllocation.countDocuments()).toBe(0);
        expect(await CheckoutConfirmation.countDocuments({ state: 'issued' })).toBe(1);
        const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
        expect(cart.lines).toHaveLength(1);
        expect(cart.purchaseProtection).toBeNull();
      }
      if (mutationName === 'capacity-reduction writer') {
        const limit = await VariantCapacityLimit.findOne({
          productId: products[0].product._id,
          variantId: products[0].variantId,
          deliveryDate: '2026-12-21',
        }).lean();
        const authority = await CapacityAuthority.findOne({
          productId: products[0].product._id,
          variantId: products[0].variantId,
          deliveryDate: '2026-12-21',
        }).lean();
        expect(limit.maxQuantity).toBe(1);
        expect(authority.reservedQuantity + authority.consumedQuantity).toBeLessThanOrEqual(1);
        expect(await CapacityAllocation.countDocuments()).toBe(
          submissionResult.status === 'fulfilled' ? 1 : 0,
        );
      }
      if (
        mutationName === 'capacity-disable writer' ||
        mutationName === 'capacity-re-enable writer'
      ) {
        const limit = await VariantCapacityLimit.findOne({
          productId: products[0].product._id,
          variantId: products[0].variantId,
          deliveryDate: '2026-12-21',
        }).lean();
        const authority = await CapacityAuthority.findOne({
          productId: products[0].product._id,
          variantId: products[0].variantId,
          deliveryDate: '2026-12-21',
        }).lean();
        expect(limit.state).toBe(
          mutationName === 'capacity-disable writer' ? 'disabled' : 'enabled',
        );
        expect(authority.reservedQuantity + authority.consumedQuantity).toBe(
          submissionResult.status === 'fulfilled' ? 1 : 0,
        );
      }
      const hierarchy = await mongoose.connection.collection('catalogHierarchyFences').findOne({
        _id: 'category-hierarchy',
      });
      expect(hierarchy.version).toBeGreaterThanOrEqual(initialHierarchyVersion ?? 0);
    },
    30_000,
  );

  it('preserves accepted capacity across confirmed reduction, disable and re-enable and rejects stale overallocation confirmation', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const secondCustomer = await makePrincipal('customer');
    for (const principal of [customer, secondCustomer]) {
      const accepted = await acceptPurchase('online', null, principal);
      expect(accepted.status).toBe('confirmed');
    }

    const limit = await VariantCapacityLimit.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    const initialAuthority = await CapacityAuthority.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    expect(initialAuthority.consumedQuantity).toBe(2);

    const unconfirmedReduction = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${limit.limitId}`,
      limit.__v,
    ).send({ maxQuantity: 1 });
    expect(unconfirmedReduction.status).toBe(409);
    expect(unconfirmedReduction.body.code).toBe('CAPACITY_OVERALLOCATION_CONFIRMATION_REQUIRED');

    const demand = await adminCall('get', '/api/v1/admin/capacity-limits/demand').query({
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    });
    expect(demand.status).toBe(200);
    const confirmedReduction = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${limit.limitId}`,
      limit.__v,
    ).send({
      maxQuantity: 1,
      confirmOverallocated: true,
      capacityAuthorityVersion: demand.body.data.capacityAuthorityVersion,
    });
    expect(confirmedReduction.status).toBe(200);
    expect(confirmedReduction.body.data).toMatchObject({
      consumedQuantity: 2,
      overallocated: true,
      overallocatedQuantity: 1,
      remainingCapacity: 0,
    });

    const disabled = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${limit.limitId}`,
      confirmedReduction.body.data.version,
    ).send({ state: 'disabled' });
    expect(disabled.status).toBe(200);
    expect(disabled.body.data).toMatchObject({ consumedQuantity: 2, state: 'disabled' });
    const reenabled = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${limit.limitId}`,
      disabled.body.data.version,
    ).send({ state: 'enabled' });
    expect(reenabled.status).toBe(200);
    expect(reenabled.body.data).toMatchObject({
      consumedQuantity: 2,
      overallocated: true,
      remainingCapacity: 0,
    });

    const staleConfirmation = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${limit.limitId}`,
      reenabled.body.data.version,
    ).send({
      maxQuantity: 2,
      confirmOverallocated: true,
      capacityAuthorityVersion: demand.body.data.capacityAuthorityVersion,
    });
    expect(staleConfirmation.status).toBe(409);
    expect(staleConfirmation.body.code).toBe('CAPACITY_AUTHORITY_VERSION_CONFLICT');
    expect(await Order.countDocuments({ status: 'confirmed' })).toBe(2);
    expect(await CapacityAllocation.countDocuments({ consumedQuantity: { $gt: 0 } })).toBe(2);
    expect(await Cart.countDocuments({ purchaseProtection: { $ne: null } })).toBe(0);
    expect(await VariantCapacityLimit.findOne({ limitId: limit.limitId }).lean()).toMatchObject({
      state: 'enabled',
      maxQuantity: 1,
    });
    expect(await CapacityAuthority.findById(initialAuthority._id).lean()).toMatchObject({
      consumedQuantity: 2,
      reservedQuantity: 0,
    });
  }, 60_000);

  it('rejects tampered, foreign-owned and exactly expired checkout confirmations without purchase effects', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation } = await readyDailyReview('online');
    const otherCustomer = await makePrincipal('customer');
    await expect(
      checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), {
        ...confirmation,
        confirmationToken: `${confirmation.confirmationToken}x`,
      }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFIRMATION_INVALID' });
    await expect(
      checkoutService.submit(
        otherCustomer.user._id,
        randomUUID().replaceAll('-', ''),
        confirmation,
      ),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFIRMATION_INVALID' });

    const stored = await CheckoutConfirmation.findOne({
      confirmationId: confirmation.confirmationId,
    }).lean();
    clock = new Date(stored.expiresAt);
    await expect(
      checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), confirmation),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFIRMATION_EXPIRED' });
    expect(await Order.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await Fulfillment.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
    expect(await PurchaseEvent.countDocuments()).toBe(0);
    expect(await CheckoutConfirmation.countDocuments({ state: 'issued' })).toBe(1);
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(1);
  });

  it('accepts a mixed daily and Combo Offer after trusted online payment and protects ownership', async () => {
    const accepted = await acceptPurchase('online', 'combo');
    const { client } = await readyDailyReview('online');
    const merchandiseSubtotalPaise =
      accepted.order.termsSnapshot.financial.merchandiseSubtotalPaise;
    expect(accepted.status).toBe('confirmed');
    const order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const payment = await Payment.findOne({ orderId: accepted.orderId }).lean();
    const fulfillments = await Fulfillment.find({ orderId: accepted.orderId }).lean();
    expect(order).toMatchObject({ status: 'confirmed', paymentMethod: 'online' });
    expect(order.termsSnapshot.lines.map((line) => line.type).sort()).toEqual(['combo', 'daily']);
    expect(order.termsSnapshot.financial.merchandiseSubtotalPaise).toBe(merchandiseSubtotalPaise);
    expect(payment).toMatchObject({ status: 'captured', currency: 'INR' });
    expect(payment.amountPaise).toBe(order.termsSnapshot.financial.totalPaise);
    expect(fulfillments.length).toBeGreaterThan(0);
    expect(fulfillments.reduce((sum, item) => sum + item.financialAllocation.codDuePaise, 0)).toBe(
      0,
    );
    expect(await CapacityAllocation.countDocuments({ orderId: accepted.orderId })).toBeGreaterThan(
      0,
    );
    expect(
      await PurchaseEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'purchase_accepted',
      }),
    ).toBe(1);

    const otherCustomer = await makePrincipal('customer');
    const otherClient = request
      .agent(app)
      .set('Cookie', `gm_customer_access=${otherCustomer.token}`);
    const foreignRecovery = await otherClient.get(`/api/v1/users/me/purchases/${accepted.orderId}`);
    expect(foreignRecovery.status).toBe(404);
    expect(foreignRecovery.headers['cache-control']).toContain('no-store');
    expect(JSON.stringify(foreignRecovery.body)).not.toContain(order.termsSnapshot.customer.email);
    const ownedRecovery = await client.get(`/api/v1/users/me/purchases/${accepted.orderId}`);
    expect(ownedRecovery.status).toBe(200);
    expect(ownedRecovery.headers['cache-control']).toContain('no-store');
    const refreshedSession = await AuthSession.create({
      sessionId: randomBytes(32).toString('base64url'),
      userId: customer.user._id,
      context: 'customer',
      createdAt: clock,
      lastAuthenticatedAt: clock,
      absoluteExpiresAt: new Date(clock.getTime() + 30 * 86400000),
      state: 'active',
      credentialVersion: customer.user.credentialVersion,
      csrfVersion: 0,
      purgeAt: new Date(clock.getTime() + 30 * 86400000),
    });
    const renewedClient = request.agent(app).set(
      'Cookie',
      `gm_customer_access=${signAccessToken({
        user: customer.user,
        session: refreshedSession,
        configuration: configuration.auth,
      })}`,
    );
    const renewedRecovery = await renewedClient.get(
      `/api/v1/users/me/purchases/${accepted.orderId}`,
    );
    expect(renewedRecovery.status).toBe(200);
    expect(renewedRecovery.body.data.orderId).toBe(accepted.orderId);
  }, 30_000);

  it('protects pending weekly and combo selections through their supported mutation paths and keeps reschedule preview read-only', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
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
      quantity: 1,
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
    expect([daily.status, weekly.status, comboAdded.status]).toEqual([201, 201, 201]);
    const addressList = await client.get('/api/v1/users/me/addresses');
    const savedAddress = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', addressList.headers.etag)
      .send({
        type: 'home',
        recipientName: 'Mixed pending recipient',
        recipientMobile: '+919876543210',
        houseBuilding: 'House 9',
        area: 'Central',
        city: 'Thiruvananthapuram',
        pinCode: '695004',
        state: 'Kerala',
        latitude: 8.5,
        longitude: 76.9,
      });
    const selected = await unsafe(
      client,
      'put',
      '/api/v1/users/me/cart/address',
      comboAdded.headers.etag,
    ).send({
      addressId: savedAddress.body.data.addresses[0].addressId,
    });
    const estimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      selected.headers.etag,
    ).send({});
    const acknowledged = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-acknowledgment',
      estimate.headers.etag,
    ).send({ revision: estimate.body.data.delivery.currentReviewRevision });
    const review = await client
      .post('/api/v1/users/me/checkout/review')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', acknowledged.headers.etag)
      .send({});
    expect(review.body.data?.confirmation, JSON.stringify(review.body)).toBeDefined();
    const pending = await client
      .post('/api/v1/users/me/purchases')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('Idempotency-Key', randomUUID().replaceAll('-', ''))
      .send({
        confirmationId: review.body.data.confirmation.confirmationId,
        confirmationToken: review.body.data.confirmation.token,
      });
    expect(pending.status).toBe(202);
    const original = await Order.findOne({ orderId: pending.body.data.orderId }).lean();
    const originalFulfillment = await Fulfillment.findOne({ orderId: original.orderId }).lean();
    expect(original.cartSelection.lineIds).toHaveLength(3);
    let cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const expectation = () => ({ cartId: cart.cartId, version: cart.__v });
    const weeklyCartLine = cart.lines.find((line) => line.type === 'weekly');
    const weeklyLine = { lineId: weeklyCartLine.lineId };
    const comboLine = { lineId: cart.lines.find((line) => line.type === 'combo').lineId };
    const dailyCartLine = cart.lines.find((line) => line.type === 'daily');
    await expect(
      cartService.changeLine(customer.user._id, expectation(), randomUUID(), dailyCartLine.lineId, {
        variantId: products[1].variantId,
        commercialRevision: revisions[1],
      }),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });
    await expect(
      cartService.changeLine(
        customer.user._id,
        expectation(),
        randomUUID(),
        weeklyCartLine.lineId,
        {
          quantity: 2,
        },
      ),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });
    const replacementSelections = weeklyCartLine.selections.map((item, index) => ({
      deliveryDate: item.deliveryDate,
      productId: index === 0 ? String(products[1].product._id) : String(item.productId),
      variantId: index === 0 ? products[1].variantId : item.variantId,
      commercialRevision: index === 0 ? revisions[1] : item.commercial.revision,
    }));
    await expect(
      cartService.changeLine(
        customer.user._id,
        expectation(),
        randomUUID(),
        weeklyCartLine.lineId,
        {
          selections: replacementSelections,
          packageRevision: weeklyCartLine.commercial.revision,
        },
      ),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });
    await expect(
      cartService.addWeekly(customer.user._id, expectation(), randomUUID(), {
        packageId: weeklyPackage.id,
        bookingSunday: '2026-12-20',
        selections: weeklyCartLine.selections.map((item) => ({
          deliveryDate: item.deliveryDate,
          productId: String(item.productId),
          variantId: item.variantId,
          commercialRevision: item.commercial.revision,
        })),
        packageRevision: weeklyCartLine.commercial.revision,
        quantity: 1,
      }),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });
    cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const comboCartLine = cart.lines.find((line) => line.type === 'combo');
    await expect(
      cartService.changeLine(customer.user._id, expectation(), randomUUID(), comboCartLine.lineId, {
        quantity: 2,
      }),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });
    await expect(
      cartService.addCombo(customer.user._id, expectation(), randomUUID(), {
        comboId: combo.id,
        slot: comboCartLine.slot,
        quantity: 1,
        commercialRevision: comboCartLine.commercial.revision,
      }),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });
    cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const protectedBeforePreview = cart.lines.map((line) => ({
      lineId: line.lineId,
      type: line.type,
      quantity: line.quantity,
      digest: JSON.stringify(line.toObject?.() ?? line),
    }));
    clock = businessDateTimeToUtc('2026-12-21', '15:00:00');
    const preview = await client
      .post('/api/v1/users/me/cart/reschedule/preview')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', `"${cart.cartId}:${cart.__v}"`)
      .send({ selections: [{ lineId: daily.body.data.lines[0].lineId, slot: 'noon' }] });
    expect(preview.status).toBe(200);
    expect(preview.body.data.eligible).toHaveLength(1);
    const reviewed = preview.body.data.eligible[0];
    const afterPreview = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(afterPreview.__v).toBe(cart.__v);
    expect(
      afterPreview.lines.map((line) => ({ lineId: line.lineId, quantity: line.quantity })),
    ).toEqual(protectedBeforePreview.map(({ lineId, quantity }) => ({ lineId, quantity })));
    const originalSelection = {
      lineId: reviewed.lineId,
      targetDate: reviewed.proposedDate,
      slot: reviewed.slot,
      commercialRevision: reviewed.current.revision,
      reviewRevision: reviewed.reviewRevision,
    };
    await expect(
      cartService.confirmReschedule(
        customer.user._id,
        { cartId: cart.cartId, version: cart.__v },
        randomUUID(),
        [originalSelection],
      ),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });
    const afterAttempts = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(afterAttempts.lines.find((line) => line.lineId === weeklyLine.lineId).quantity).toBe(1);
    expect(afterAttempts.lines.find((line) => line.lineId === comboLine.lineId).quantity).toBe(1);
    expect(await Order.findOne({ orderId: original.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      termsSnapshot: original.termsSnapshot,
    });
    expect(await Fulfillment.findOne({ orderId: original.orderId }).lean()).toMatchObject({
      address: originalFulfillment.address,
      financialAllocation: originalFulfillment.financialAllocation,
    });
  }, 30_000);

  it('preserves the pending destination and fees while future cart address and estimate preferences change', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'checkout-future-address-policy',
    );
    const { client, confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const orderBefore = await Order.findOne({ orderId: pending.orderId }).lean();
    const fulfillmentBefore = await Fulfillment.findOne({ orderId: pending.orderId }).lean();
    const paymentBefore = await Payment.findOne({ orderId: pending.orderId }).lean();
    const reservationBefore = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    let cart = await client.get('/api/v1/users/me/cart');
    const unrelated = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/daily',
      cart.headers.etag,
    ).send({
      productId: String(products[1].product._id),
      variantId: products[1].variantId,
      slot: 'noon',
      quantity: 1,
      commercialRevision: revisions[1],
    });
    expect(unrelated.status).toBe(201);
    const unrelatedLine = unrelated.body.data.lines.find(
      (line) => line.productId === String(products[1].product._id),
    );
    const editedUnrelated = await unsafe(
      client,
      'patch',
      `/api/v1/users/me/cart/lines/${unrelatedLine.lineId}`,
      unrelated.headers.etag,
    ).send({ quantity: 2 });
    expect(editedUnrelated.status).toBe(200);

    const book = await client.get('/api/v1/users/me/addresses');
    const addedAddress = await client
      .post('/api/v1/users/me/addresses')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', book.headers.etag)
      .send({
        type: 'work',
        recipientName: 'Future preference recipient',
        recipientMobile: '+919876543211',
        houseBuilding: 'Office 4',
        area: 'North',
        city: 'Thiruvananthapuram',
        pinCode: '695004',
        state: 'Kerala',
        latitude: 8.51,
        longitude: 76.91,
      });
    expect(addedAddress.status).toBe(201);
    cart = await client.get('/api/v1/users/me/cart');
    const changedPreference = await unsafe(
      client,
      'put',
      '/api/v1/users/me/cart/address',
      cart.headers.etag,
    ).send({
      addressId: addedAddress.body.data.addresses[0].addressId,
    });
    expect(changedPreference.status).toBe(200);
    const configuration = await adminCall('get', '/api/v1/admin/delivery/configuration');
    const delivery = configuration.body.data;
    const changedFee = await adminCall(
      'put',
      '/api/v1/admin/delivery/configuration',
      delivery.version,
    ).send({
      hubName: delivery.hubName,
      hubAddress: Object.fromEntries(
        Object.entries(delivery.hubAddress).filter(([key]) => key !== 'country'),
      ),
      latitude: delivery.latitude,
      longitude: delivery.longitude,
      deliveryEnabled: delivery.deliveryEnabled,
      supportedPinCodes: delivery.supportedPinCodes,
      maximumDeliveryDistanceMeters: delivery.maximumDeliveryDistanceMeters,
      pricingSlabs: [{ upToDistanceMeters: 10000, feePaise: 2600 }],
    });
    expect(changedFee.status).toBe(200);
    cart = await client.get('/api/v1/users/me/cart');
    const freshEstimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      cart.headers.etag,
    ).send({});
    expect(freshEstimate.status).toBe(200);
    expect(freshEstimate.body.data.deliveryEstimate.totalFeePaise).toBe(2600);
    const feeAcknowledgment = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-acknowledgment',
      freshEstimate.headers.etag,
    ).send({ revision: freshEstimate.body.data.delivery.currentReviewRevision });
    expect(feeAcknowledgment.status).toBe(200);
    const protectedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(protectedCart.purchaseProtection.orderId).toBe(pending.orderId);
    expect(protectedCart.purchaseProtection.lines).toHaveLength(1);
    expect(protectedCart.lines).toHaveLength(2);
    expect(protectedCart.lines.find((line) => line.lineId === unrelatedLine.lineId).quantity).toBe(
      2,
    );
    expect(protectedCart.selectedAddressId).toBe(addedAddress.body.data.addresses[0].addressId);
    expect(protectedCart.deliveryChargeAcknowledgment.totalFeePaise).toBe(2600);
    expect(protectedCart.purchaseProtection.lines[0].quantity).toBe(1);
    expect(protectedCart.purchaseProtection.lines[0].digest).toBe(
      (await Cart.findOne({ customerId: customer.user._id })).purchaseProtection.lines[0].digest,
    );
    const stillPending = await Order.findOne({ orderId: pending.orderId }).lean();
    const stillReserved = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    expect(stillPending.termsSnapshot).toEqual(orderBefore.termsSnapshot);
    expect(stillReserved.reservationExpiresAt).toEqual(reservationBefore.reservationExpiresAt);
    expect(stillPending.activeCustomerId).toEqual(customer.user._id);
    expect(await Payment.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      amountPaise: paymentBefore.amountPaise,
      status: 'pending',
    });
    const accepted = await checkoutService.finalizeOnline(
      pending.orderId,
      paymentBefore.paymentId,
      {
        verified: true,
        amountPaise: paymentBefore.amountPaise,
        currency: 'INR',
        capturedAt: new Date(reservationBefore.reservationStartedAt.getTime() + 1000),
        verifiedAt: clock,
        referenceDigest: 'future-preference-race-test',
      },
    );
    expect(accepted.status).toBe('confirmed');
    const finalizedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(finalizedCart.purchaseProtection).toBeNull();
    expect(finalizedCart.selectedAddressId).toBe(addedAddress.body.data.addresses[0].addressId);
    expect(finalizedCart.lines).toHaveLength(1);
    expect(finalizedCart.lines[0]).toMatchObject({ lineId: unrelatedLine.lineId, quantity: 2 });
    expect(await Fulfillment.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      address: fulfillmentBefore.address,
      financialAllocation: fulfillmentBefore.financialAllocation,
    });
  }, 30_000);

  it.each([
    ['price increase', 'PRICE_CHANGED'],
    ['price decrease', 'PRICE_CHANGED'],
    ['material composition change', 'COMMERCIAL_DETAILS_CHANGED'],
    ['product deactivation', 'PRODUCT_OR_VARIANT_UNAVAILABLE'],
    ['variant deactivation', 'PRODUCT_OR_VARIANT_UNAVAILABLE'],
    ['serviceability provider unavailable', 'SERVICEABILITY_VERIFICATION_REQUIRED'],
    ['online payment disabled', 'ONLINE_PAYMENT_UNAVAILABLE'],
  ])(
    'authoritative checkout review blocks %s without purchase effects',
    async (scenario, expected) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      await readyDailyReview('online');
      const productPath = `/api/v1/admin/products/${products[0].product._id}`;
      const variantPath = `${productPath}/variants/${products[0].variantId}`;
      const currentProduct = await adminCall('get', productPath);
      if (scenario === 'price increase' || scenario === 'price decrease') {
        const pricePaise = scenario === 'price increase' ? 2_600 : 2_400;
        const changed = await adminCall(
          'patch',
          variantPath,
          currentProduct.body.data.version,
        ).send({
          pricePaise,
        });
        expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      } else if (scenario === 'material composition change') {
        const changed = await adminCall(
          'patch',
          variantPath,
          currentProduct.body.data.version,
        ).send({
          composition: [
            {
              ingredientId: String(products[1].product.variants[0].composition[0].ingredientId),
              amount: '2',
              unit: 'g',
            },
          ],
        });
        expect(changed.status).toBe(200);
      } else if (scenario === 'product deactivation') {
        const changed = await adminCall(
          'patch',
          `${productPath}/status`,
          currentProduct.body.data.version,
        ).send({ status: 'inactive' });
        expect(changed.status).toBe(200);
      } else if (scenario === 'variant deactivation') {
        const addedVariant = await adminCall(
          'post',
          `${productPath}/variants`,
          currentProduct.body.data.version,
        ).send({
          name: 'Second serving',
          amount: '2',
          unit: 'serving',
          pricePaise: 3_500,
          composition: [
            {
              ingredientId: String(products[0].product.variants[0].composition[0].ingredientId),
              amount: '1',
              unit: 'g',
            },
          ],
        });
        expect(addedVariant.status).toBe(201);
        const createdProduct = await adminCall('get', productPath);
        const secondVariantId = createdProduct.body.data.variants.find(
          (variant) => variant.name === 'Second serving',
        ).id;
        const activatedVariant = await adminCall(
          'patch',
          `${productPath}/variants/${secondVariantId}/status`,
          createdProduct.body.data.version,
        ).send({ status: 'active' });
        expect(activatedVariant.status, JSON.stringify(activatedVariant.body)).toBe(200);
        const refreshedProduct = await adminCall('get', productPath);
        const changed = await adminCall(
          'patch',
          `${variantPath}/status`,
          refreshedProduct.body.data.version,
        ).send({ status: 'inactive' });
        expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      } else if (scenario === 'serviceability provider unavailable') {
        distanceProviderStatus = 'unavailable';
      } else if (scenario === 'online payment disabled') {
        await checkoutService.updatePaymentPolicy(
          { expectedVersion: 1, onlineEnabled: false },
          admin.user._id,
          randomUUID(),
        );
      }

      const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
      const confirmationCount = await CheckoutConfirmation.countDocuments({
        customerId: customer.user._id,
      });
      const review = await checkoutService.review(
        customer.user._id,
        { cartId: cart.cartId, version: cart.__v },
        'online',
      );
      expect(review.state).toBe('not_ready');
      expect(review.blockingIssues.map((issue) => issue.code)).toContain(expected);
      expect(review.confirmation).toBeUndefined();
      expect(await CheckoutConfirmation.countDocuments({ customerId: customer.user._id })).toBe(
        confirmationCount,
      );
      expect(await Order.countDocuments()).toBe(0);
      expect(await Fulfillment.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
      const unchangedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
      expect(unchangedCart.cartId).toBe(cart.cartId);
      expect(unchangedCart.lines.map((line) => line.lineId)).toEqual(
        cart.lines.map((line) => line.lineId),
      );
    },
  );

  it('enforces daily checkout opening, morning cutoff and midnight boundaries in IST', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await readyDailyReview('online', customer, 'morning');
    const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const reviewAt = (time) => {
      clock = businessDateTimeToUtc('2026-12-20', time);
      return checkoutService.review(
        customer.user._id,
        { cartId: cart.cartId, version: cart.__v },
        'cod',
      );
    };
    expect((await reviewAt('14:59:59.999')).state).toBe('not_ready');
    expect((await reviewAt('15:00:00')).state).toBe('ready_for_confirmation');
    expect((await reviewAt('20:59:59.999')).state).toBe('ready_for_confirmation');
    const cutoffReview = await reviewAt('20:59:59.999');
    clock = businessDateTimeToUtc('2026-12-20', '21:00:00');
    await expect(
      checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), {
        confirmationId: cutoffReview.confirmation.confirmationId,
        confirmationToken: cutoffReview.confirmation.token,
      }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/ORDERING_CLOSED|CHECKOUT_CONFIRMATION_EXPIRED/u),
    });
    const blockedMorning = await checkoutService.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'cod',
    );
    expect(blockedMorning.blockingIssues.map((issue) => issue.code)).toContain('ORDERING_CLOSED');

    const noonCustomer = await makePrincipal('customer');
    await readyDailyReview('online', noonCustomer);
    const noonCart = await Cart.findOne({ customerId: noonCustomer.user._id }).lean();
    clock = businessDateTimeToUtc('2026-12-20', '23:59:59.999');
    expect(
      (
        await checkoutService.review(
          noonCustomer.user._id,
          { cartId: noonCart.cartId, version: noonCart.__v },
          'cod',
        )
      ).state,
    ).toBe('ready_for_confirmation');
    clock = businessDateTimeToUtc('2026-12-21', '00:00:00');
    const midnight = await checkoutService.review(
      noonCustomer.user._id,
      { cartId: noonCart.cartId, version: noonCart.__v },
      'cod',
    );
    expect(midnight.blockingIssues.map((issue) => issue.code)).toContain('ORDERING_CLOSED');
  }, 30_000);

  it('enforces weekly Sunday opening and meal-specific checkout cutoffs in IST', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation } = await readyDailyReview('online', customer, 'breakfast-weekly');
    expect(confirmation.confirmationId).toBeTruthy();
    const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const reviewAt = (time) => {
      clock = businessDateTimeToUtc('2026-12-20', time);
      return checkoutService.review(
        customer.user._id,
        { cartId: cart.cartId, version: cart.__v },
        'online',
      );
    };
    expect((await reviewAt('14:59:59.999')).state).toBe('not_ready');
    expect((await reviewAt('15:00:00')).state).toBe('ready_for_confirmation');
    expect((await reviewAt('20:59:59.999')).state).toBe('ready_for_confirmation');
    expect((await reviewAt('21:00:00')).blockingIssues.map((issue) => issue.code)).toContain(
      'ORDERING_CLOSED',
    );

    const lunchCustomer = await makePrincipal('customer');
    await readyDailyReview('online', lunchCustomer, 'weekly');
    const lunchCart = await Cart.findOne({ customerId: lunchCustomer.user._id }).lean();
    clock = businessDateTimeToUtc('2026-12-20', '21:00:00');
    expect(
      (
        await checkoutService.review(
          lunchCustomer.user._id,
          { cartId: lunchCart.cartId, version: lunchCart.__v },
          'online',
        )
      ).state,
    ).toBe('ready_for_confirmation');
    clock = businessDateTimeToUtc('2026-12-20', '23:59:59.999');
    expect(
      (
        await checkoutService.review(
          lunchCustomer.user._id,
          { cartId: lunchCart.cartId, version: lunchCart.__v },
          'online',
        )
      ).state,
    ).toBe('ready_for_confirmation');
    clock = businessDateTimeToUtc('2026-12-21', '00:00:00');
    expect(
      (
        await checkoutService.review(
          lunchCustomer.user._id,
          { cartId: lunchCart.cartId, version: lunchCart.__v },
          'online',
        )
      ).blockingIssues.map((issue) => issue.code),
    ).toContain('ORDERING_CLOSED');
  }, 60_000);

  it('keeps verified zero delivery fees distinct from unknown fees and invalidates stale fee acknowledgment', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const current = await adminCall('get', '/api/v1/admin/delivery/configuration');
    const value = current.body.data;
    const zeroFee = await adminCall(
      'put',
      '/api/v1/admin/delivery/configuration',
      value.version,
    ).send({
      hubName: value.hubName,
      hubAddress: Object.fromEntries(
        Object.entries(value.hubAddress).filter(([key]) => key !== 'country'),
      ),
      latitude: value.latitude,
      longitude: value.longitude,
      deliveryEnabled: true,
      supportedPinCodes: value.supportedPinCodes,
      maximumDeliveryDistanceMeters: value.maximumDeliveryDistanceMeters,
      pricingSlabs: [{ upToDistanceMeters: 10000, feePaise: 0 }],
    });
    expect(zeroFee.status).toBe(200);
    await readyDailyReview('online');
    const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const zeroFeeReview = await checkoutService.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'cod',
    );
    expect(zeroFeeReview.state).toBe('ready_for_confirmation');
    expect(zeroFeeReview.financial).toMatchObject({
      deliveryFeeStatus: 'verified',
      deliveryTotalPaise: 0,
    });

    const revisedConfiguration = await adminCall('get', '/api/v1/admin/delivery/configuration');
    const revised = revisedConfiguration.body.data;
    const feeChange = await adminCall(
      'put',
      '/api/v1/admin/delivery/configuration',
      revised.version,
    ).send({
      hubName: revised.hubName,
      hubAddress: Object.fromEntries(
        Object.entries(revised.hubAddress).filter(([key]) => key !== 'country'),
      ),
      latitude: revised.latitude,
      longitude: revised.longitude,
      deliveryEnabled: true,
      supportedPinCodes: revised.supportedPinCodes,
      maximumDeliveryDistanceMeters: revised.maximumDeliveryDistanceMeters,
      pricingSlabs: [{ upToDistanceMeters: 10000, feePaise: 2600 }],
    });
    expect(feeChange.status).toBe(200);
    const staleFeeReview = await checkoutService.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'cod',
    );
    expect(staleFeeReview.state).toBe('not_ready');
    expect(staleFeeReview.blockingIssues.map((issue) => issue.code)).toContain(
      'DELIVERY_CHARGE_ACKNOWLEDGMENT_REQUIRED',
    );
    expect(await Order.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  }, 30_000);

  it('fails closed for unresolved tax and unavailable production online payment readiness', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await readyDailyReview('online');
    const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const checkoutOptions = {
      cartService,
      deliveryService,
      clock: () => clock,
      onlineProviderReady: true,
    };
    const providerUnavailable = createCheckoutService({
      ...checkoutOptions,
      onlineProviderReady: false,
      financialConfiguration: () => ({
        taxTreatment: 'configured',
        taxConfigurationVersion: 'synthetic-test-v1',
      }),
    });
    const providerReview = await providerUnavailable.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'online',
    );
    expect(providerReview.state).toBe('not_ready');
    expect(providerReview.blockingIssues.map((issue) => issue.code)).toContain(
      'ONLINE_PAYMENT_UNAVAILABLE',
    );
    const unresolvedTax = createCheckoutService({
      ...checkoutOptions,
      financialConfiguration: () => ({
        taxTreatment: 'unresolved',
        taxConfigurationVersion: 'unresolved',
      }),
    });
    const taxReview = await unresolvedTax.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'online',
    );
    expect(taxReview.state).toBe('not_ready');
    expect(taxReview.blockingIssues.map((issue) => issue.code)).toContain(
      'FINANCIAL_PREREQUISITES_UNRESOLVED',
    );
    expect(await Order.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  }, 30_000);

  it.each(['weekly package', 'Combo Offer'])(
    'authoritative review rejects an archived %s without dropping its cart line',
    async (offering) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      await readyDailyReview(
        'online',
        customer,
        offering === 'weekly package' ? 'weekly' : 'combo',
      );
      if (offering === 'weekly package') {
        await weeklyService.update(
          weeklyPackage.id,
          weeklyPackage.version,
          { status: 'archived' },
          serviceRequest(admin.user._id),
        );
      } else {
        const current = await adminCall('get', `/api/v1/admin/combo-offers/${combo.id}`);
        const archived = await adminCall(
          'patch',
          `/api/v1/admin/combo-offers/${combo.id}`,
          current.body.data.version,
        ).send({ status: 'archived' });
        expect(archived.status).toBe(200);
      }
      const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
      const review = await checkoutService.review(
        customer.user._id,
        { cartId: cart.cartId, version: cart.__v },
        'online',
      );
      expect(review.state).toBe('not_ready');
      expect(review.blockingIssues.length).toBeGreaterThan(0);
      expect(
        cart.lines.some(
          (line) => line.type === (offering === 'weekly package' ? 'weekly' : 'combo'),
        ),
      ).toBe(true);
      expect(await Order.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
      expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(
        cart.lines.length,
      );
    },
  );

  it('rejects insufficient aggregate weekly capacity without creating purchase records', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await readyDailyReview('online', customer, 'weekly');
    let cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const limit = await VariantCapacityLimit.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    const reduced = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${limit.limitId}`,
      limit.__v,
    ).send({ maxQuantity: 1 });
    expect(reduced.status).toBe(200);
    cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const insufficient = await checkoutService.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'online',
    );
    expect(insufficient.state).toBe('not_ready');
    expect(insufficient.blockingIssues.map((issue) => issue.code)).toContain(
      'CAPACITY_LIMIT_EXCEEDED',
    );
    expect(await Order.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  }, 30_000);

  it.each([
    ['missing customer name', { name: ' ' }],
    ['missing account email', { email: '   ' }],
  ])('blocks checkout for %s without changing purchase state', async (_label, update) => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await readyDailyReview('online');
    await User.collection.updateOne({ _id: customer.user._id }, { $set: update });
    const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const review = await checkoutService.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'cod',
    );
    expect(review.state).toBe('not_ready');
    expect(review.blockingIssues.map((row) => row.code)).toContain('CUSTOMER_DETAILS_REQUIRED');
    expect(await Order.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(1);
  });

  it('accepts a Combo-only prepaid purchase using its independent accepted price', async () => {
    const accepted = await acceptPurchase('online', 'combo-only');
    const order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const payment = await Payment.findOne({ orderId: accepted.orderId }).lean();
    expect(order.status).toBe('confirmed');
    expect(order.termsSnapshot.lines.map((line) => line.type)).toEqual(['combo']);
    expect(order.termsSnapshot.financial.totalPaise).toBe(13_500);
    expect(payment).toMatchObject({ status: 'captured', amountPaise: 13_500 });
    expect(await Fulfillment.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await CapacityAllocation.countDocuments({ orderId: accepted.orderId })).toBeGreaterThan(
      0,
    );
  }, 30_000);

  it('rejects foreign-owner and unresolved online purchase cancellation previews', async () => {
    const accepted = await acceptPurchase('online');
    const line = accepted.order.termsSnapshot.lines[0];
    const foreignCustomer = await makePrincipal('customer');
    await expect(
      cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        foreignCustomer.user._id,
        'customer',
      ),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });

    const policy = await PaymentPolicy.findOne().lean();
    await checkoutService.updatePaymentPolicy(
      {
        expectedVersion: policy.__v,
        onlineEnabled: true,
      },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const pendingOrder = await Order.findOne({ orderId: pending.orderId }).lean();
    const pendingLine = pendingOrder.termsSnapshot.lines[0];
    const pendingPreview = await cancellationService.preview(
      {
        orderId: pendingOrder.orderId,
        expectedOrderVersion: pendingOrder.__v,
        selections: [{ lineId: pendingLine.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    expect(pendingPreview.eligible).toBe(false);
    expect(pendingPreview.issues.map((item) => item.code)).toEqual(
      expect.arrayContaining(['PURCHASE_NOT_ACCEPTED', 'PAYMENT_NOT_SETTLED']),
    );
    expect(pendingPreview.confirmation).toBeUndefined();
    expect(await Cancellation.countDocuments()).toBe(0);
    expect(await FinancialAdjustment.countDocuments()).toBe(0);
    expect(await Order.findOne({ orderId: pendingOrder.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'pending',
    });
    expect(await Payment.findOne({ orderId: pendingOrder.orderId }).lean()).toMatchObject({
      status: 'pending',
    });
    expect(
      await CapacityAllocation.countDocuments({ orderId: pendingOrder.orderId }),
    ).toBeGreaterThan(0);
  }, 60_000);

  it('previews and atomically confirms an owned daily online cancellation without restoring cart lines', async () => {
    const accepted = await acceptPurchase('online');
    const orderBefore = await Order.findOne({ orderId: accepted.orderId }).lean();
    const fulfillmentBefore = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const allocationBefore = await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean();
    const authorityBefore = await CapacityAuthority.findById(allocationBefore.authorityId).lean();
    const cartBefore = await Cart.findOne({ customerId: customer.user._id }).lean();
    const preview = await request(app)
      .post(`/api/v1/users/me/purchases/${accepted.orderId}/cancellations/preview`)
      .set('Origin', origin)
      .set('Cookie', `gm_customer_access=${customer.token}`)
      .set('X-CSRF-Token', customer.csrf)
      .send({
        expectedOrderVersion: orderBefore.__v,
        selections: [{ lineId: orderBefore.termsSnapshot.lines[0].lineId, quantity: 1 }],
      });

    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.headers['cache-control']).toContain('no-store');
    const customerAdminAttempt = await request(app)
      .post(`/api/v1/admin/orders/${accepted.orderId}/cancellations/preview`)
      .set('Origin', origin)
      .set('Cookie', `gm_customer_access=${customer.token}`)
      .set('X-CSRF-Token', customer.csrf)
      .send({
        expectedOrderVersion: orderBefore.__v,
        selections: [{ lineId: orderBefore.termsSnapshot.lines[0].lineId, quantity: 1 }],
        reasonCode: 'business_unable_to_fulfil',
        note: 'Customer attempts administrator-only cancellation.',
      });
    expect([401, 403]).toContain(customerAdminAttempt.status);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(preview.body.data.remainingQuantities).toMatchObject([
      { lineId: orderBefore.termsSnapshot.lines[0].lineId, remainingQuantity: 0 },
    ]);
    expect(preview.body.data).not.toHaveProperty('sourceDemand');
    expect(
      preview.body.data.capacityRelease.every(
        (item) => !('authorityId' in item) && !('allocationId' in item),
      ),
    ).toBe(true);
    const unauthorizedOrderMutation = await Order.findOne({ orderId: accepted.orderId });
    unauthorizedOrderMutation.cancellationRevision += 1;
    await expect(unauthorizedOrderMutation.save()).rejects.toThrow(
      /authorized domain transaction/u,
    );
    const unauthorizedFulfillmentMutation = await Fulfillment.findOne({
      fulfillmentId: fulfillmentBefore.fulfillmentId,
    });
    unauthorizedFulfillmentMutation.status = 'cancelled';
    await expect(unauthorizedFulfillmentMutation.save()).rejects.toThrow(
      /authorized domain transaction/u,
    );
    expect(await Cancellation.countDocuments()).toBe(0);
    expect(await FinancialAdjustment.countDocuments()).toBe(0);
    expect(await CapacityAuthority.findById(authorityBefore._id).lean()).toMatchObject({
      consumedQuantity: authorityBefore.consumedQuantity,
    });
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'confirmed',
      __v: orderBefore.__v,
    });
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillmentBefore.fulfillmentId }).lean(),
    ).toMatchObject({
      status: 'scheduled',
      __v: fulfillmentBefore.__v,
    });
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toEqual(
      cartBefore.lines,
    );

    const idempotencyKey = randomUUID().replaceAll('-', '');
    const confirmationBody = {
      confirmationId: preview.body.data.confirmation.confirmationId,
      confirmationToken: preview.body.data.confirmation.token,
    };
    const confirmed = await request(app)
      .post(`/api/v1/users/me/purchases/${accepted.orderId}/cancellations`)
      .set('Origin', origin)
      .set('Cookie', `gm_customer_access=${customer.token}`)
      .set('X-CSRF-Token', customer.csrf)
      .set('Idempotency-Key', idempotencyKey)
      .send(confirmationBody);
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.data).toMatchObject({
      orderId: accepted.orderId,
      orderStatus: 'cancelled',
      kind: 'ordinary',
      financial: {
        remainingPayablePaise: 0,
        refund: {
          status: 'pending_execution',
          amountPaise: orderBefore.termsSnapshot.financial.totalPaise,
        },
      },
    });
    expect(confirmed.body.data.financial).not.toHaveProperty('codObligationReductionPaise');
    const replay = await request(app)
      .post(`/api/v1/users/me/purchases/${accepted.orderId}/cancellations`)
      .set('Origin', origin)
      .set('Cookie', `gm_customer_access=${customer.token}`)
      .set('X-CSRF-Token', customer.csrf)
      .set('Idempotency-Key', idempotencyKey)
      .send(confirmationBody);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toMatchObject({
      cancellationId: confirmed.body.data.cancellationId,
      idempotent: true,
    });

    const orderAfter = await Order.findOne({ orderId: accepted.orderId }).lean();
    const fulfillmentAfter = await Fulfillment.findOne({
      fulfillmentId: fulfillmentBefore.fulfillmentId,
    }).lean();
    const allocationAfter = await CapacityAllocation.findOne({
      allocationId: allocationBefore.allocationId,
    }).lean();
    const authorityAfter = await CapacityAuthority.findById(allocationBefore.authorityId).lean();
    expect(orderAfter).toMatchObject({ status: 'cancelled', cancellationRevision: 1 });
    expect(fulfillmentAfter).toMatchObject({ status: 'cancelled', __v: fulfillmentBefore.__v + 1 });
    expect(allocationAfter).toMatchObject({
      consumedQuantity: 0,
      releasedQuantity: allocationBefore.demandQuantity,
    });
    expect(authorityAfter).toMatchObject({
      consumedQuantity: authorityBefore.consumedQuantity - 1,
    });
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(1);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    const protectedOrder = await Order.findOne({ orderId: accepted.orderId });
    protectedOrder.cancellationRevision += 1;
    await expect(protectedOrder.save()).rejects.toThrow(/authorized domain transaction/u);
    const protectedFulfillment = await Fulfillment.findOne({
      fulfillmentId: fulfillmentBefore.fulfillmentId,
    });
    protectedFulfillment.status = 'prepared';
    await expect(protectedFulfillment.save()).rejects.toThrow(/authorized domain transaction/u);
    const protectedCancellation = await Cancellation.findOne({ orderId: accepted.orderId });
    await expect(protectedCancellation.deleteOne()).rejects.toThrow(/cannot be deleted/u);
    await expect(Cancellation.deleteMany({ orderId: accepted.orderId })).rejects.toThrow(
      /append-only/u,
    );
    await expect(
      CancellationEvent.updateOne(
        { orderId: accepted.orderId },
        { $set: { reasonCode: 'tampered' } },
      ),
    ).rejects.toThrow(/append-only/u);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await Payment.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'captured',
    });
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toEqual([]);
    const recovered = await request(app)
      .get(`/api/v1/users/me/purchases/${accepted.orderId}`)
      .set('Cookie', `gm_customer_access=${customer.token}`);
    expect(recovered.status).toBe(200);
    expect(recovered.body.data.cancellation).toMatchObject({
      adjustedPayablePaise: 0,
      refundObligations: [
        {
          status: 'pending_execution',
          amountPaise: orderBefore.termsSnapshot.financial.totalPaise,
        },
      ],
    });
    expect(recovered.body.data.cancellation.lines).toMatchObject([
      { originalQuantity: 1, cancelledQuantity: 1, remainingQuantity: 0 },
    ]);
    expect(recovered.body.data.cancellation).not.toHaveProperty('codOutstandingPaise');
    expect(recovered.body.data.cancellation).not.toHaveProperty('collections');
    expect(recovered.body.data.cancellation).not.toHaveProperty('fulfillmentAdjustments');
  }, 60_000);

  it.each([
    ['morning', '2026-12-20', '21:00:00'],
    ['noon', '2026-12-21', '00:00:00'],
  ])(
    'enforces the exclusive %s cancellation cutoff at one millisecond before and exactly at the boundary',
    async (slot, cutoffDate, cutoffTime) => {
      const accepted = await acceptPurchase('online', slot === 'morning' ? 'morning' : null);
      const line = accepted.order.termsSnapshot.lines[0];
      const cutoff = businessDateTimeToUtc(cutoffDate, cutoffTime);
      const before = new Date(cutoff.getTime() - 1);
      clock = before;
      const eligible = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        customer.user._id,
        'customer',
      );
      expect(eligible.confirmation.confirmationId).toBeDefined();
      clock = cutoff;
      const closed = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        customer.user._id,
        'customer',
      );
      expect(closed.eligible).toBe(false);
      expect(closed.issues.map((item) => item.code)).toContain('CANCELLATION_CUTOFF_PASSED');
      clock = new Date(cutoff.getTime() + 1);
      const closedAfter = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        customer.user._id,
        'customer',
      );
      expect(closedAfter.eligible).toBe(false);
      expect(closedAfter.issues.map((item) => item.code)).toContain('CANCELLATION_CUTOFF_PASSED');
      expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
        status: 'confirmed',
      });
    },
    60_000,
  );

  it.each([
    ['breakfast-weekly', '2026-12-20', '21:00:00'],
    ['weekly', '2026-12-21', '00:00:00'],
  ])(
    'enforces the exclusive weekly %s cancellation cutoff before and at the boundary',
    async (offering, cutoffDate, cutoffTime) => {
      const accepted = await acceptPurchase('online', offering);
      const line = accepted.order.termsSnapshot.lines.find((item) => item.type === 'weekly');
      const cutoff = businessDateTimeToUtc(cutoffDate, cutoffTime);
      clock = new Date(cutoff.getTime() - 1);
      const eligible = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        customer.user._id,
        'customer',
      );
      expect(eligible.confirmation.confirmationId).toBeDefined();
      clock = cutoff;
      const closed = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        customer.user._id,
        'customer',
      );
      expect(closed.eligible).toBe(false);
      expect(closed.issues.map((item) => item.code)).toContain('CANCELLATION_CUTOFF_PASSED');
      clock = new Date(cutoff.getTime() + 1);
      const closedAfter = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        customer.user._id,
        'customer',
      );
      expect(closedAfter.eligible).toBe(false);
      expect(closedAfter.issues.map((item) => item.code)).toContain('CANCELLATION_CUTOFF_PASSED');
      expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
        status: 'confirmed',
      });
    },
    60_000,
  );

  it('cancels exact partial daily quantities and enforces cumulative cancellation ceilings', async () => {
    const accepted = await acceptPurchase('online', null, customer, 3);
    const line = accepted.order.termsSnapshot.lines[0];
    const firstPreview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    const first = await cancellationService.confirm(
      {
        confirmationId: firstPreview.confirmation.confirmationId,
        confirmationToken: firstPreview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    expect(first.financial).toMatchObject({
      merchandiseReductionPaise: line.unitPricePaise,
      remainingPayablePaise:
        accepted.order.termsSnapshot.financial.totalPaise - line.unitPricePaise,
    });
    expect(first.financial).not.toHaveProperty('codObligationReductionPaise');
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'confirmed',
      cancellationRevision: 1,
    });
    expect(await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      consumedQuantity: 2,
      committedQuantity: 0,
      releasedQuantity: 1,
    });

    const afterFirst = await Order.findOne({ orderId: accepted.orderId }).lean();
    const excessive = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: afterFirst.__v,
        selections: [{ lineId: line.lineId, quantity: 3 }],
      },
      customer.user._id,
      'customer',
    );
    expect(excessive.eligible).toBe(false);
    expect(excessive.issues.map((item) => item.code)).toContain('CANCELLATION_QUANTITY_EXCEEDED');

    const secondPreview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: afterFirst.__v,
        selections: [{ lineId: line.lineId, quantity: 2 }],
      },
      customer.user._id,
      'customer',
    );
    const second = await cancellationService.confirm(
      {
        confirmationId: secondPreview.confirmation.confirmationId,
        confirmationToken: secondPreview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    expect(second.financial.remainingPayablePaise).toBe(0);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(2);
    expect(
      await FinancialAdjustment.aggregate([
        { $match: { orderId: accepted.orderId } },
        { $group: { _id: null, reduction: { $sum: '$merchandiseReductionPaise' } } },
      ]),
    ).toMatchObject([{ reduction: line.unitPricePaise * 3 }]);
    expect(await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      consumedQuantity: 0,
      releasedQuantity: 3,
    });
  }, 60_000);

  it('creates cumulative pending Combo refunds once without exceeding captured payment', async () => {
    const accepted = await acceptPurchase('online', 'combo-only', customer, 2);
    const originalPayment = await Payment.findOne({ orderId: accepted.orderId }).lean();
    const comboLine = accepted.order.termsSnapshot.lines[0];
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: comboLine.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    expect(preview.lineChanges).toMatchObject([
      {
        lineId: comboLine.lineId,
        type: 'combo',
        quantity: 1,
        merchandiseReductionPaise: comboLine.unitPricePaise,
      },
    ]);
    expect(preview.capacityRelease.reduce((total, row) => total + row.quantity, 0)).toBe(
      comboLine.components.reduce((total, component) => total + component.quantityPerOffer, 0),
    );
    const confirmationInput = {
      confirmationId: preview.confirmation.confirmationId,
      confirmationToken: preview.confirmation.token,
    };
    const operationId = randomUUID().replaceAll('-', '');
    const result = await cancellationService.confirm(
      confirmationInput,
      customer.user._id,
      'customer',
      operationId,
    );
    const replay = await cancellationService.confirm(
      confirmationInput,
      customer.user._id,
      'customer',
      operationId,
    );
    expect(replay).toMatchObject({ cancellationId: result.cancellationId, idempotent: true });
    const firstObligation = await RefundObligation.findOne({
      orderId: accepted.orderId,
    }).lean();
    const paymentAfter = await Payment.findOne({ paymentId: originalPayment.paymentId }).lean();
    expect(result.financial.refund).toMatchObject({ status: 'pending_execution', currency: 'INR' });
    expect(firstObligation).toMatchObject({
      amountPaise: comboLine.unitPricePaise,
      status: 'pending_execution',
      currency: 'INR',
    });
    const afterFirst = await Order.findOne({ orderId: accepted.orderId }).lean();
    const secondPreview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: afterFirst.__v,
        selections: [{ lineId: comboLine.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    await expect(
      cancellationService.confirm(
        {
          confirmationId: secondPreview.confirmation.confirmationId,
          confirmationToken: secondPreview.confirmation.token,
        },
        customer.user._id,
        'customer',
        operationId,
      ),
    ).rejects.toMatchObject({ code: 'CANCELLATION_IDEMPOTENCY_CONFLICT' });
    const second = await cancellationService.confirm(
      {
        confirmationId: secondPreview.confirmation.confirmationId,
        confirmationToken: secondPreview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    expect(second.orderStatus).toBe('cancelled');
    expect(second.financial.remainingPayablePaise).toBe(0);
    expect(paymentAfter).toMatchObject({
      status: 'captured',
      amountPaise: originalPayment.amountPaise,
      verifiedAmountPaise: originalPayment.verifiedAmountPaise,
    });
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(2);
    const refunds = await RefundObligation.find({ orderId: accepted.orderId }).lean();
    expect(refunds.every((item) => item.status === 'pending_execution')).toBe(true);
    expect(refunds.reduce((sum, item) => sum + item.amountPaise, 0)).toBe(
      originalPayment.verifiedAmountPaise,
    );
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(2);
    expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(2);
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'cancelled',
      cancellationRevision: 2,
    });
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBeGreaterThan(0);
  }, 60_000);

  it('cancels a mixed daily and Combo online purchase atomically without double-counting component value', async () => {
    const accepted = await acceptPurchase('online', 'combo');
    const selections = accepted.order.termsSnapshot.lines.map((line) => ({
      lineId: line.lineId,
      quantity: line.quantity,
    }));
    const preview = await cancellationService.preview(
      { orderId: accepted.orderId, expectedOrderVersion: accepted.order.__v, selections },
      customer.user._id,
      'customer',
    );
    const expectedMerchandise = accepted.order.termsSnapshot.lines.reduce(
      (sum, line) => sum + line.lineTotalPaise,
      0,
    );
    expect(preview.financial.merchandiseReductionPaise).toBe(expectedMerchandise);
    expect(preview.financial.payableReductionPaise).toBe(
      accepted.order.termsSnapshot.financial.totalPaise,
    );
    const result = await cancellationService.confirm(
      {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    const allocations = await CapacityAllocation.find({ orderId: accepted.orderId }).lean();
    expect(result.orderStatus).toBe('cancelled');
    expect(
      allocations.every(
        (row) => row.consumedQuantity === 0 && row.releasedQuantity === row.demandQuantity,
      ),
    ).toBe(true);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(
      await FinancialAdjustment.countDocuments({
        orderId: accepted.orderId,
        payableReductionPaise: accepted.order.termsSnapshot.financial.totalPaise,
      }),
    ).toBe(1);
  }, 60_000);

  it('cancels one whole weekly package quantity from a multi-package purchase', async () => {
    const accepted = await acceptPurchase('online', 'weekly', customer, 2);
    const weeklyLine = accepted.order.termsSnapshot.lines.find((line) => line.type === 'weekly');
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: weeklyLine.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    expect(preview.lineChanges).toMatchObject([
      {
        lineId: weeklyLine.lineId,
        quantity: 1,
        merchandiseReductionPaise: weeklyLine.unitPricePaise,
        weeklyDates: expect.arrayContaining([
          { deliveryDate: '2026-12-21', quantity: 1 },
          { deliveryDate: '2026-12-22', quantity: 1 },
          { deliveryDate: '2026-12-23', quantity: 1 },
          { deliveryDate: '2026-12-24', quantity: 1 },
          { deliveryDate: '2026-12-25', quantity: 1 },
        ]),
      },
    ]);
    const result = await cancellationService.confirm(
      {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    expect(result.orderStatus).toBe('confirmed');
    const summary = await cancellationService.summary(customer.user._id, accepted.orderId);
    expect(summary.lines.find((line) => line.lineId === weeklyLine.lineId)).toMatchObject({
      originalQuantity: 2,
      cancelledQuantity: 1,
      remainingQuantity: 1,
      availableCompletePackageQuantity: 1,
      remainingByDate: [
        { deliveryDate: '2026-12-21', quantity: 1 },
        { deliveryDate: '2026-12-22', quantity: 1 },
        { deliveryDate: '2026-12-23', quantity: 1 },
        { deliveryDate: '2026-12-24', quantity: 1 },
        { deliveryDate: '2026-12-25', quantity: 1 },
      ],
    });
    expect(
      await Fulfillment.countDocuments({ orderId: accepted.orderId, status: 'scheduled' }),
    ).toBe(5);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(5);
  }, 60_000);

  it('cancels a weekly package as one complete five-date unit using its original allocation', async () => {
    const accepted = await acceptPurchase('online', 'weekly');
    const weeklyLine = accepted.order.termsSnapshot.lines.find((line) => line.type === 'weekly');
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: weeklyLine.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    expect(preview.confirmation.confirmationId).toBeDefined();
    expect(preview.financial.merchandiseReductionPaise).toBe(weeklyLine.lineTotalPaise);
    expect(preview.fulfillmentChanges).toHaveLength(5);
    expect(
      preview.remainingQuantities.find((line) => line.lineId === weeklyLine.lineId),
    ).toMatchObject({
      lineId: weeklyLine.lineId,
      remainingQuantity: 0,
      remainingByDate: Array(5).fill({ quantity: 0 }),
    });
    const result = await cancellationService.confirm(
      {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    const allocations = await CapacityAllocation.find({ orderId: accepted.orderId }).lean();
    const fulfillments = await Fulfillment.find({ orderId: accepted.orderId }).lean();
    expect(result.orderStatus).toBe('in_progress');
    expect(allocations).toHaveLength(5);
    expect(allocations.reduce((sum, row) => sum + row.releasedQuantity, 0)).toBe(5);
    expect(allocations.find((row) => row.deliveryDate === '2026-12-21')).toMatchObject({
      consumedQuantity: 1,
      releasedQuantity: 1,
      demandQuantity: 2,
    });
    expect(fulfillments.filter((row) => row.deliveryDate === '2026-12-21')).toHaveLength(1);
    expect(fulfillments.find((row) => row.deliveryDate === '2026-12-21').status).toBe('scheduled');
    expect(
      fulfillments
        .filter((row) => row.deliveryDate !== '2026-12-21')
        .every((row) => row.status === 'cancelled'),
    ).toBe(true);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(1);
  }, 60_000);

  it('keeps exceptional partial-week date quantities exact and rejects a second cancellation of that date', async () => {
    const accepted = await acceptPurchase('online', 'weekly');
    const weeklyLine = accepted.order.termsSnapshot.lines.find((line) => line.type === 'weekly');
    const path = `/api/v1/admin/orders/${accepted.orderId}/cancellations/preview`;
    const previewResponse = await adminCall('post', path).send({
      expectedOrderVersion: accepted.order.__v,
      selections: [{ lineId: weeklyLine.lineId, quantity: 1, deliveryDates: ['2026-12-22'] }],
      reasonCode: 'business_unable_to_fulfil',
      note: 'Supplier cannot deliver Tuesday package meal.',
    });
    expect(previewResponse.status, JSON.stringify(previewResponse.body)).toBe(200);
    const confirmed = await adminCall(
      'post',
      `/api/v1/admin/orders/${accepted.orderId}/cancellations`,
    )
      .set('Idempotency-Key', randomUUID().replaceAll('-', ''))
      .send({
        confirmationId: previewResponse.body.data.confirmation.confirmationId,
        confirmationToken: previewResponse.body.data.confirmation.token,
      });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    const recovered = await request(app)
      .get(`/api/v1/users/me/purchases/${accepted.orderId}`)
      .set('Cookie', `gm_customer_access=${customer.token}`);
    expect(
      recovered.body.data.cancellation.lines.find((line) => line.lineId === weeklyLine.lineId),
    ).toMatchObject({
      lineId: weeklyLine.lineId,
      originalQuantity: 1,
      cancelledQuantity: 0,
      remainingQuantity: 1,
      availableCompletePackageQuantity: 0,
      remainingByDate: [
        { deliveryDate: '2026-12-21', quantity: 1 },
        { deliveryDate: '2026-12-22', quantity: 0 },
        { deliveryDate: '2026-12-23', quantity: 1 },
        { deliveryDate: '2026-12-24', quantity: 1 },
        { deliveryDate: '2026-12-25', quantity: 1 },
      ],
    });
    const orderAfter = await Order.findOne({ orderId: accepted.orderId }).lean();
    const duplicateDate = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: orderAfter.__v,
        selections: [{ lineId: weeklyLine.lineId, quantity: 1, deliveryDates: ['2026-12-22'] }],
        reasonCode: 'business_unable_to_fulfil',
        note: 'Retry the same date adjustment.',
      },
      admin.user._id,
      'admin',
    );
    expect(duplicateDate.eligible).toBe(false);
    expect(duplicateDate.issues.map((item) => item.code)).toContain(
      'CANCELLATION_QUANTITY_EXCEEDED',
    );
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(1);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(1);
  }, 60_000);

  it.each([
    'after_capacity_release',
    'after_cancellation_record',
    'after_financial_adjustment',
    'after_refund_obligation',
    'after_fulfillment_update',
    'after_parent_update',
    'after_cancellation_event',
    'after_confirmation_consumption',
  ])(
    'rolls back cancellation stage %s and safely retries once',
    async (stage) => {
      const paymentMethod = 'online';
      const accepted = await acceptPurchase(paymentMethod);
      const line = accepted.order.termsSnapshot.lines[0];
      const preview = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        customer.user._id,
        'customer',
      );
      const key = randomUUID().replaceAll('-', '');
      const confirmationInput = {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      };
      cancellationFailureStage = stage;
      await expect(
        cancellationService.confirm(confirmationInput, customer.user._id, 'customer', key),
      ).rejects.toThrow(`Injected cancellation failure at ${stage}`);
      cancellationFailureStage = null;
      expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(
        await CapacityAllocationEvent.countDocuments({
          orderId: accepted.orderId,
          eventType: 'consumption_released',
        }),
      ).toBe(0);
      expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
        status: 'confirmed',
        __v: accepted.order.__v,
      });
      expect(await Fulfillment.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
        status: 'scheduled',
      });
      expect(
        await CancellationConfirmation.findOne({ orderId: accepted.orderId }).lean(),
      ).toMatchObject({ state: 'issued', cancellationId: null });
      const retried = await cancellationService.confirm(
        confirmationInput,
        customer.user._id,
        'customer',
        key,
      );
      expect(retried.orderStatus).toBe('cancelled');
      expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(1);
      expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(1);
      expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(1);
      expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(
        paymentMethod === 'online' ? 1 : 0,
      );
      expect(
        await CapacityAllocationEvent.countDocuments({
          orderId: accepted.orderId,
          eventType: 'consumption_released',
        }),
      ).toBe(1);
    },
    60_000,
  );

  it('serializes overlapping cancellations of the same remaining daily quantity', async () => {
    const accepted = await acceptPurchase('online');
    const lineId = accepted.order.termsSnapshot.lines[0].lineId;
    const previews = await Promise.all(
      Array.from({ length: 2 }, () =>
        cancellationService.preview(
          {
            orderId: accepted.orderId,
            expectedOrderVersion: accepted.order.__v,
            selections: [{ lineId, quantity: 1 }],
          },
          customer.user._id,
          'customer',
        ),
      ),
    );
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let arrived = 0;
    afterCancellationReadHook = async () => {
      if (arrived >= 2) return;
      arrived += 1;
      if (arrived === 2) release();
      await gate;
    };
    const outcomes = await Promise.allSettled(
      previews.map((preview, index) =>
        cancellationService.confirm(
          {
            confirmationId: preview.confirmation.confirmationId,
            confirmationToken: preview.confirmation.token,
          },
          customer.user._id,
          'customer',
          `concurrent-cancel-${index}-${randomUUID()}`,
        ),
      ),
    );
    afterCancellationReadHook = async () => {};
    expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((item) => item.status === 'rejected')).toHaveLength(1);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(1);
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'cancelled',
      cancellationRevision: 1,
    });
    expect(await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      consumedQuantity: 0,
      releasedQuantity: 1,
    });
  }, 60_000);

  it('serializes cancellations of different fulfillments within one parent purchase', async () => {
    const accepted = await acceptPurchase('online', 'weekly');
    const weeklyLine = accepted.order.termsSnapshot.lines.find((line) => line.type === 'weekly');
    const dates = ['2026-12-22', '2026-12-23'];
    const previews = await Promise.all(
      dates.map((deliveryDate) =>
        cancellationService.preview(
          {
            orderId: accepted.orderId,
            expectedOrderVersion: accepted.order.__v,
            selections: [{ lineId: weeklyLine.lineId, quantity: 1, deliveryDates: [deliveryDate] }],
            reasonCode: 'business_unable_to_fulfil',
            note: `Authorized delivery correction for ${deliveryDate}.`,
          },
          admin.user._id,
          'admin',
        ),
      ),
    );
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let arrivals = 0;
    afterCancellationReadHook = async () => {
      arrivals += 1;
      if (arrivals === 2) release();
      if (arrivals <= 2) await gate;
    };
    const outcomes = await Promise.allSettled(
      previews.map((preview, index) =>
        cancellationService.confirm(
          {
            confirmationId: preview.confirmation.confirmationId,
            confirmationToken: preview.confirmation.token,
          },
          admin.user._id,
          'admin',
          `sibling-cancel-${index}-${randomUUID()}`,
        ),
      ),
    );
    afterCancellationReadHook = async () => {};
    expect(arrivals).toBeGreaterThanOrEqual(2);
    expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((item) => item.status === 'rejected')).toHaveLength(1);
    const acceptedIndex = outcomes.findIndex((item) => item.status === 'fulfilled');
    const retryIndex = 1 - acceptedIndex;
    const currentOrder = await Order.findOne({ orderId: accepted.orderId }).lean();
    const retryPreview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: currentOrder.__v,
        selections: [
          { lineId: weeklyLine.lineId, quantity: 1, deliveryDates: [dates[retryIndex]] },
        ],
        reasonCode: 'business_unable_to_fulfil',
        note: `Retry authorized delivery correction for ${dates[retryIndex]}.`,
      },
      admin.user._id,
      'admin',
    );
    await cancellationService.confirm(
      {
        confirmationId: retryPreview.confirmation.confirmationId,
        confirmationToken: retryPreview.confirmation.token,
      },
      admin.user._id,
      'admin',
      `sibling-cancel-retry-${randomUUID()}`,
    );
    const summary = await cancellationService.summary(customer.user._id, accepted.orderId);
    expect(summary.lines.find((item) => item.lineId === weeklyLine.lineId)).toMatchObject({
      originalQuantity: 1,
      cancelledQuantity: 0,
      remainingQuantity: 1,
      availableCompletePackageQuantity: 0,
      remainingByDate: [
        { deliveryDate: '2026-12-21', quantity: 1 },
        { deliveryDate: '2026-12-22', quantity: 0 },
        { deliveryDate: '2026-12-23', quantity: 0 },
        { deliveryDate: '2026-12-24', quantity: 1 },
        { deliveryDate: '2026-12-25', quantity: 1 },
      ],
    });
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(2);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(2);
    expect(
      await Fulfillment.countDocuments({ orderId: accepted.orderId, status: 'cancelled' }),
    ).toBe(2);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(2);
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'in_progress',
      cancellationRevision: 2,
    });
  }, 90_000);

  it('allows an audited exceptional cancellation after commitment while preserving committed capacity', async () => {
    const accepted = await acceptPurchase('online');
    const fulfillment = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const lifecycle = createFulfillmentLifecycleService({ clock: () => clock });
    await lifecycle.commitProduction(
      {
        fulfillmentId: fulfillment.fulfillmentId,
        operationId: randomUUID(),
        expectedVersion: fulfillment.__v,
        reasonCode: 'procurement_committed',
        note: 'Supplier batch allocated to this delivery.',
      },
      admin.user._id,
    );
    const committed = await Fulfillment.findOne({
      fulfillmentId: fulfillment.fulfillmentId,
    }).lean();
    const ordinary = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: accepted.order.termsSnapshot.lines[0].lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    expect(ordinary.eligible).toBe(false);
    expect(ordinary.issues.map((item) => item.code)).toContain('PRODUCTION_COMMITTED');
    const exceptional = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: accepted.order.termsSnapshot.lines[0].lineId, quantity: 1 }],
        reasonCode: 'business_unable_to_fulfil',
        note: 'Supplier confirmed the order cannot be fulfilled.',
      },
      admin.user._id,
      'admin',
    );
    const result = await cancellationService.confirm(
      {
        confirmationId: exceptional.confirmation.confirmationId,
        confirmationToken: exceptional.confirmation.token,
      },
      admin.user._id,
      'admin',
      randomUUID().replaceAll('-', ''),
    );
    const allocation = await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean();
    const authority = await CapacityAuthority.findById(allocation.authorityId).lean();
    const fulfillmentAfter = await Fulfillment.findOne({
      fulfillmentId: fulfillment.fulfillmentId,
    }).lean();
    expect(result.orderStatus).toBe('cancelled');
    expect(allocation).toMatchObject({
      consumedQuantity: 1,
      committedQuantity: 1,
      releasedQuantity: 0,
    });
    expect(authority).toMatchObject({ consumedQuantity: 1, committedQuantity: 1 });
    expect(fulfillmentAfter.productionCommittedAt).toEqual(committed.productionCommittedAt);
    expect(fulfillmentAfter.status).toBe('cancelled');
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(0);
    expect(await Cancellation.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      capacityOutcome: 'committed_demand_preserved',
    });
  }, 60_000);

  it('rejects cancellation when production commitment wins the overlapping transaction race', async () => {
    const accepted = await acceptPurchase('online');
    const fulfillment = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const line = accepted.order.termsSnapshot.lines[0];
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    let signal;
    let resume;
    const reached = new Promise((resolve) => {
      signal = resolve;
    });
    const held = new Promise((resolve) => {
      resume = resolve;
    });
    let pauseOnce = true;
    afterCancellationReadHook = async () => {
      if (!pauseOnce) return;
      pauseOnce = false;
      signal();
      await held;
    };
    const cancellation = cancellationService.confirm(
      {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    await reached;
    const lifecycle = createFulfillmentLifecycleService({ clock: () => clock });
    await lifecycle.commitProduction(
      {
        fulfillmentId: fulfillment.fulfillmentId,
        operationId: randomUUID(),
        expectedVersion: fulfillment.__v,
        reasonCode: 'procurement_committed',
        note: 'Production demand committed before cancellation.',
      },
      admin.user._id,
    );
    resume();
    afterCancellationReadHook = async () => {};
    await expect(cancellation).rejects.toMatchObject({ code: 'CANCELLATION_VERSION_CONFLICT' });
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillment.fulfillmentId }).lean(),
    ).toMatchObject({
      status: 'scheduled',
      productionCommittedAt: expect.any(Date),
    });
    expect(await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      consumedQuantity: 1,
      committedQuantity: 1,
      releasedQuantity: 0,
    });
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'confirmed',
    });
  }, 60_000);

  it('rejects cancellation when fulfillment progression wins the overlapping transaction race', async () => {
    const accepted = await acceptPurchase('online');
    const fulfillment = await Fulfillment.findOne({ orderId: accepted.orderId }).lean();
    const line = accepted.order.termsSnapshot.lines[0];
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    let signal;
    let resume;
    const reached = new Promise((resolve) => {
      signal = resolve;
    });
    const held = new Promise((resolve) => {
      resume = resolve;
    });
    let pauseOnce = true;
    afterCancellationReadHook = async () => {
      if (!pauseOnce) return;
      pauseOnce = false;
      signal();
      await held;
    };
    const cancellation = cancellationService.confirm(
      {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    await reached;
    const lifecycle = createFulfillmentLifecycleService({ clock: () => clock });
    await lifecycle.transition(
      {
        fulfillmentId: fulfillment.fulfillmentId,
        operationId: randomUUID(),
        expectedVersion: fulfillment.__v,
        status: 'preparing',
      },
      admin.user._id,
    );
    resume();
    afterCancellationReadHook = async () => {};
    await expect(cancellation).rejects.toMatchObject({ code: 'CANCELLATION_VERSION_CONFLICT' });
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(
      await Fulfillment.findOne({ fulfillmentId: fulfillment.fulfillmentId }).lean(),
    ).toMatchObject({ status: 'preparing', productionCommittedAt: expect.any(Date) });
    expect(await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      consumedQuantity: 1,
      committedQuantity: 1,
      releasedQuantity: 0,
    });
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'in_progress',
    });
  }, 60_000);

  it('serializes exact cancellation release with the administrator capacity mutation', async () => {
    const accepted = await acceptPurchase('online');
    const line = accepted.order.termsSnapshot.lines[0];
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: accepted.order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    const limit = await VariantCapacityLimit.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    let signal;
    let resume;
    const reached = new Promise((resolve) => {
      signal = resolve;
    });
    const held = new Promise((resolve) => {
      resume = resolve;
    });
    let pauseOnce = true;
    afterCancellationReadHook = async () => {
      if (!pauseOnce) return;
      pauseOnce = false;
      signal();
      await held;
    };
    const cancellation = cancellationService.confirm(
      {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      },
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    await reached;
    const disabled = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${limit.limitId}`,
      limit.__v,
    ).send({ state: 'disabled' });
    expect(disabled.status, JSON.stringify(disabled.body)).toBe(200);
    resume();
    afterCancellationReadHook = async () => {};
    const result = await cancellation;
    expect(result.orderStatus).toBe('cancelled');
    expect(await VariantCapacityLimit.findOne({ limitId: limit.limitId }).lean()).toMatchObject({
      state: 'disabled',
    });
    expect(await CapacityAllocation.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      consumedQuantity: 0,
      releasedQuantity: 1,
    });
    expect(
      await CapacityAuthority.findOne({
        productId: products[0].product._id,
        variantId: products[0].variantId,
        deliveryDate: '2026-12-21',
      }).lean(),
    ).toMatchObject({ reservedQuantity: 0, consumedQuantity: 0, committedQuantity: 0 });
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(1);
  }, 60_000);

  it.each([
    'after_capacity_release',
    'after_cancellation_record',
    'after_financial_adjustment',
    'after_refund_obligation',
    'after_fulfillment_update',
    'after_parent_update',
    'after_cancellation_event',
    'after_confirmation_consumption',
  ])(
    'rolls back cancellation stage %s and safely retries once',
    async (stage) => {
      const paymentMethod = 'online';
      const accepted = await acceptPurchase(paymentMethod);
      const line = accepted.order.termsSnapshot.lines[0];
      const preview = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: accepted.order.__v,
          selections: [{ lineId: line.lineId, quantity: 1 }],
        },
        customer.user._id,
        'customer',
      );
      const input = {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      };
      const key = randomUUID().replaceAll('-', '');
      cancellationFailureStage = stage;
      await expect(
        cancellationService.confirm(input, customer.user._id, 'customer', key),
      ).rejects.toThrow(`Injected cancellation failure at ${stage}`);
      cancellationFailureStage = null;
      expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(
        await CapacityAllocationEvent.countDocuments({
          orderId: accepted.orderId,
          eventType: 'consumption_released',
        }),
      ).toBe(0);
      expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
        status: 'confirmed',
        __v: accepted.order.__v,
      });
      expect(await Fulfillment.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
        status: 'scheduled',
      });
      expect(
        await CancellationConfirmation.findOne({ orderId: accepted.orderId }).lean(),
      ).toMatchObject({
        state: 'issued',
        cancellationId: null,
      });
      const retried = await cancellationService.confirm(input, customer.user._id, 'customer', key);
      expect(retried.orderStatus).toBe('cancelled');
      expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(1);
      expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(1);
      expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(1);
      expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(
        paymentMethod === 'online' ? 1 : 0,
      );
      expect(
        await CapacityAllocationEvent.countDocuments({
          orderId: accepted.orderId,
          eventType: 'consumption_released',
        }),
      ).toBeGreaterThan(0);
    },
    60_000,
  );

  it.each(['deleted', 'foreign'])(
    'rejects a %s selected address without substitution or partial purchase effects',
    async (condition) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      await readyDailyReview('online');
      const ownerBook = await CustomerAddressBook.findOne({ customerId: customer.user._id });
      const selectedId = (await Cart.findOne({ customerId: customer.user._id })).selectedAddressId;
      if (condition === 'deleted') {
        await CustomerAddressBook.collection.updateOne(
          { _id: ownerBook._id },
          { $pull: { addresses: { addressId: selectedId } } },
        );
      } else {
        const other = await makePrincipal('customer');
        const address = ownerBook.addresses.find((row) => row.addressId === selectedId).toObject();
        await CustomerAddressBook.create({
          customerId: other.user._id,
          addresses: [address],
          defaultAddressId: selectedId,
        });
        await CustomerAddressBook.collection.updateOne(
          { _id: ownerBook._id },
          { $pull: { addresses: { addressId: selectedId } } },
        );
      }
      const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
      const review = await checkoutService.review(
        customer.user._id,
        { cartId: cart.cartId, version: cart.__v },
        'cod',
      );
      expect(review.state).toBe('not_ready');
      expect(review.blockingIssues.map((row) => row.code)).toContain('ADDRESS_REQUIRED');
      expect(await Order.countDocuments()).toBe(0);
      expect(await Payment.countDocuments()).toBe(0);
      expect(await Fulfillment.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
      const unchanged = await Cart.findOne({ customerId: customer.user._id }).lean();
      expect(unchanged.selectedAddressId).toBe(selectedId);
      expect(unchanged.lines).toHaveLength(1);
    },
  );

  it('rejects empty and logically expired carts without issuing confirmations or purchase effects', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const emptyCart = await Cart.create({
      customerId: customer.user._id,
      lines: [],
      expiresAt: new Date(clock.getTime() + 60_000),
    });
    const emptyReview = await checkoutService.review(
      customer.user._id,
      { cartId: emptyCart.cartId, version: emptyCart.__v },
      'cod',
    );
    expect(emptyReview.blockingIssues.map((row) => row.code)).toContain('CART_EMPTY');
    expect(await CheckoutConfirmation.countDocuments()).toBe(0);
    expect(await Order.countDocuments()).toBe(0);

    await readyDailyReview('online');
    await Cart.collection.updateOne(
      { customerId: customer.user._id },
      { $set: { expiresAt: new Date(clock.getTime() - 1) } },
    );
    const expired = await Cart.findOne({ customerId: customer.user._id }).lean();
    const expiredReview = await checkoutService.review(
      customer.user._id,
      { cartId: expired.cartId, version: expired.__v },
      'cod',
    );
    expect(expiredReview.blockingIssues.map((row) => row.code)).toContain('CART_EXPIRED');
    expect(await Order.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  });

  it('rejects an invalid weekly configuration as a complete cart without dropping its selection', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await readyDailyReview('online', customer, 'weekly');
    const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const weekly = cart.lines.find((line) => line.type === 'weekly');
    await Cart.collection.updateOne(
      { customerId: customer.user._id },
      { $set: { 'lines.$[weekly].selections': weekly.selections.slice(0, 4) } },
      { arrayFilters: [{ 'weekly.lineId': weekly.lineId }] },
    );
    const changed = await Cart.findOne({ customerId: customer.user._id }).lean();
    const review = await checkoutService.review(
      customer.user._id,
      { cartId: changed.cartId, version: changed.__v },
      'online',
    );
    expect(review.state).toBe('not_ready');
    expect(review.blockingIssues.length).toBeGreaterThan(0);
    expect(changed.lines).toHaveLength(2);
    expect(changed.lines.find((line) => line.type === 'weekly').selections).toHaveLength(4);
    expect(await Order.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  });

  it('rejects an invalid Combo Offer configuration without accepting any cart selection', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await readyDailyReview('online', customer, 'combo');
    const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const comboLine = cart.lines.find((line) => line.type === 'combo');
    await Cart.collection.updateOne(
      { customerId: customer.user._id },
      { $set: { 'lines.$[combo].components': [] } },
      { arrayFilters: [{ 'combo.lineId': comboLine.lineId }] },
    );
    const changed = await Cart.findOne({ customerId: customer.user._id }).lean();
    const review = await checkoutService.review(
      customer.user._id,
      { cartId: changed.cartId, version: changed.__v },
      'online',
    );
    expect(review.state).toBe('not_ready');
    expect(review.blockingIssues.length).toBeGreaterThan(0);
    expect(changed.lines.map((line) => line.type).sort()).toEqual(['combo', 'daily']);
    expect(await Order.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  });

  it.each(['recipient name', 'recipient mobile'])(
    'requires valid %s in the selected saved address',
    async (field) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      await readyDailyReview('online');
      const book = await CustomerAddressBook.findOne({ customerId: customer.user._id }).lean();
      const selected = (await Cart.findOne({ customerId: customer.user._id }).lean())
        .selectedAddressId;
      const update =
        field === 'recipient name'
          ? { 'addresses.$[address].recipientName': ' ' }
          : { 'addresses.$[address].recipientMobile': 'invalid' };
      await CustomerAddressBook.collection.updateOne(
        { _id: book._id },
        { $set: update },
        { arrayFilters: [{ 'address.addressId': selected }] },
      );
      const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
      const review = await checkoutService.review(
        customer.user._id,
        { cartId: cart.cartId, version: cart.__v },
        'cod',
      );
      expect(review.state).toBe('not_ready');
      expect(review.blockingIssues.map((row) => row.code)).toContain('RECIPIENT_DETAILS_REQUIRED');
      expect(await Order.countDocuments()).toBe(0);
      expect(await Payment.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
      expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(1);
    },
  );

  it('rejects a missing selected address without selecting the address-book default', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await readyDailyReview('online');
    const prior = await Cart.findOne({ customerId: customer.user._id }).lean();
    await Cart.collection.updateOne(
      { customerId: customer.user._id },
      { $set: { selectedAddressId: null }, $inc: { __v: 1 } },
    );
    const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const review = await checkoutService.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'cod',
    );
    expect(review.state).toBe('not_ready');
    expect(review.blockingIssues.map((row) => row.code)).toContain('ADDRESS_REQUIRED');
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).selectedAddressId,
    ).toBeNull();
    expect(prior.selectedAddressId).not.toBeNull();
    expect(await Order.countDocuments()).toBe(0);
  });

  it('caps a near-cutoff confirmation at the exclusive ordering deadline', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    clock = businessDateTimeToUtc('2026-12-20', '20:59:58');
    const { confirmation } = await readyDailyReview('online', customer, 'morning');
    const record = await CheckoutConfirmation.findOne({
      confirmationId: confirmation.confirmationId,
    }).lean();
    expect(record.expiresAt.getTime() - record.issuedAt.getTime()).toBe(2_000);
    clock = businessDateTimeToUtc('2026-12-20', '21:00:00');
    await expect(
      checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), confirmation),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFIRMATION_EXPIRED' });
    expect(await Order.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  }, 30_000);

  it('invalidates a reviewed confirmation after payment-policy revision changes', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation } = await readyDailyReview('online');
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 1, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await expect(
      checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), confirmation),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFIRMATION_STALE' });
    expect(await Order.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection,
    ).toBeNull();
  });

  it.each(['cart', 'product', 'weekly', 'combo', 'address', 'delivery'])(
    'invalidates a reviewed confirmation after the %s context changes',
    async (scenario) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      const offering = scenario === 'weekly' ? 'weekly' : scenario === 'combo' ? 'combo' : null;
      const { client, confirmation } = await readyDailyReview('online', customer, offering);
      if (scenario === 'cart') {
        const currentCart = await client.get('/api/v1/users/me/cart');
        const availability = await publicScheduling.getAvailability({
          productId: String(products[0].product._id),
          variantId: products[0].variantId,
          deliveryDate: '2026-12-21',
          slot: 'noon',
        });
        const changed = await client
          .post('/api/v1/users/me/cart/daily')
          .set('Origin', origin)
          .set('X-CSRF-Token', customer.csrf)
          .set('If-Match', currentCart.headers.etag)
          .set('Idempotency-Key', randomUUID().replaceAll('-', ''))
          .send({
            productId: String(products[0].product._id),
            variantId: products[0].variantId,
            slot: 'noon',
            quantity: 1,
            commercialRevision: availability.commercialRevision,
          });
        expect([200, 201]).toContain(changed.status);
        expect(changed.body.data.lines).toHaveLength(1);
        expect(changed.body.data.lines[0].quantity).toBe(2);
      } else if (scenario === 'product') {
        const path = `/api/v1/admin/products/${products[0].product._id}`;
        const current = await adminCall('get', path);
        const changed = await adminCall(
          'patch',
          `${path}/variants/${products[0].variantId}`,
          current.body.data.version,
        ).send({ pricePaise: 2700 });
        expect(changed.status).toBe(200);
      } else if (scenario === 'weekly') {
        const path = `/api/v1/admin/weekly-packages/${weeklyPackage.id}`;
        const current = await adminCall('get', path);
        const changed = await adminCall('patch', path, current.body.data.version).send({
          pricePaise: 45000,
        });
        expect(changed.status).toBe(200);
      } else if (scenario === 'combo') {
        const path = `/api/v1/admin/combo-offers/${combo.id}`;
        const current = await adminCall('get', path);
        const changed = await adminCall('patch', path, current.body.data.version).send({
          pricePaise: 12500,
        });
        expect(changed.status).toBe(200);
      } else if (scenario === 'address') {
        const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
        const address = await client.get(`/api/v1/users/me/addresses/${cart.selectedAddressId}`);
        const changed = await client
          .patch(`/api/v1/users/me/addresses/${cart.selectedAddressId}`)
          .set('Origin', origin)
          .set('X-CSRF-Token', customer.csrf)
          .set('If-Match', address.headers.etag)
          .send({ landmark: 'Confirmation revision change' });
        expect(changed.status).toBe(200);
      } else {
        const current = await adminCall('get', '/api/v1/admin/delivery/configuration');
        const value = current.body.data;
        const changed = await adminCall(
          'put',
          '/api/v1/admin/delivery/configuration',
          value.version,
        ).send({
          hubName: value.hubName,
          hubAddress: Object.fromEntries(
            Object.entries(value.hubAddress).filter(([key]) => key !== 'country'),
          ),
          latitude: value.latitude,
          longitude: value.longitude,
          deliveryEnabled: true,
          supportedPinCodes: value.supportedPinCodes,
          maximumDeliveryDistanceMeters: value.maximumDeliveryDistanceMeters,
          pricingSlabs: [{ upToDistanceMeters: 10000, feePaise: 2600 }],
        });
        expect(changed.status).toBe(200);
      }
      await expect(
        checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), confirmation),
      ).rejects.toMatchObject({
        code: expect.stringMatching(/CHECKOUT_CONFIRMATION_STALE|CART_VERSION_CONFLICT/u),
      });
      expect(await Order.countDocuments()).toBe(0);
      expect(await Payment.countDocuments()).toBe(0);
      expect(await Fulfillment.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
      expect(
        (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection,
      ).toBeNull();
    },
  );

  it('rejects an idempotency key reused with a different confirmation fingerprint', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation } = await readyDailyReview('online');
    const key = randomUUID().replaceAll('-', '');
    const accepted = await checkoutService.submit(customer.user._id, key, confirmation);
    await expect(
      checkoutService.submit(customer.user._id, key, {
        ...confirmation,
        confirmationToken: `${confirmation.confirmationToken}x`,
      }),
    ).rejects.toMatchObject({ code: 'PURCHASE_IDEMPOTENCY_CONFLICT' });
    expect(await Order.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await Payment.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await Fulfillment.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await PurchaseEvent.countDocuments({ orderId: accepted.orderId })).toBe(1);
  });

  it('uses the requested delivery date for seasonal eligibility and ignores expired Special Day visibility', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    await SpecialDay.create({
      slug: `expired-promo-${randomUUID()}`,
      name: 'Expired promotion for eligible underlying menu',
      visibilityStartAt: new Date(clock.getTime() - 86_400_000),
      visibilityEndAt: new Date(clock.getTime() - 1),
      deliveryDates: ['2026-12-21'],
      offerings: [{ productId: products[0].product._id, variantIds: [products[0].variantId] }],
      status: 'published',
      available: true,
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    await readyDailyReview('online');
    const productId = products[0].product._id;
    await Product.collection.updateOne(
      { _id: productId },
      { $set: { seasonalAvailability: { startDate: '2026-12-21', endDate: '2026-12-21' } } },
    );
    let cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const inclusive = await checkoutService.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'cod',
    );
    expect(inclusive.state).toBe('ready_for_confirmation');

    await Product.collection.updateOne(
      { _id: productId },
      { $set: { seasonalAvailability: { startDate: '2026-12-22', endDate: '2026-12-23' } } },
    );
    await SpecialDay.create({
      slug: `visible-promo-${randomUUID()}`,
      name: 'Visible promotion cannot authorize an ineligible seasonal product',
      visibilityStartAt: new Date(clock.getTime() - 60_000),
      visibilityEndAt: new Date(clock.getTime() + 86_400_000),
      deliveryDates: ['2026-12-21'],
      offerings: [{ productId, variantIds: [products[0].variantId] }],
      status: 'published',
      available: true,
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    cart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const outside = await checkoutService.review(
      customer.user._id,
      { cartId: cart.cartId, version: cart.__v },
      'cod',
    );
    expect(outside.state).toBe('not_ready');
    expect(outside.blockingIssues.length).toBeGreaterThan(0);
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(1);
    expect(await Order.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  }, 30_000);

  it.each([
    ['ordinary Saturday', 'saturday', false, false],
    ['authorized Saturday exception', 'saturday', true, false],
    ['exception with a closed meal period', 'saturday', true, true],
    ['Saturday exception applied to Sunday', 'sunday', true, false],
  ])(
    'validates %s through authoritative checkout',
    async (_caseName, deliveryDay, allowSaturday, closeMealPeriod) => {
      const weekendDates = getNextWeekendBusinessDates();
      const deliveryDate = weekendDates[deliveryDay];
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      const { client } = await readyDailyReview('online');
      clock = businessDateTimeToUtc(addBusinessDays(deliveryDate, -1), '15:00:00');
      const menu = await adminScheduling.createMenuDraft({
        input: {
          kind: 'date',
          deliveryDate,
          mealPeriod: 'lunch',
          offerings: [
            {
              productId: String(products[0].product._id),
              variantId: products[0].variantId,
              displayOrder: 0,
            },
          ],
        },
        request: serviceRequest(admin.user._id),
      });
      await adminScheduling.publishMenu({
        id: menu.id,
        expectedVersion: menu.version,
        request: serviceRequest(admin.user._id),
      });
      if (allowSaturday)
        await adminScheduling.createRestriction({
          input: {
            scope: 'weekend_exception',
            deliveryDate: weekendDates.saturday,
            mealPeriod: 'lunch',
            open: true,
          },
          request: serviceRequest(admin.user._id),
        });
      if (closeMealPeriod)
        await adminScheduling.createRestriction({
          input: {
            scope: 'meal_date',
            deliveryDate,
            mealPeriod: 'lunch',
            open: false,
            reason: 'Closed for this delivery date',
          },
          request: serviceRequest(admin.user._id),
        });
      if (_caseName !== 'authorized Saturday exception') {
        const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
        await Cart.collection.updateOne(
          { customerId: customer.user._id },
          { $set: { 'lines.0.deliveryDate': deliveryDate }, $inc: { __v: 1 } },
        );
        const updated = await Cart.findOne({ customerId: customer.user._id }).lean();
        expect(updated.cartId).toBe(cart.cartId);
      } else {
        const original = await Cart.findOne({ customerId: customer.user._id }).lean();
        const cartResponse = await client.get('/api/v1/users/me/cart');
        const preview = await client
          .post('/api/v1/users/me/cart/reschedule/preview')
          .set('Origin', origin)
          .set('X-CSRF-Token', customer.csrf)
          .set('If-Match', cartResponse.headers.etag)
          .send({
            selections: original.lines.map((line) => ({ lineId: line.lineId, slot: 'noon' })),
          });
        expect(preview.status, JSON.stringify(preview.body)).toBe(200);
        expect(preview.body.data.eligible).toHaveLength(1);
        const candidate = preview.body.data.eligible[0];
        const rescheduled = await client
          .post('/api/v1/users/me/cart/reschedule')
          .set('Origin', origin)
          .set('X-CSRF-Token', customer.csrf)
          .set('If-Match', cartResponse.headers.etag)
          .set('Idempotency-Key', randomUUID().replaceAll('-', ''))
          .send({
            selections: [
              {
                lineId: candidate.lineId,
                targetDate: candidate.proposedDate,
                slot: candidate.slot,
                commercialRevision: candidate.current.revision,
                reviewRevision: candidate.reviewRevision,
              },
            ],
          });
        expect(rescheduled.status, JSON.stringify(rescheduled.body)).toBe(200);
        expect(
          (await Cart.findOne({ customerId: customer.user._id }).lean()).lines[0].deliveryDate,
        ).toBe(deliveryDate);
      }
      const current = await Cart.findOne({ customerId: customer.user._id }).lean();
      const estimate = await cartService.estimateDelivery(
        customer.user._id,
        { cartId: current.cartId, version: current.__v },
        randomUUID(),
      );
      const estimated = await Cart.findOne({ customerId: customer.user._id }).lean();
      await cartService.acknowledgeDeliveryCharges(
        customer.user._id,
        { cartId: estimated.cartId, version: estimated.__v },
        randomUUID(),
        estimate.cart.delivery.currentReviewRevision,
      );
      const ready = await Cart.findOne({ customerId: customer.user._id }).lean();
      const review = await checkoutService.review(
        customer.user._id,
        { cartId: ready.cartId, version: ready.__v },
        'cod',
      );
      const eligible = _caseName === 'authorized Saturday exception';
      expect(review.state).toBe(eligible ? 'ready_for_confirmation' : 'not_ready');
      expect(await Order.countDocuments()).toBe(0);
      expect(await Payment.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
      expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(1);
    },
  );

  it('issues a five-minute review only, with no reservation or cart protection', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation } = await readyDailyReview('online');
    const persisted = await CheckoutConfirmation.findOne({
      confirmationId: confirmation.confirmationId,
    }).lean();
    expect(persisted.expiresAt.getTime() - persisted.issuedAt.getTime()).toBe(5 * 60_000);
    expect(await Order.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
    expect(
      (await CapacityAuthority.find({}).lean()).every((row) => row.reservedQuantity === 0),
    ).toBe(true);
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection,
    ).toBeNull();
  });

  it('recovers an owned purchase after actual customer refresh-token rotation', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation } = await readyDailyReview('online');
    const accepted = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const authService = createAuthService({ configuration, emailSender: async () => {} });
    const issued = await authService.createCustomerSession({
      user: await User.findById(customer.user._id),
      request: { id: randomUUID() },
    });
    const sessionApp = createApp({
      configuration,
      cartService,
      addressService: addressesService,
      deliveryService,
      checkoutService,
      authService,
      databaseConnected: () => true,
      startupReady: () => true,
      apiRateLimiter: (_req, _res, next) => next(),
    });
    const refreshed = await request(sessionApp)
      .post('/api/v1/auth/refresh')
      .set('Origin', origin)
      .set('X-CSRF-Token', issued.csrfToken)
      .set(
        'Cookie',
        `gm_customer_access=${issued.accessToken}; gm_customer_refresh=${issued.refreshToken}`,
      )
      .send({});
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const accessCookie = refreshed.headers['set-cookie'].find((value) =>
      value.startsWith('gm_customer_access='),
    );
    const accessToken = accessCookie.split(';')[0].slice('gm_customer_access='.length);
    const recovery = await request(sessionApp)
      .get(`/api/v1/users/me/purchases/${accepted.orderId}`)
      .set('Cookie', `gm_customer_access=${accessToken}`);
    expect(recovery.status, JSON.stringify(recovery.body)).toBe(200);
    expect(recovery.headers['cache-control']).toContain('no-store');
    expect(recovery.body.data.orderId).toBe(accepted.orderId);
    expect(recovery.body.data).not.toHaveProperty('providerEvidence');
    expect(await AuthRefreshToken.countDocuments({ state: 'current' })).toBe(1);
    expect(await Order.countDocuments()).toBe(1);
  }, 30_000);

  it.each(['duplicate', 'missing', 'unavailable variant', 'ineligible meal period'])(
    'rejects a weekly cart with %s configuration through authoritative checkout',
    async (defect) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      await readyDailyReview('online', customer, 'weekly');
      const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
      const weekly = cart.lines.find((line) => line.type === 'weekly');
      const selections = weekly.selections.map((item) => ({ ...item }));
      if (defect === 'duplicate') selections[4].deliveryDate = selections[3].deliveryDate;
      if (defect === 'missing') selections.splice(2, 1);
      if (defect === 'unavailable variant') selections[2].variantId = randomUUID();
      if (defect === 'ineligible meal period') {
        selections[2].productId = String(breakfastProduct.product._id);
        selections[2].variantId = breakfastProduct.variantId;
      }
      await Cart.collection.updateOne(
        { customerId: customer.user._id },
        { $set: { 'lines.$[weekly].selections': selections }, $inc: { __v: 1 } },
        { arrayFilters: [{ 'weekly.lineId': weekly.lineId }] },
      );
      const changed = await Cart.findOne({ customerId: customer.user._id }).lean();
      const review = await checkoutService.review(
        customer.user._id,
        { cartId: changed.cartId, version: changed.__v },
        'online',
      );
      expect(review.state).toBe('not_ready');
      expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(2);
      expect(await Order.countDocuments()).toBe(0);
      expect(await Payment.countDocuments()).toBe(0);
      expect(await Fulfillment.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
    },
    30_000,
  );

  it.each(['unavailable component variant', 'incompatible component eligibility'])(
    'rejects a Combo Offer checkout with %s without partial acceptance',
    async (defect) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      await readyDailyReview('online', customer, 'combo');
      if (defect === 'unavailable component variant') {
        const source = await Product.findById(products[0].product._id).lean();
        await Product.collection.updateOne(
          { _id: products[0].product._id },
          { $set: { 'variants.$[variant].status': 'inactive' } },
          { arrayFilters: [{ 'variant.id': products[0].variantId }] },
        );
        expect(source.variants.find((row) => row.id === products[0].variantId).status).toBe(
          'active',
        );
      } else {
        await ComboOffer.collection.updateOne(
          { comboId: combo.id },
          {
            $set: {
              components: [
                {
                  productId: breakfastProduct.product._id,
                  variantId: breakfastProduct.variantId,
                  quantity: 1,
                },
                {
                  productId: products[0].product._id,
                  variantId: products[0].variantId,
                  quantity: 1,
                },
              ],
            },
          },
        );
      }
      const cart = await Cart.findOne({ customerId: customer.user._id }).lean();
      const review = await checkoutService.review(
        customer.user._id,
        { cartId: cart.cartId, version: cart.__v },
        'online',
      );
      expect(review.state).toBe('not_ready');
      expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(2);
      expect(await Order.countDocuments()).toBe(0);
      expect(await Payment.countDocuments()).toBe(0);
      expect(await Fulfillment.countDocuments()).toBe(0);
      expect(await CapacityAllocation.countDocuments()).toBe(0);
    },
  );

  it('limits checkout confirmation to fresh serviceability verification validity', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    distanceProviderClockAdvanceMs = 60_000;
    distanceProviderAdvanceOnCall = 2;
    const { confirmation } = await readyDailyReview('online');
    const persisted = await CheckoutConfirmation.findOne({
      confirmationId: confirmation.confirmationId,
    }).lean();
    expect(persisted.expiresAt.getTime() - persisted.issuedAt.getTime()).toBe(4 * 60_000);
    clock = new Date(persisted.expiresAt.getTime());
    await expect(
      checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), confirmation),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/CONFIRMATION_EXPIRED|CONFIRMATION_STALE/u),
    });
    expect(await Order.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(1);
  });

  it('accepts submission immediately before the earlier verification expiry', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    distanceProviderClockAdvanceMs = 60_000;
    distanceProviderAdvanceOnCall = 2;
    const { confirmation } = await readyDailyReview('online');
    const persisted = await CheckoutConfirmation.findOne({
      confirmationId: confirmation.confirmationId,
    }).lean();
    expect(persisted.expiresAt.getTime() - persisted.issuedAt.getTime()).toBe(4 * 60_000);
    clock = new Date(persisted.expiresAt.getTime() - 1);
    const accepted = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    expect(accepted.status).toBe('pending_payment');
    expect(await Order.countDocuments({ orderId: accepted.orderId })).toBe(1);
  }, 30_000);

  it('scopes identical purchase submission keys independently by customer', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const second = await makePrincipal('customer');
    const firstReview = await readyDailyReview('online', customer);
    const key = randomUUID().replaceAll('-', '');
    const first = await checkoutService.submit(customer.user._id, key, firstReview.confirmation);
    const secondReview = await readyDailyReview('online', second);
    const secondAccepted = await checkoutService.submit(
      second.user._id,
      key,
      secondReview.confirmation,
    );
    expect(first.orderId).not.toBe(secondAccepted.orderId);
    expect(await Order.countDocuments()).toBe(2);
    expect(
      await PurchaseSubmission.countDocuments({
        orderId: { $in: [first.orderId, secondAccepted.orderId] },
      }),
    ).toBe(2);
    expect(
      await Payment.countDocuments({ orderId: { $in: [first.orderId, secondAccepted.orderId] } }),
    ).toBe(2);
    expect(
      await Fulfillment.countDocuments({
        orderId: { $in: [first.orderId, secondAccepted.orderId] },
      }),
    ).toBe(2);
    expect(new Set(await Order.find({}).distinct('orderNumber')).size).toBe(2);
  }, 30_000);

  it('invalidates an issued confirmation when the cart generation is replaced', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const { confirmation, client } = await readyDailyReview('online');
    const original = await Cart.findOne({ customerId: customer.user._id }).lean();
    await Cart.deleteOne({ _id: original._id });
    const empty = await client.get('/api/v1/users/me/cart');
    const availability = await publicScheduling.getAvailability({
      productId: String(products[1].product._id),
      variantId: products[1].variantId,
      deliveryDate: '2026-12-21',
      slot: 'noon',
    });
    const replacement = await client
      .post('/api/v1/users/me/cart/daily')
      .set('Origin', origin)
      .set('X-CSRF-Token', customer.csrf)
      .set('If-Match', empty.headers.etag)
      .set('Idempotency-Key', randomUUID().replaceAll('-', ''))
      .send({
        productId: String(products[1].product._id),
        variantId: products[1].variantId,
        slot: 'noon',
        quantity: 1,
        commercialRevision: availability.commercialRevision,
      });
    expect(replacement.status).toBe(201);
    const current = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(current.cartId).not.toBe(original.cartId);
    await expect(
      checkoutService.submit(customer.user._id, randomUUID().replaceAll('-', ''), confirmation),
    ).rejects.toMatchObject({
      code: expect.stringMatching(/CART_VERSION_CONFLICT|CONFIRMATION_STALE/u),
    });
    const preserved = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(preserved.cartId).toBe(current.cartId);
    expect(String(preserved.lines[0].productId)).toBe(String(products[1].product._id));
    expect(await Order.countDocuments()).toBe(0);
    expect(await Payment.countDocuments()).toBe(0);
    expect(await CapacityAllocation.countDocuments()).toBe(0);
  });

  it('coordinates checkout with a confirmed capacity reduction below protected demand', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      randomUUID(),
    );
    const second = await makePrincipal('customer');
    for (const principal of [customer, second]) {
      const accepted = await acceptPurchase('online', null, principal);
      expect(accepted.status).toBe('confirmed');
    }

    let limit = await VariantCapacityLimit.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    const increase = await adminCall(
      'patch',
      `/api/v1/admin/capacity-limits/${limit.limitId}`,
      limit.__v,
    ).send({ maxQuantity: 3 });
    expect(increase.status).toBe(200);
    limit = await VariantCapacityLimit.findOne({ limitId: limit.limitId }).lean();

    const candidate = await makePrincipal('customer');
    const { confirmation } = await readyDailyReview('online', candidate);
    const demand = await adminCall('get', '/api/v1/admin/capacity-limits/demand').query({
      productId: String(products[0].product._id),
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    });
    expect(demand.status).toBe(200);
    expect(demand.body.data.consumedQuantity).toBe(2);
    const authorityBeforeRace = await CapacityAuthority.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    expect(demand.body.data.capacityAuthorityVersion).toBe(authorityBeforeRace.__v);

    let signalAcquired;
    let releaseTransaction;
    const acquired = new Promise((resolve) => {
      signalAcquired = resolve;
    });
    const held = new Promise((resolve) => {
      releaseTransaction = resolve;
    });
    let adminSignal;
    let releaseAdminTransaction;
    const adminAcquired = new Promise((resolve) => {
      adminSignal = resolve;
    });
    const adminHeld = new Promise((resolve) => {
      releaseAdminTransaction = resolve;
    });
    let holdAdminOnce = true;
    const capacityAdmin = createCapacityLimitsService({
      beforeCapacityMutationFence: async () => {
        if (!holdAdminOnce) return;
        holdAdminOnce = false;
        adminSignal();
        await adminHeld;
      },
    });
    afterPurchaseAuthoritiesAcquiredHook = async () => {
      signalAcquired();
      await held;
    };
    const submissionPromise = checkoutService.submit(
      candidate.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    await acquired;
    const authorityWhileCheckoutPaused = await CapacityAuthority.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    expect(authorityWhileCheckoutPaused.__v).toBe(authorityBeforeRace.__v);
    const reductionPromise = capacityAdmin
      .update(
        limit.limitId,
        limit.__v,
        {
          maxQuantity: 1,
          confirmOverallocated: true,
          capacityAuthorityVersion: demand.body.data.capacityAuthorityVersion,
        },
        serviceRequest(admin.user._id),
      )
      .then((value) => ({ status: 'fulfilled', value }))
      .catch((error) => ({ status: 'rejected', error }));
    await adminAcquired;
    releaseTransaction();
    releaseAdminTransaction();
    afterPurchaseAuthoritiesAcquiredHook = async () => {};
    const [submissionResult, reductionResult] = await Promise.allSettled([
      submissionPromise,
      reductionPromise,
    ]);
    expect(reductionResult.status).toBe('fulfilled');
    expect(['fulfilled', 'rejected']).toContain(reductionResult.value.status);
    const authority = await CapacityAuthority.findOne({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    const allocations = await CapacityAllocation.find({
      productId: products[0].product._id,
      variantId: products[0].variantId,
      deliveryDate: '2026-12-21',
    }).lean();
    expect(allocations.reduce((sum, row) => sum + row.consumedQuantity, 0)).toBe(
      authority.consumedQuantity,
    );
    expect(allocations.reduce((sum, row) => sum + row.reservedQuantity, 0)).toBe(
      authority.reservedQuantity,
    );
    expect(await Order.countDocuments()).toBe(submissionResult.status === 'fulfilled' ? 3 : 2);
    expect(await Payment.countDocuments()).toBe(submissionResult.status === 'fulfilled' ? 3 : 2);
    expect(await Fulfillment.countDocuments()).toBe(
      submissionResult.status === 'fulfilled' ? 3 : 2,
    );
    expect(await PurchaseEvent.countDocuments({ eventType: 'purchase_accepted' })).toBe(2);
    const candidateCart = await Cart.findOne({ customerId: candidate.user._id }).lean();
    if (submissionResult.status === 'fulfilled') {
      expect(reductionResult.value.status).toBe('rejected');
      expect(reductionResult.value.error.code).toBe('CAPACITY_AUTHORITY_VERSION_CONFLICT');
      expect(authority.consumedQuantity).toBe(2);
      expect(authority.reservedQuantity).toBe(1);
      expect(candidateCart.lines).toHaveLength(1);
      expect(candidateCart.purchaseProtection).toMatchObject({ orderId: expect.any(String) });
    } else {
      expect(reductionResult.value.status).toBe('fulfilled');
      expect(reductionResult.value.value).toMatchObject({
        overallocated: true,
        overallocatedQuantity: 1,
        remainingCapacity: 0,
      });
      expect(authority.consumedQuantity).toBe(2);
      expect(authority.reservedQuantity).toBe(0);
      expect(candidateCart.lines).toHaveLength(1);
      expect(candidateCart.purchaseProtection).toBeNull();
    }
    const reduced = await VariantCapacityLimit.findOne({ limitId: limit.limitId }).lean();
    expect(reduced.maxQuantity).toBe(submissionResult.status === 'fulfilled' ? 3 : 1);
    expect(reduced.maxQuantity < authority.consumedQuantity).toBe(
      submissionResult.status !== 'fulfilled',
    );
    expect(await Order.countDocuments({ status: 'cancelled' })).toBe(0);
  }, 60_000);

  it.each(['failed', 'expired'])(
    'rejects %s purchase cancellation without reactivation or refund effects',
    async (terminalStatus) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      const { confirmation } = await readyDailyReview('online');
      const accepted = await checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        confirmation,
      );
      const payment = await Payment.findOne({ orderId: accepted.orderId }).lean();
      const cartBefore = await Cart.findOne({ customerId: customer.user._id }).lean();
      const allocationsBefore = await CapacityAllocation.find({ orderId: accepted.orderId })
        .sort({ allocationId: 1 })
        .lean();
      const authoritiesBefore = await CapacityAuthority.find({
        _id: { $in: allocationsBefore.map((item) => item.authorityId) },
      })
        .sort({ _id: 1 })
        .lean();

      // The expiry/failure orchestrator is Step 26.5; this controlled fixture represents
      // its persisted terminal order state without adding a production mutation path.
      await Order.collection.updateOne(
        { orderId: accepted.orderId },
        { $set: { status: terminalStatus, paymentState: 'failed' }, $inc: { __v: 1 } },
      );
      await Payment.collection.updateOne(
        { paymentId: payment.paymentId },
        { $set: { status: 'failed' }, $inc: { __v: 1 } },
      );
      const terminalOrder = await Order.findOne({ orderId: accepted.orderId }).lean();
      const line = terminalOrder.termsSnapshot.lines[0];
      const requestData = {
        orderId: accepted.orderId,
        expectedOrderVersion: terminalOrder.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      };

      const customerPreview = await cancellationService.preview(
        requestData,
        customer.user._id,
        'customer',
      );
      const adminPreview = await cancellationService.preview(
        {
          ...requestData,
          reasonCode: 'business_unable_to_fulfil',
          note: 'Purchase is terminal and requires recovery review.',
        },
        admin.user._id,
        'admin',
      );
      for (const preview of [customerPreview, adminPreview]) {
        expect(preview.eligible).toBe(false);
        expect(preview.confirmation).toBeUndefined();
        expect(preview.issues.map((item) => item.code)).toContain('PURCHASE_NOT_ACCEPTED');
      }
      expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(0);
      expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
        status: terminalStatus,
        paymentState: 'failed',
        __v: terminalOrder.__v,
      });
      expect(await Payment.findOne({ paymentId: payment.paymentId }).lean()).toMatchObject({
        status: 'failed',
      });
      expect(
        await Fulfillment.countDocuments({ orderId: accepted.orderId, status: 'planned' }),
      ).toBe(1);
      expect(
        await CapacityAllocation.find({ orderId: accepted.orderId })
          .sort({ allocationId: 1 })
          .lean(),
      ).toEqual(allocationsBefore);
      expect(
        await CapacityAuthority.find({
          _id: { $in: allocationsBefore.map((item) => item.authorityId) },
        })
          .sort({ _id: 1 })
          .lean(),
      ).toEqual(authoritiesBefore);
      expect(await Cart.findOne({ customerId: customer.user._id }).lean()).toEqual(cartBefore);
      expect(allocationsBefore.every((item) => item.reservedQuantity > 0)).toBe(true);
      expect(await CancellationConfirmation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    },
  );

  it('atomically cancels four undelivered weekly dates while preserving the delivered date', async () => {
    const testBodyStartedAt = performance.now();
    const stageDurations = { beforeEach: beforeEachDurationMs };
    const measure = async (name, operation) => {
      const startedAt = performance.now();
      const result = await operation();
      stageDurations[name] = performance.now() - startedAt;
      return result;
    };
    cancellationTimingContext = { startedAt: performance.now(), events: [] };
    const accepted = await measure('fixtureAndAcceptedPurchase', () =>
      acceptPurchase('online', 'weekly'),
    );
    let order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const line = order.termsSnapshot.lines.find((item) => item.type === 'weekly');
    const dailyLine = order.termsSnapshot.lines.find((item) => item.type === 'daily');
    const originalFulfillments = await Fulfillment.find({ orderId: accepted.orderId })
      .sort({ deliveryDate: 1 })
      .lean();
    let delivered = originalFulfillments.find((item) => item.deliveryDate === '2026-12-21');
    const lifecycle = createFulfillmentLifecycleService({ clock: () => clock });
    let current = delivered;
    await measure('deliveredFulfillmentProgression', async () => {
      for (const status of ['preparing', 'prepared', 'packed', 'out_for_delivery', 'delivered']) {
        const result = await lifecycle.transition(
          {
            fulfillmentId: current.fulfillmentId,
            operationId: randomUUID(),
            expectedVersion: current.__v,
            status,
          },
          admin.user._id,
        );
        current = result.fulfillment;
      }
    });
    delivered = current;
    order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const allocationsBefore = await CapacityAllocation.find({ orderId: accepted.orderId })
      .sort({ deliveryDate: 1, allocationId: 1 })
      .lean();
    const ordinary = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: order.__v,
        selections: [
          { lineId: dailyLine.lineId, quantity: 1 },
          { lineId: line.lineId, quantity: 1 },
        ],
      },
      customer.user._id,
      'customer',
    );
    expect(ordinary.eligible).toBe(false);
    expect(ordinary.confirmation).toBeUndefined();
    expect(ordinary.issues.map((item) => item.code)).toContain('PRODUCTION_COMMITTED');
    expect(
      await Fulfillment.findOne({ fulfillmentId: delivered.fulfillmentId }).lean(),
    ).toMatchObject({
      status: 'delivered',
    });

    const allDatesAdmin = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
        reasonCode: 'business_unable_to_fulfil',
        note: 'Request includes an already delivered date.',
      },
      admin.user._id,
      'admin',
    );
    expect(allDatesAdmin.eligible).toBe(false);
    expect(allDatesAdmin.confirmation).toBeUndefined();

    const remainingDates = originalFulfillments
      .filter((item) => item.fulfillmentId !== delivered.fulfillmentId)
      .map((item) => item.deliveryDate);
    expect(remainingDates).toHaveLength(4);
    const expectedMerchandise = remainingDates.reduce((sum, deliveryDate) => {
      const allocation = line.weeklyDailyAllocations.find(
        (row) => row.deliveryDate === deliveryDate,
      );
      expect(allocation).toBeDefined();
      return sum + allocation.unitMerchandisePaise;
    }, 0);
    const expectedDeliveryFee = remainingDates.reduce((sum, deliveryDate) => {
      const fulfillment = originalFulfillments.find((row) => row.deliveryDate === deliveryDate);
      const allocation = order.termsSnapshot.financial.fulfillmentAllocations.find(
        (row) => row.fulfillmentId === fulfillment.fulfillmentId,
      );
      expect(allocation).toBeDefined();
      return sum + allocation.deliveryFeePaise;
    }, 0);
    const exceptional = await measure('cancellationPreview', async () => {
      const response = await adminCall(
        'post',
        `/api/v1/admin/orders/${accepted.orderId}/cancellations/preview`,
      ).send({
        expectedOrderVersion: order.__v,
        selections: [{ lineId: line.lineId, quantity: 1, deliveryDates: remainingDates }],
        reasonCode: 'business_unable_to_fulfil',
        note: 'Supplier could not complete the four undelivered dates.',
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return response.body.data;
    });
    expect(exceptional.confirmation).toBeDefined();
    expect(exceptional.fulfillmentChanges).toHaveLength(4);
    expect(exceptional.financial).toMatchObject({
      merchandiseReductionPaise: expectedMerchandise,
      deliveryFeeReductionPaise: expectedDeliveryFee,
      payableReductionPaise: expectedMerchandise + expectedDeliveryFee,
      refundObligationPaise: expectedMerchandise + expectedDeliveryFee,
    });
    const operationId = randomUUID().replaceAll('-', '');
    const confirmation = {
      confirmationId: exceptional.confirmation.confirmationId,
      confirmationToken: exceptional.confirmation.token,
    };
    const confirmationStartedAt = performance.now();
    const confirmationResponse = await adminCall(
      'post',
      `/api/v1/admin/orders/${accepted.orderId}/cancellations`,
    )
      .set('Idempotency-Key', operationId)
      .send(confirmation);
    expect(confirmationResponse.status, JSON.stringify(confirmationResponse.body)).toBe(200);
    const result = confirmationResponse.body.data;
    stageDurations.cancellationConfirmation = performance.now() - confirmationStartedAt;
    expect(result.orderStatus).toBe('partially_completed');
    expect(result.financial.refund).toMatchObject({
      status: 'pending_execution',
      amountPaise: expectedMerchandise + expectedDeliveryFee,
    });
    const persistedVerificationStartedAt = performance.now();
    const after = await Fulfillment.find({ orderId: accepted.orderId })
      .sort({ deliveryDate: 1 })
      .lean();
    expect(after.find((item) => item.fulfillmentId === delivered.fulfillmentId)).toMatchObject({
      status: 'delivered',
      timestamps: delivered.timestamps,
      productionCommittedAt: delivered.productionCommittedAt,
    });
    expect(
      after
        .filter((item) => remainingDates.includes(item.deliveryDate))
        .every((item) => item.status === 'cancelled'),
    ).toBe(true);
    expect(
      after
        .filter((item) => item.fulfillmentId !== delivered.fulfillmentId)
        .every((item) => item.status === 'cancelled'),
    ).toBe(true);
    const allocationsAfter = await CapacityAllocation.find({ orderId: accepted.orderId })
      .sort({ deliveryDate: 1, allocationId: 1 })
      .lean();
    expect(allocationsAfter.find((item) => item.deliveryDate === delivered.deliveryDate)).toEqual(
      allocationsBefore.find((item) => item.deliveryDate === delivered.deliveryDate),
    );
    expect(
      allocationsBefore.find((item) => item.deliveryDate === delivered.deliveryDate)
        .committedQuantity,
    ).toBeGreaterThan(0);
    for (const date of remainingDates) {
      const allocation = allocationsAfter.find((item) => item.deliveryDate === date);
      expect(allocation).toMatchObject({ consumedQuantity: 0, committedQuantity: 0 });
      expect(allocation.releasedQuantity).toBe(allocation.demandQuantity);
    }
    const refundRows = await RefundObligation.find({ orderId: accepted.orderId }).lean();
    expect(refundRows).toHaveLength(1);
    expect(refundRows[0]).toMatchObject({
      amountPaise: expectedMerchandise + expectedDeliveryFee,
      currency: 'INR',
      status: 'pending_execution',
    });
    expect(result.financial.refund).toMatchObject({ status: 'pending_execution' });
    const cancellation = await Cancellation.findOne({ orderId: accepted.orderId }).lean();
    expect(cancellation.changes.lineChanges[0]).toMatchObject({
      lineId: line.lineId,
      type: 'weekly',
      quantity: 0,
      weeklyDates: remainingDates.map((deliveryDate) => ({ deliveryDate, quantity: 1 })),
    });
    expect(cancellation.changes.fulfillmentChanges).toHaveLength(4);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(4);
    const releasedEvents = await CapacityAllocationEvent.find({
      orderId: accepted.orderId,
      eventType: 'consumption_released',
    }).lean();
    expect(
      releasedEvents
        .map((event) => ({
          date: allocationsAfter.find(
            (allocation) => allocation.allocationId === event.allocationId,
          )?.deliveryDate,
          quantity: event.quantity,
        }))
        .sort((left, right) => left.date.localeCompare(right.date)),
    ).toEqual(remainingDates.map((date) => ({ date, quantity: 1 })));
    for (const allocation of allocationsAfter) {
      expect(
        allocation.reservedQuantity + allocation.consumedQuantity + allocation.releasedQuantity,
      ).toBe(allocation.demandQuantity);
      expect(allocation.committedQuantity).toBeLessThanOrEqual(allocation.consumedQuantity);
    }
    for (const authority of await CapacityAuthority.find({}).lean()) {
      const rows = allocationsAfter.filter(
        (allocation) => String(allocation.authorityId) === String(authority._id),
      );
      expect(rows.reduce((sum, allocation) => sum + allocation.reservedQuantity, 0)).toBe(
        authority.reservedQuantity,
      );
      expect(rows.reduce((sum, allocation) => sum + allocation.consumedQuantity, 0)).toBe(
        authority.consumedQuantity,
      );
      expect(rows.reduce((sum, allocation) => sum + allocation.committedQuantity, 0)).toBe(
        authority.committedQuantity,
      );
    }
    expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(1);
    const cancellationEvent = await CancellationEvent.findOne({ orderId: accepted.orderId }).lean();
    expect(cancellationEvent).toMatchObject({
      actorId: admin.user._id,
      actorRole: 'admin',
      eventType: 'cancellation_confirmed',
      reasonCode: 'business_unable_to_fulfil',
    });
    expect(
      await AuditLog.countDocuments({
        requestId: cancellation.operationId,
        eventName: 'order.cancellation.confirmed',
      }),
    ).toBe(1);
    const recovery = await request(app)
      .get(`/api/v1/users/me/purchases/${accepted.orderId}`)
      .set('Cookie', `gm_customer_access=${customer.token}`);
    expect(recovery.status, JSON.stringify(recovery.body)).toBe(200);
    expect(
      recovery.body.data.cancellation.lines.find((item) => item.lineId === line.lineId),
    ).toMatchObject({
      originalQuantity: 1,
      cancelledQuantity: 0,
      remainingQuantity: 1,
      availableCompletePackageQuantity: 0,
      remainingByDate: originalFulfillments.map((item) => ({
        deliveryDate: item.deliveryDate,
        quantity: item.deliveryDate === delivered.deliveryDate ? 1 : 0,
      })),
    });
    expect(recovery.body.data.cancellation.refundObligations).toMatchObject([
      {
        status: 'pending_execution',
        amountPaise: expectedMerchandise + expectedDeliveryFee,
        currency: 'INR',
      },
    ]);
    const currentOrder = await Order.findOne({ orderId: accepted.orderId }).lean();
    const replayPreview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: currentOrder.__v,
        selections: [{ lineId: line.lineId, quantity: 1, deliveryDates: remainingDates }],
        reasonCode: 'business_unable_to_fulfil',
        note: 'Duplicate date cancellation is rejected.',
      },
      admin.user._id,
      'admin',
    );
    expect(replayPreview.eligible).toBe(false);
    expect(replayPreview.issues.map((item) => item.code)).toContain(
      'CANCELLATION_QUANTITY_EXCEEDED',
    );
    const replay = await adminCall('post', `/api/v1/admin/orders/${accepted.orderId}/cancellations`)
      .set('Idempotency-Key', operationId)
      .send(confirmation);
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body.data).toMatchObject({
      idempotent: true,
      orderStatus: 'partially_completed',
    });
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: accepted.orderId,
        eventType: 'consumption_released',
      }),
    ).toBe(4);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(1);
    stageDurations.persistedVerification = performance.now() - persistedVerificationStartedAt;
    stageDurations.totalTestBody = performance.now() - testBodyStartedAt;
    cancellationTimingContext.timings = stageDurations;
    const transactionStages = [...cancellationTimingContext.events];
    console.info(
      '[cancellation-four-date-timings]',
      JSON.stringify({ ...stageDurations, transactionStages }),
    );
  }, 180_000);

  it.each([
    'source',
    'incorrect source',
    'insufficient source',
    'authority',
    'commitment',
    'released',
  ])('fails closed on %s allocation drift during cancellation confirmation', async (drift) => {
    const accepted = await acceptPurchase('online');
    const order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const line = order.termsSnapshot.lines[0];
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
      },
      customer.user._id,
      'customer',
    );
    expect(preview.confirmation).toBeDefined();
    const allocationBefore = await CapacityAllocation.findOne({
      orderId: accepted.orderId,
    }).lean();
    const authorityBefore = await CapacityAuthority.findById(allocationBefore.authorityId).lean();
    let expectedFulfillmentSources = allocationBefore.fulfillmentSources;
    if (drift === 'source') {
      await CapacityAllocation.collection.updateOne(
        { allocationId: allocationBefore.allocationId },
        { $set: { fulfillmentSources: [] } },
      );
      expectedFulfillmentSources = [];
    } else if (drift === 'incorrect source') {
      expectedFulfillmentSources = allocationBefore.fulfillmentSources.map((source) => ({
        ...source,
        fulfillmentId: randomUUID(),
      }));
      await CapacityAllocation.collection.updateOne(
        { allocationId: allocationBefore.allocationId },
        { $set: { fulfillmentSources: expectedFulfillmentSources } },
      );
    } else if (drift === 'insufficient source') {
      expectedFulfillmentSources = allocationBefore.fulfillmentSources.map((source) => ({
        ...source,
        consumedQuantity: 0,
      }));
      await CapacityAllocation.collection.updateOne(
        { allocationId: allocationBefore.allocationId },
        { $set: { fulfillmentSources: expectedFulfillmentSources } },
      );
    } else if (drift === 'authority')
      await CapacityAuthority.collection.updateOne(
        { _id: authorityBefore._id },
        { $inc: { consumedQuantity: 1 } },
      );
    else if (drift === 'commitment')
      await CapacityAuthority.collection.updateOne(
        { _id: authorityBefore._id },
        { $set: { committedQuantity: authorityBefore.consumedQuantity + 1 } },
      );
    else {
      expectedFulfillmentSources = allocationBefore.fulfillmentSources.map((source) => ({
        ...source,
        releasedQuantity: source.releasedQuantity + 1,
      }));
      await CapacityAllocation.collection.updateOne(
        { allocationId: allocationBefore.allocationId },
        { $set: { fulfillmentSources: expectedFulfillmentSources } },
      );
    }
    const confirmation = {
      confirmationId: preview.confirmation.confirmationId,
      confirmationToken: preview.confirmation.token,
    };
    const confirmationAttempt = cancellationService.confirm(
      confirmation,
      customer.user._id,
      'customer',
      randomUUID().replaceAll('-', ''),
    );
    if (drift === 'released')
      await expect(confirmationAttempt).rejects.toThrow(
        /fulfillment source quantities must reconcile/iu,
      );
    else
      await expect(confirmationAttempt).rejects.toMatchObject({
        code: 'CANCELLATION_NOT_ELIGIBLE',
      });
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(
      await CancellationConfirmation.findOne({
        confirmationId: confirmation.confirmationId,
      }).lean(),
    ).toMatchObject({
      state: 'issued',
      orderVersion: order.__v,
    });
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'confirmed',
      cancellationRevision: 0,
      __v: order.__v,
    });
    expect(await Fulfillment.findOne({ orderId: accepted.orderId }).lean()).toMatchObject({
      status: 'scheduled',
      __v: 1,
    });
    const allocationAfter = await CapacityAllocation.findOne({
      allocationId: allocationBefore.allocationId,
    }).lean();
    expect(allocationAfter).toMatchObject({
      consumedQuantity: allocationBefore.consumedQuantity,
      releasedQuantity: allocationBefore.releasedQuantity,
      fulfillmentSources: expectedFulfillmentSources,
    });
    expect(await CapacityAuthority.findById(authorityBefore._id).lean()).toMatchObject({
      consumedQuantity: authorityBefore.consumedQuantity + (drift === 'authority' ? 1 : 0),
      committedQuantity:
        drift === 'commitment'
          ? authorityBefore.consumedQuantity + 1
          : authorityBefore.committedQuantity,
    });
  });

  it('rejects mixed cancellation requests atomically when a weekly date is committed or quantity is excessive', async () => {
    const accepted = await acceptPurchase('online', 'weekly');
    const order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const daily = order.termsSnapshot.lines.find((item) => item.type === 'daily');
    const weekly = order.termsSnapshot.lines.find((item) => item.type === 'weekly');
    const weeklyFulfillment = await Fulfillment.findOne({
      orderId: accepted.orderId,
      deliveryDate: weekly.selections[0].deliveryDate,
    }).lean();
    const lifecycle = createFulfillmentLifecycleService({ clock: () => clock });
    await lifecycle.commitProduction(
      {
        fulfillmentId: weeklyFulfillment.fulfillmentId,
        operationId: randomUUID(),
        expectedVersion: weeklyFulfillment.__v,
        reasonCode: 'procurement_committed',
        note: 'Weekly demand was allocated to a confirmed batch.',
      },
      admin.user._id,
    );
    const before = {
      order: await Order.findOne({ orderId: accepted.orderId }).lean(),
      fulfillments: await Fulfillment.find({ orderId: accepted.orderId })
        .sort({ deliveryDate: 1 })
        .lean(),
      allocations: await CapacityAllocation.find({ orderId: accepted.orderId })
        .sort({ allocationId: 1 })
        .lean(),
      authorities: await CapacityAuthority.find().sort({ _id: 1 }).lean(),
    };
    const invalidRequests = [
      [
        { lineId: daily.lineId, quantity: 1 },
        { lineId: weekly.lineId, quantity: 1 },
      ],
      [
        { lineId: daily.lineId, quantity: 1 },
        { lineId: weekly.lineId, quantity: weekly.quantity + 1 },
      ],
    ];
    for (const selections of invalidRequests) {
      const preview = await cancellationService.preview(
        {
          orderId: accepted.orderId,
          expectedOrderVersion: before.order.__v,
          selections,
        },
        customer.user._id,
        'customer',
      );
      expect(preview.eligible).toBe(false);
      expect(preview.confirmation).toBeUndefined();
      expect(preview.issues.length).toBeGreaterThan(0);
    }
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await CancellationEvent.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await Order.findOne({ orderId: accepted.orderId }).lean()).toEqual(before.order);
    expect(
      await Fulfillment.find({ orderId: accepted.orderId }).sort({ deliveryDate: 1 }).lean(),
    ).toEqual(before.fulfillments);
    expect(
      await CapacityAllocation.find({ orderId: accepted.orderId }).sort({ allocationId: 1 }).lean(),
    ).toEqual(before.allocations);
    expect(await CapacityAuthority.find().sort({ _id: 1 }).lean()).toEqual(before.authorities);

    const alreadyCancelledDate = weekly.selections[1].deliveryDate;
    const currentOrder = await Order.findOne({ orderId: accepted.orderId }).lean();
    const datePreview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: currentOrder.__v,
        selections: [{ lineId: weekly.lineId, quantity: 1, deliveryDates: [alreadyCancelledDate] }],
        reasonCode: 'business_unable_to_fulfil',
        note: 'One undelivered package date is exceptionally cancelled.',
      },
      admin.user._id,
      'admin',
    );
    expect(datePreview.confirmation).toBeDefined();
    await cancellationService.confirm(
      {
        confirmationId: datePreview.confirmation.confirmationId,
        confirmationToken: datePreview.confirmation.token,
      },
      admin.user._id,
      'admin',
      randomUUID().replaceAll('-', ''),
    );
    const afterOneDate = await Order.findOne({ orderId: accepted.orderId }).lean();
    const cancellationCount = await Cancellation.countDocuments({ orderId: accepted.orderId });
    const adjustmentCount = await FinancialAdjustment.countDocuments({ orderId: accepted.orderId });
    const previouslyCancelledMixed = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: afterOneDate.__v,
        selections: [
          { lineId: daily.lineId, quantity: 1 },
          { lineId: weekly.lineId, quantity: 1 },
        ],
      },
      customer.user._id,
      'customer',
    );
    expect(previouslyCancelledMixed.eligible).toBe(false);
    expect(previouslyCancelledMixed.confirmation).toBeUndefined();
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(
      cancellationCount,
    );
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(
      adjustmentCount,
    );
  }, 60_000);

  it('rejects client-supplied exceptional financial terms and preserves original approved amounts', async () => {
    const accepted = await acceptPurchase('online');
    const order = await Order.findOne({ orderId: accepted.orderId }).lean();
    const line = order.termsSnapshot.lines[0];
    const invalid = await adminCall(
      'post',
      `/api/v1/admin/orders/${accepted.orderId}/cancellations/preview`,
      order.__v,
    ).send({
      selections: [{ lineId: line.lineId, quantity: 1 }],
      reasonCode: 'business_unable_to_fulfil',
      note: 'Use the approved purchase snapshot.',
      refundAmountPaise: 1,
      cancellationFeePaise: 0,
    });
    expect(invalid.status).toBe(400);
    expect(await Cancellation.countDocuments({ orderId: accepted.orderId })).toBe(0);
    expect(await FinancialAdjustment.countDocuments({ orderId: accepted.orderId })).toBe(0);
    const preview = await cancellationService.preview(
      {
        orderId: accepted.orderId,
        expectedOrderVersion: order.__v,
        selections: [{ lineId: line.lineId, quantity: 1 }],
        reasonCode: 'business_unable_to_fulfil',
        note: 'Service could not fulfill this purchase.',
      },
      admin.user._id,
      'admin',
    );
    expect(preview.confirmation).toBeDefined();
    expect(preview.financial.merchandiseReductionPaise).toBe(line.unitPricePaise);
    expect(preview.financial.payableReductionPaise).toBe(order.termsSnapshot.financial.totalPaise);
    const result = await cancellationService.confirm(
      {
        confirmationId: preview.confirmation.confirmationId,
        confirmationToken: preview.confirmation.token,
      },
      admin.user._id,
      'admin',
      randomUUID().replaceAll('-', ''),
    );
    expect(result.financial.payableReductionPaise).toBe(order.termsSnapshot.financial.totalPaise);
    expect(await RefundObligation.countDocuments({ orderId: accepted.orderId })).toBe(1);
    expect((await Order.findOne({ orderId: accepted.orderId }).lean()).termsSnapshot).toEqual(
      order.termsSnapshot,
    );
  }, 60_000);

  it('expires an unresolved purchase only at its exclusive deadline and preserves the cart selections', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'expiry-policy-operation-0001',
    );
    const { client, confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const beforeCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    expect(allocation.reservationExpiresAt.getTime() - clock.getTime()).toBe(600_000);

    clock = new Date(allocation.reservationExpiresAt.getTime() - 1);
    await expect(
      checkoutService.resolveUnpaidPurchase({
        orderId: pending.orderId,
        paymentId: payment.paymentId,
        operationId: randomUUID(),
        evidence: {
          evidenceId: randomUUID(),
          type: 'no_external_attempt',
          authoritativeAt: clock,
        },
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_OUTCOME_UNRESOLVED' });
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
    });
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      reservedQuantity: allocation.demandQuantity,
      releasedQuantity: 0,
    });

    clock = allocation.reservationExpiresAt;
    const processed = await checkoutService.processDuePurchases({ batchSize: 10 });
    expect(processed).toMatchObject({ processedPurchases: 1 });
    expect(processed.results[0], JSON.stringify(processed.results[0])).toMatchObject({
      orderId: pending.orderId,
      outcome: 'expired',
    });
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'expired',
      paymentState: 'failed',
      activeCustomerId: null,
    });
    expect(await Payment.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'failed',
    });
    expect(await Fulfillment.find({ orderId: pending.orderId }).lean()).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: 'voided' })]),
    );
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      reservedQuantity: 0,
      releasedQuantity: allocation.demandQuantity,
    });
    const afterCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(afterCart.lines).toEqual(beforeCart.lines);
    expect(afterCart.purchaseProtection).toBeNull();
    expect(
      await PurchaseEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_expired',
      }),
    ).toBe(1);
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_resolved_unpaid',
      }),
    ).toBe(1);
    expect((await checkoutService.processDuePurchases({ batchSize: 10 })).processedPurchases).toBe(
      0,
    );
    expect(
      (await client.get(`/api/v1/users/me/purchases/${pending.orderId}`)).body.data.status,
    ).toBe('expired');
    const released = await client.get('/api/v1/users/me/cart');
    const estimate = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-estimate',
      released.headers.etag,
    ).send({});
    expect(estimate.status).toBe(200);
    const acknowledged = await unsafe(
      client,
      'post',
      '/api/v1/users/me/cart/delivery-acknowledgment',
      estimate.headers.etag,
    ).send({ revision: estimate.body.data.delivery.currentReviewRevision });
    expect(acknowledged.status).toBe(200);
    const review = await unsafe(
      client,
      'post',
      '/api/v1/users/me/checkout/review',
      acknowledged.headers.etag,
    ).send({});
    expect(review.body.data.state).toBe('ready_for_confirmation');
    const fresh = review.body.data.confirmation;
    const next = await checkoutService.submit(customer.user._id, randomUUID(), {
      confirmationId: fresh.confirmationId,
      confirmationToken: fresh.token,
    });
    expect(next.orderId).not.toBe(pending.orderId);
    expect(next.orderNumber).not.toBe(pending.orderNumber);
    expect(await Order.findOne({ orderId: next.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
    });
    expect(await Cart.findOne({ customerId: customer.user._id }).lean()).toMatchObject({
      lines: beforeCart.lines,
      purchaseProtection: { orderId: next.orderId },
    });
    expect(await CapacityAllocation.findOne({ orderId: next.orderId }).lean()).toMatchObject({
      reservedQuantity: allocation.demandQuantity,
    });
  }, 60_000);

  it.each(['missing', 'expired', 'replacement', 'inconsistent'])(
    'resolves an unpaid reservation safely with a %s original cart',
    async (condition) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        randomUUID(),
      );
      const { confirmation } = await readyDailyReview();
      const { orderId } = await checkoutService.submit(
        customer.user._id,
        randomUUID(),
        confirmation,
      );
      const payment = await Payment.findOne({ orderId }).lean();
      const reservation = await CapacityAllocation.findOne({ orderId }).lean();
      clock = reservation.reservationExpiresAt;
      const filter = { customerId: customer.user._id };
      const original = await Cart.findOne(filter).lean();
      if (condition === 'missing' || condition === 'replacement') await Cart.deleteOne(filter);
      if (condition === 'expired')
        await Cart.collection.updateOne(filter, {
          $set: { expiresAt: new Date(clock.getTime() - 1) },
        });
      if (condition === 'replacement')
        await Cart.create({
          customerId: customer.user._id,
          expiresAt: original.expiresAt,
          lines: original.lines,
        });
      if (condition === 'inconsistent')
        await Cart.collection.updateOne(filter, {
          $set: { 'purchaseProtection.lines.0.digest': 'f'.repeat(64) },
        });
      const before = await Cart.findOne(filter).lean();
      const input = {
        orderId,
        paymentId: payment.paymentId,
        operationId: randomUUID(),
        evidence: { evidenceId: randomUUID(), type: 'no_external_attempt', authoritativeAt: clock },
      };
      if (condition === 'inconsistent') {
        await expect(checkoutService.resolveUnpaidPurchase(input)).rejects.toMatchObject({
          code: 'CART_PROTECTION_CONFLICT',
        });
        expect(await Cart.findOne(filter).lean()).toEqual(before);
        expect(await Order.findOne({ orderId }).lean()).toMatchObject({
          status: 'pending_payment',
          activeCustomerId: customer.user._id,
        });
        expect(await Payment.findOne({ orderId }).lean()).toMatchObject({ status: 'pending' });
        expect(await Fulfillment.findOne({ orderId }).lean()).toMatchObject({ status: 'planned' });
        expect(await CapacityAllocation.findOne({ orderId }).lean()).toEqual(reservation);
        expect(
          await CapacityAllocationEvent.countDocuments({
            orderId,
            eventType: 'reservation_expired',
          }),
        ).toBe(0);
        return;
      }
      await checkoutService.resolveUnpaidPurchase(input);
      const after = await Cart.findOne(filter).lean();
      if (condition === 'expired') {
        // The partial TTL index may physically remove an unprotected expired cart at any time.
        if (after)
          expect(after).toMatchObject({
            expiresAt: before.expiresAt,
            cartId: before.cartId,
            lines: before.lines,
            purchaseProtection: null,
          });
        expect((await cartService.get(customer.user._id)).lines).toHaveLength(0);
      } else expect(after).toEqual(before);
      expect(await PurchaseSubmission.findOne({ orderId }).lean()).toMatchObject({
        outcome: 'expired',
        cartConsumption: {
          missing: 'original_missing',
          replacement: 'replacement_preserved',
          expired: 'released',
        }[condition],
      });
      expect(await CapacityAllocation.findOne({ orderId }).lean()).toMatchObject({
        reservedQuantity: 0,
        releasedQuantity: reservation.demandQuantity,
      });
      expect(await Fulfillment.findOne({ orderId }).lean()).toMatchObject({ status: 'voided' });
    },
    60000,
  );

  it('releases mixed daily, weekly and Combo reservations as one all-or-none purchase expiry', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'mixed-expiry-policy-operation-0001',
    );
    const { client, confirmation } = await readyDailyReview('online', customer, 'weekly-combo');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const allocations = await CapacityAllocation.find({ orderId: pending.orderId }).lean();
    const fulfillments = await Fulfillment.find({ orderId: pending.orderId }).lean();
    const protectedCart = await Cart.findOne({ customerId: customer.user._id }).lean();
    expect(allocations.length).toBeGreaterThan(1);
    expect(fulfillments.length).toBe(5);
    expect(fulfillments.every((row) => row.status === 'planned')).toBe(true);
    expect(allocations.every((row) => row.reservedQuantity === row.demandQuantity)).toBe(true);

    clock = allocations[0].reservationExpiresAt;
    const result = await checkoutService.processDuePurchases({ batchSize: 10 });
    expect(result.results).toEqual([
      expect.objectContaining({ orderId: pending.orderId, outcome: 'expired' }),
    ]);
    const released = await CapacityAllocation.find({ orderId: pending.orderId }).lean();
    expect(released).toHaveLength(allocations.length);
    expect(
      released.every(
        (row) =>
          row.reservedQuantity === 0 &&
          row.consumedQuantity === 0 &&
          row.releasedQuantity === row.demandQuantity,
      ),
    ).toBe(true);
    expect(await Fulfillment.countDocuments({ orderId: pending.orderId, status: 'voided' })).toBe(
      5,
    );
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'reservation_expired',
      }),
    ).toBe(allocations.length);
    expect(await CapacityAuthority.countDocuments({ reservedQuantity: { $gt: 0 } })).toBe(0);
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toEqual(
      protectedCart.lines,
    );
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection,
    ).toBeNull();
    expect(
      (await client.get(`/api/v1/users/me/purchases/${pending.orderId}`)).body.data.status,
    ).toBe('expired');
  }, 60_000);

  it('durably defers source drift and advances the bounded expiry queue without partial release', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'allocation-drift-policy-operation-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const middleCustomer = await makePrincipal('customer');
    const middleReview = await readyDailyReview('online', middleCustomer);
    const middlePending = await checkoutService.submit(
      middleCustomer.user._id,
      randomUUID().replaceAll('-', ''),
      middleReview.confirmation,
    );
    const nextCustomer = await makePrincipal('customer');
    const nextReview = await readyDailyReview('online', nextCustomer);
    const nextPending = await checkoutService.submit(
      nextCustomer.user._id,
      randomUUID().replaceAll('-', ''),
      nextReview.confirmation,
    );
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    const middleAllocation = await CapacityAllocation.findOne({
      orderId: middlePending.orderId,
    }).lean();
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const nextOrder = await Order.findOne({ orderId: nextPending.orderId }).lean();
    await Order.collection.updateOne(
      { orderId: pending.orderId },
      { $set: { createdAt: new Date(nextOrder.createdAt.getTime() - 2000) } },
    );
    await Order.collection.updateOne(
      { orderId: middlePending.orderId },
      { $set: { createdAt: new Date(nextOrder.createdAt.getTime() - 1000) } },
    );
    const originalSources = allocation.fulfillmentSources;
    await CapacityAllocation.collection.updateOne(
      { _id: middleAllocation._id },
      { $set: { fulfillmentSources: [] } },
    );
    await CapacityAllocation.collection.updateOne(
      { _id: allocation._id },
      { $set: { fulfillmentSources: [] } },
    );
    clock = allocation.reservationExpiresAt;
    const result = await checkoutService.processDuePurchases({ batchSize: 1 });
    expect(result.results[0]).toMatchObject({
      orderId: pending.orderId,
      outcome: 'deferred',
      reasonCode: 'CAPACITY_SOURCE_DRIFT',
    });
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      expiryQueueState: 'deferred',
      expiryQueueReasonCode: 'CAPACITY_SOURCE_DRIFT',
      activeCustomerId: customer.user._id,
    });
    expect(await Payment.findOne({ paymentId: payment.paymentId }).lean()).toMatchObject({
      status: 'pending',
    });
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      reservationExpiresAt: allocation.reservationExpiresAt,
      reservedQuantity: allocation.demandQuantity,
      releasedQuantity: 0,
    });
    expect(await Fulfillment.countDocuments({ orderId: pending.orderId, status: 'voided' })).toBe(
      0,
    );
    expect(await CapacityAuthority.countDocuments({ reservedQuantity: { $gt: 0 } })).toBe(1);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'reservation_expired',
      }),
    ).toBe(0);
    expect(
      await PurchaseEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_expired',
      }),
    ).toBe(0);
    expect(
      (await Cart.findOne({ customerId: customer.user._id }).lean()).purchaseProtection.orderId,
    ).toBe(pending.orderId);
    expect(originalSources).toHaveLength(1);

    const deferredAt = await PurchaseEvent.countDocuments({
      orderId: pending.orderId,
      eventType: 'purchase_expiry_deferred',
    });
    const deferredAuditCount = await AuditLog.countDocuments({
      targetId: pending.orderId,
      eventName: 'order.purchase.expiry_deferred',
    });
    expect(deferredAt).toBe(1);
    expect(deferredAuditCount).toBe(1);

    const nextResult = await checkoutService.processDuePurchases({ batchSize: 1 });
    expect(nextResult.results).toEqual([
      expect.objectContaining({
        orderId: middlePending.orderId,
        outcome: 'deferred',
        reasonCode: 'CAPACITY_SOURCE_DRIFT',
      }),
    ]);
    expect(await Order.findOne({ orderId: middlePending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'pending',
      expiryQueueState: 'deferred',
    });
    expect(
      await CapacityAllocation.findOne({ orderId: middlePending.orderId }).lean(),
    ).toMatchObject({
      reservationExpiresAt: middleAllocation.reservationExpiresAt,
      reservedQuantity: middleAllocation.demandQuantity,
      releasedQuantity: 0,
    });

    const safeResult = await checkoutService.processDuePurchases({ batchSize: 1 });
    expect(safeResult.results).toEqual([
      expect.objectContaining({ orderId: nextPending.orderId, outcome: 'expired' }),
    ]);
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      expiryQueueState: 'deferred',
    });
    expect(
      await CapacityAllocation.countDocuments({
        orderId: pending.orderId,
        reservedQuantity: { $gt: 0 },
        releasedQuantity: 0,
      }),
    ).toBe(1);
    expect(
      await CapacityAllocation.countDocuments({
        orderId: nextPending.orderId,
        reservedQuantity: 0,
        releasedQuantity: { $gt: 0 },
      }),
    ).toBe(1);
    expect(
      await CapacityAllocationEvent.countDocuments({
        orderId: nextPending.orderId,
        eventType: 'reservation_expired',
      }),
    ).toBe(1);
    expect(
      await PurchaseEvent.countDocuments({
        orderId: nextPending.orderId,
        eventType: 'purchase_expired',
      }),
    ).toBe(1);

    const replay = await checkoutService.processDuePurchases({ batchSize: 1 });
    expect(replay.results).toHaveLength(0);
    const deferredOrder = await Order.findOne({ orderId: pending.orderId }).lean();
    expect(deferredOrder.expiryQueueNextAttemptAt.getTime()).toBeGreaterThan(clock.getTime());
    expect(deferredOrder.expiryQueueAttemptCount).toBe(1);
    expect(deferredOrder.expiryQueueDeferralClass).toBe('capacity_drift');
    expect(deferredOrder.paymentState).toBe('pending');
    expect(deferredOrder.status).toBe('pending_payment');
    expect(deferredOrder.timestamps).toHaveLength(1);
    expect(
      await CapacityAllocation.countDocuments({
        orderId: pending.orderId,
        reservedQuantity: { $gt: 0 },
        releasedQuantity: 0,
      }),
    ).toBe(1);

    clock = deferredOrder.expiryQueueNextAttemptAt;
    const concurrentRechecks = await Promise.all([
      checkoutService.processDuePurchases({ batchSize: 1 }),
      checkoutService.processDuePurchases({ batchSize: 1 }),
    ]);
    for (const recheck of concurrentRechecks)
      expect(recheck.results).toEqual([
        expect.objectContaining({
          orderId: pending.orderId,
          outcome: 'deferred',
          reasonCode: 'CAPACITY_SOURCE_DRIFT',
        }),
      ]);
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      expiryQueueDeferralClass: 'capacity_drift',
      paymentState: 'pending',
      status: 'pending_payment',
    });
    expect(
      (await Order.findOne({ orderId: pending.orderId }).lean()).expiryQueueAttemptCount,
    ).toBeGreaterThanOrEqual(2);
    expect(
      await PurchaseEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_expiry_deferred',
      }),
    ).toBe(1);
    expect(
      await AuditLog.countDocuments({
        targetId: pending.orderId,
        eventName: 'order.purchase.expiry_deferred',
      }),
    ).toBe(1);
  }, 60_000);

  it('defers an uncertain older purchase once so it cannot starve later due purchases', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'expiry-starvation-policy-operation-0001',
    );
    const firstReview = await readyDailyReview('online');
    const firstPending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      firstReview.confirmation,
    );
    const secondCustomer = await makePrincipal('customer');
    const secondReview = await readyDailyReview('online', secondCustomer);
    const secondPending = await checkoutService.submit(
      secondCustomer.user._id,
      randomUUID().replaceAll('-', ''),
      secondReview.confirmation,
    );
    const firstPayment = await Payment.findOne({ orderId: firstPending.orderId }).lean();
    const firstAllocation = await CapacityAllocation.findOne({
      orderId: firstPending.orderId,
    }).lean();
    const secondOrder = await Order.findOne({ orderId: secondPending.orderId }).lean();
    await Order.collection.updateOne(
      { orderId: firstPending.orderId },
      { $set: { createdAt: new Date(secondOrder.createdAt.getTime() - 1000) } },
    );
    await persistSyntheticProviderEvidence([
      {
        paymentId: firstPayment.paymentId,
        orderId: firstPending.orderId,
        operationId: randomUUID(),
        eventType: 'attempt_created',
        amountPaise: firstPayment.amountPaise,
        currency: 'INR',
        occurredAt: clock,
        source: 'trusted_provider_adapter',
        providerAttemptId: 'synthetic-expiry-attempt-1',
      },
    ]);
    clock = firstAllocation.reservationExpiresAt;

    const deferred = await checkoutService.processDuePurchases({ batchSize: 1 });
    expect(deferred.results).toEqual([
      expect.objectContaining({
        orderId: firstPending.orderId,
        outcome: 'payment_reconciliation_pending',
      }),
    ]);
    expect(await Order.findOne({ orderId: firstPending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
      paymentState: 'reconciliation_required',
    });
    expect(
      await CapacityAllocation.findOne({ orderId: firstPending.orderId }).lean(),
    ).toMatchObject({
      reservedQuantity: firstAllocation.demandQuantity,
      releasedQuantity: 0,
    });

    const next = await checkoutService.processDuePurchases({ batchSize: 1 });
    expect(next.results).toEqual([
      expect.objectContaining({ orderId: secondPending.orderId, outcome: 'expired' }),
    ]);
    expect(await Order.findOne({ orderId: secondPending.orderId }).lean()).toMatchObject({
      status: 'expired',
      paymentState: 'failed',
    });
    expect(
      await PaymentEvent.countDocuments({
        orderId: firstPending.orderId,
        eventType: 'reconciliation_required',
      }),
    ).toBe(1);
  }, 60_000);

  it('provides bounded owned order history and order-number lookup without exposing another customer purchase', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'history-policy-operation-0001',
    );
    const { client, confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const detail = await Order.findOne({ orderId: pending.orderId }).lean();
    const expectedProductName = products[0].product.name;
    const expectedVariantName = products[0].product.variants.find(
      (variant) => variant.id === products[0].variantId,
    ).name;
    const protectedSubmission = await PurchaseSubmission.findOne({ orderId: pending.orderId });
    protectedSubmission.outcome = 'accepted';
    await expect(protectedSubmission.save()).rejects.toThrow(/authorized domain transaction/u);
    await expect(
      PurchaseSubmission.updateOne({ orderId: pending.orderId }, { $set: { outcome: 'accepted' } }),
    ).rejects.toThrow(/protected/u);
    await expect(PurchaseSubmission.deleteOne({ orderId: pending.orderId })).rejects.toThrow(
      /protected/u,
    );
    expect(await PurchaseSubmission.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      outcome: 'pending_payment',
      cartConsumption: 'protected',
    });
    const firstAllocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    clock = firstAllocation.reservationExpiresAt;
    expect((await checkoutService.processDuePurchases()).results[0].outcome).toBe('expired');
    const { confirmation: secondConfirmation } = await readyDailyReview(
      'online',
      customer,
      'combo-only',
    );
    const secondPending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      secondConfirmation,
    );
    const history = await client.get('/api/v1/users/me/purchases?limit=1');
    expect(history.status, JSON.stringify(history.body)).toBe(200);
    expect(history.headers['cache-control']).toContain('no-store');
    expect(history.body.data).toMatchObject({
      limit: 1,
      items: [
        expect.objectContaining({
          orderId: secondPending.orderId,
          status: 'pending_payment',
        }),
      ],
      nextCursor: expect.any(String),
    });
    const nextPage = await client.get(
      `/api/v1/users/me/purchases?limit=1&cursor=${encodeURIComponent(history.body.data.nextCursor)}`,
    );
    expect(nextPage.status).toBe(200);
    expect(nextPage.body.data).toMatchObject({
      limit: 1,
      items: [
        expect.objectContaining({
          orderId: pending.orderId,
          orderNumber: detail.orderNumber,
          status: 'expired',
          reconciliationRequired: false,
        }),
      ],
      nextCursor: null,
    });
    const byNumber = await client.get(`/api/v1/users/me/purchases/by-number/${detail.orderNumber}`);
    expect(byNumber.status).toBe(200);
    expect(byNumber.body.data.orderId).toBe(pending.orderId);
    const byId = await client.get(`/api/v1/users/me/purchases/${pending.orderId}`);
    expect(byId.status).toBe(200);
    expect(byNumber.body.data.items).toEqual(byId.body.data.items);
    expect(byId.body.data.items).toMatchObject([
      {
        type: 'daily',
        displayName: detail.termsSnapshot.lines[0].displayName,
        originalQuantity: detail.termsSnapshot.lines[0].quantity,
        unitPricePaise: detail.termsSnapshot.lines[0].unitPricePaise,
        lineTotalPaise: detail.termsSnapshot.lines[0].lineTotalPaise,
        product: {
          productName: expectedProductName,
          variantName: expectedVariantName,
        },
      },
    ]);
    expect(byId.body.data.items[0].product).not.toHaveProperty('productRef');
    expect(byId.body.data.items[0].product).not.toHaveProperty('ingredients');
    expect(byId.body.data.items[0].product).not.toHaveProperty('productId');
    expect(history.body.data.items[0]).not.toHaveProperty('items');
    const foreign = await makePrincipal('customer');
    const foreignClient = request.agent(app).set('Cookie', `gm_customer_access=${foreign.token}`);
    expect(
      (await foreignClient.get(`/api/v1/users/me/purchases/by-number/${detail.orderNumber}`))
        .status,
    ).toBe(404);
    expect((await client.get('/api/v1/users/me/purchases?limit=0')).status).toBe(400);
    expect((await foreignClient.get('/api/v1/users/me/purchases')).body.data.items).toHaveLength(0);
  }, 60_000);

  it('records late capture after safe expiry without reactivating purchase or recreating capacity', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'late-capture-policy-operation-0001',
    );
    const { client, confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    clock = allocation.reservationExpiresAt;
    expect((await checkoutService.processDuePurchases()).results[0].outcome).toBe('expired');
    const capturedAt = new Date(allocation.reservationExpiresAt.getTime() - 1);
    const evidence = {
      verified: true,
      evidenceId: randomUUID(),
      amountPaise: payment.amountPaise,
      currency: 'INR',
      capturedAt,
      verifiedAt: allocation.reservationExpiresAt,
      referenceDigest: randomBytes(32).toString('hex'),
    };
    injectedPurchaseStage = 'after_late_payment_reconciliation';
    await expect(
      checkoutService.finalizeOnline(pending.orderId, payment.paymentId, evidence),
    ).rejects.toThrow('Injected checkout failure');
    injectedPurchaseStage = null;
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'late_capture_reconciliation',
      }),
    ).toBe(0);
    expect(
      await PurchaseEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'late_payment_reconciliation_required',
      }),
    ).toBe(0);
    const lostAcknowledgment = createCheckoutService({
      cartService,
      deliveryService,
      clock: () => clock,
      transaction: async (work) => {
        await withCatalogTransaction(work);
        const error = new Error('Committed reconciliation acknowledgement was lost.');
        error.hasErrorLabel = (label) => label === 'UnknownTransactionCommitResult';
        throw error;
      },
    });
    const late = await lostAcknowledgment.finalizeOnline(
      pending.orderId,
      payment.paymentId,
      evidence,
    );
    expect(late).toMatchObject({
      status: 'expired',
      recoveredCommit: true,
      accepted: false,
      reconciliationRequired: true,
    });
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'expired',
    });
    expect(await Payment.findOne({ paymentId: payment.paymentId }).lean()).toMatchObject({
      status: 'failed',
    });
    expect(await Fulfillment.find({ orderId: pending.orderId, status: 'scheduled' })).toHaveLength(
      0,
    );
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      reservedQuantity: 0,
      releasedQuantity: allocation.demandQuantity,
      consumedQuantity: 0,
    });
    expect((await Cart.findOne({ customerId: customer.user._id }).lean()).lines).toHaveLength(1);
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'late_capture_reconciliation',
      }),
    ).toBe(1);
    expect(
      await PurchaseEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'late_payment_reconciliation_required',
      }),
    ).toBe(1);
    const history = await client.get('/api/v1/users/me/purchases');
    expect(history.body.data.items[0].reconciliationRequired).toBe(true);
    await checkoutService.finalizeOnline(pending.orderId, payment.paymentId, evidence);
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'late_capture_reconciliation',
      }),
    ).toBe(1);
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      releasedQuantity: allocation.demandQuantity,
      consumedQuantity: 0,
    });
  }, 60_000);

  it('rolls back every purchase effect when safe reservation release fails after capacity mutation', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'expiry-rollback-policy-operation-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    clock = allocation.reservationExpiresAt;
    const operationId = randomUUID();
    const evidence = {
      evidenceId: randomUUID(),
      type: 'no_external_attempt',
      authoritativeAt: clock,
    };
    const broken = createCheckoutService({
      cartService,
      deliveryService,
      clock: () => clock,
      onlineProviderReady: true,
      financialConfiguration: () => ({
        taxTreatment: 'configured',
        taxConfigurationVersion: 'synthetic-test-v1',
      }),
      failureInjector: async (stage) => {
        if (stage === 'after_purchase_capacity_release')
          throw new Error('injected release rollback');
      },
    });
    await expect(
      broken.resolveUnpaidPurchase({
        orderId: pending.orderId,
        paymentId: payment.paymentId,
        operationId,
        evidence,
      }),
    ).rejects.toThrow('injected release rollback');
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'pending_payment',
    });
    expect(await Payment.findOne({ paymentId: payment.paymentId }).lean()).toMatchObject({
      status: 'pending',
    });
    expect(await Fulfillment.countDocuments({ orderId: pending.orderId, status: 'voided' })).toBe(
      0,
    );
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      reservedQuantity: allocation.demandQuantity,
      releasedQuantity: 0,
    });
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_resolved_unpaid',
      }),
    ).toBe(0);
    let loseCommittedResult = true;
    const uncertainCommitService = createCheckoutService({
      cartService,
      deliveryService,
      clock: () => clock,
      onlineProviderReady: true,
      financialConfiguration: () => ({
        taxTreatment: 'configured',
        taxConfigurationVersion: 'synthetic-test-v1',
      }),
      transaction: async (work) => {
        const result = await withCatalogTransaction(work);
        if (loseCommittedResult) {
          loseCommittedResult = false;
          const error = new Error('Committed resolution acknowledgement was lost.');
          error.hasErrorLabel = (label) => label === 'UnknownTransactionCommitResult';
          throw error;
        }
        return result;
      },
    });
    const retry = await uncertainCommitService.resolveUnpaidPurchase({
      orderId: pending.orderId,
      paymentId: payment.paymentId,
      operationId,
      evidence,
    });
    expect(retry).toMatchObject({
      status: 'expired',
      reservationReleased: true,
      idempotent: true,
      recoveredCommit: true,
    });
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_resolved_unpaid',
      }),
    ).toBe(1);
  }, 60_000);

  it('releases a purchase only after persisted trusted evidence resolves its provider attempt', async () => {
    await checkoutService.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      admin.user._id,
      'definitive-failure-policy-operation-0001',
    );
    const { confirmation } = await readyDailyReview('online');
    const pending = await checkoutService.submit(
      customer.user._id,
      randomUUID().replaceAll('-', ''),
      confirmation,
    );
    const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
    const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
    const providerAttemptId = 'synthetic-provider-attempt-1';
    await persistSyntheticProviderEvidence([
      {
        paymentId: payment.paymentId,
        orderId: pending.orderId,
        operationId: randomUUID(),
        eventType: 'attempt_created',
        amountPaise: payment.amountPaise,
        currency: 'INR',
        occurredAt: clock,
        source: 'trusted_provider_adapter',
        providerAttemptId,
      },
      {
        paymentId: payment.paymentId,
        orderId: pending.orderId,
        operationId: randomUUID(),
        eventType: 'failure_observed',
        amountPaise: payment.amountPaise,
        currency: 'INR',
        occurredAt: clock,
        source: 'trusted_provider_adapter',
        evidenceType: 'definitive_no_capture',
        evidenceDigest: randomBytes(32).toString('hex'),
        providerAttemptId,
        authoritativeAt: clock,
      },
    ]);
    const result = await checkoutService.resolveUnpaidPurchase({
      orderId: pending.orderId,
      paymentId: payment.paymentId,
      operationId: randomUUID(),
      evidence: {
        evidenceId: randomUUID(),
        type: 'definitive_no_capture',
        source: 'trusted_provider_adapter',
        providerAttemptId,
        authoritativeAt: clock,
      },
    });
    expect(result).toMatchObject({ status: 'failed', reservationReleased: true });
    expect(
      await PaymentEvent.countDocuments({
        orderId: pending.orderId,
        eventType: 'purchase_resolved_unpaid',
      }),
    ).toBe(1);
    expect(await Order.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      status: 'failed',
      paymentState: 'failed',
    });
    expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject({
      reservedQuantity: 0,
      releasedQuantity: allocation.demandQuantity,
    });
  }, 60_000);

  it.each(['trusted capture', 'safe release'])(
    'serializes the trusted-finalization versus reservation-release race when %s wins',
    async (winner) => {
      await checkoutService.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: true },
        admin.user._id,
        `expiry-finalization-race-policy-${winner.replaceAll(' ', '-')}`,
      );
      const { confirmation } = await readyDailyReview('online');
      const pending = await checkoutService.submit(
        customer.user._id,
        randomUUID().replaceAll('-', ''),
        confirmation,
      );
      const payment = await Payment.findOne({ orderId: pending.orderId }).lean();
      const allocation = await CapacityAllocation.findOne({ orderId: pending.orderId }).lean();
      const timelyCapture = {
        verified: true,
        evidenceId: randomUUID(),
        amountPaise: payment.amountPaise,
        currency: 'INR',
        capturedAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
        verifiedAt: allocation.reservationExpiresAt,
        referenceDigest: randomBytes(32).toString('hex'),
      };
      let entered;
      const atBarrier = new Promise((resolve) => {
        entered = resolve;
      });
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      if (winner === 'trusted capture') {
        beforePurchaseResolutionTransactionHook = async () => {
          entered();
          await gate;
        };
        const releaseAttempt = checkoutService.resolveUnpaidPurchase({
          orderId: pending.orderId,
          paymentId: payment.paymentId,
          operationId: randomUUID(),
          evidence: {
            evidenceId: randomUUID(),
            type: 'no_external_attempt',
            authoritativeAt: new Date(allocation.reservationExpiresAt.getTime() - 1),
          },
        });
        await atBarrier;
        clock = new Date(allocation.reservationExpiresAt.getTime() - 1);
        expect(
          (await checkoutService.finalizeOnline(pending.orderId, payment.paymentId, timelyCapture))
            .status,
        ).toBe('confirmed');
        release();
        beforePurchaseResolutionTransactionHook = async () => {};
        await expect(releaseAttempt).rejects.toMatchObject({ code: 'PURCHASE_STATE_CONFLICT' });
        expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject(
          {
            reservedQuantity: 0,
            consumedQuantity: allocation.demandQuantity,
            releasedQuantity: 0,
          },
        );
      } else {
        beforeFinalizationTransactionHook = async () => {
          entered();
          await gate;
        };
        const captureAttempt = checkoutService.finalizeOnline(
          pending.orderId,
          payment.paymentId,
          timelyCapture,
        );
        await atBarrier;
        clock = allocation.reservationExpiresAt;
        const released = await checkoutService.resolveUnpaidPurchase({
          orderId: pending.orderId,
          paymentId: payment.paymentId,
          operationId: randomUUID(),
          evidence: {
            evidenceId: randomUUID(),
            type: 'no_external_attempt',
            authoritativeAt: clock,
          },
        });
        expect(released.status).toBe('expired');
        release();
        beforeFinalizationTransactionHook = async () => {};
        const late = await captureAttempt;
        expect(late).toMatchObject({
          status: 'expired',
          accepted: false,
          reconciliationRequired: true,
        });
        expect(await CapacityAllocation.findOne({ orderId: pending.orderId }).lean()).toMatchObject(
          {
            reservedQuantity: 0,
            consumedQuantity: 0,
            releasedQuantity: allocation.demandQuantity,
          },
        );
      }
    },
  );
});
