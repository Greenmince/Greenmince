import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import AuditLog from '../../../src/models/AuditLog.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import Category from '../../../src/models/Category.js';
import CatalogHierarchyFence from '../../../src/models/CatalogHierarchyFence.js';
import Ingredient from '../../../src/models/Ingredient.js';
import MenuSchedule from '../../../src/models/MenuSchedule.js';
import OrderingControl from '../../../src/models/OrderingControl.js';
import Product from '../../../src/models/Product.js';
import SchedulingFence from '../../../src/models/SchedulingFence.js';
import WeeklyMealPackage from '../../../src/models/WeeklyMealPackage.js';
import SpecialDay from '../../../src/models/SpecialDay.js';
import ComboOffer from '../../../src/models/ComboOffer.js';
import VariantCapacityLimit from '../../../src/models/VariantCapacityLimit.js';
import CapacityAuthority from '../../../src/models/CapacityAuthority.js';
import {
  CapacityAllocation,
  CapacityAllocationEvent,
} from '../../../src/models/CapacityAllocation.js';
import { createCapacityAllocationService } from '../../../src/modules/orders/capacityAllocation.service.js';
import User from '../../../src/models/User.js';
import { createSchedulingAdminService } from '../../../src/modules/scheduling/schedulingAdmin.service.js';
import { createSchedulingPublicService } from '../../../src/modules/scheduling/schedulingPublic.service.js';
import { createWeeklyPackagesService } from '../../../src/modules/weeklyPackages/weeklyPackages.service.js';
import { createCapacityLimitsService } from '../../../src/modules/combos/capacityLimits.service.js';
import { createComboOffersService } from '../../../src/modules/combos/comboOffers.service.js';
import { createSpecialDaysService } from '../../../src/modules/specialDays/specialDays.service.js';
import { createPublicWeeklyPackagesRoutes } from '../../../src/routes/weeklyPackages/publicWeeklyPackages.routes.js';
import { createPublicSpecialDaysRoutes } from '../../../src/routes/specialDays/specialDays.routes.js';
import { createPublicComboOfferRoutes } from '../../../src/routes/combos/combos.routes.js';
import { createPublicSchedulingRoutes } from '../../../src/routes/scheduling/publicScheduling.routes.js';
import { errorHandler } from '../../../src/middleware/errorHandler.js';
import { createCatalogPublicService } from '../../../src/modules/catalog/catalogPublic.service.js';
import { withCatalogTransaction } from '../../../src/utils/catalog/catalogTransactions.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';
import {
  AUTH_COOKIE,
  createSessionCsrfToken,
  signAccessToken,
} from '../../../src/utils/auth/authTokens.js';
import {
  addBusinessDays,
  businessDateTimeToUtc,
  getBusinessDateTime,
  getBusinessWeekday,
  getNextBusinessDate,
  getWeeklyPackageWeek,
} from '../../../src/utils/scheduling/businessTime.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;
const configuration = createEnabledAuthConfiguration();
const origin = 'http://localhost:3000';
const testModels = [
  AuditLog,
  AuthSession,
  Category,
  CatalogHierarchyFence,
  Ingredient,
  MenuSchedule,
  OrderingControl,
  Product,
  SchedulingFence,
  WeeklyMealPackage,
  SpecialDay,
  ComboOffer,
  VariantCapacityLimit,
  CapacityAuthority,
  CapacityAllocation,
  CapacityAllocationEvent,
  User,
];
const adminService = createSchedulingAdminService();

function testApp() {
  return createApp({
    configuration,
    databaseConnected: () => true,
    startupReady: () => true,
    apiRateLimiter: (_request, _response, next) => next(),
  });
}

async function makeAdmin() {
  const suffix = new mongoose.Types.ObjectId().toString();
  const user = await User.create({
    name: 'Scheduling admin',
    email: `schedule-${suffix}@example.test`,
    emailNormalized: `schedule-${suffix}@example.test`,
    emailVerifiedAt: new Date(),
    role: 'admin',
    status: 'active',
    credentialVersion: 0,
    authMethods: { google: { subject: `subject-${suffix}` } },
  });
  const createdAt = new Date();
  const absoluteExpiresAt = new Date(createdAt.getTime() + 24 * 60 * 60 * 1000);
  const session = await AuthSession.create({
    sessionId: Buffer.from(`scheduling-session-${suffix}`).toString('base64url').padEnd(43, 'x'),
    userId: user._id,
    context: 'admin',
    createdAt,
    lastAuthenticatedAt: createdAt,
    absoluteExpiresAt,
    state: 'active',
    credentialVersion: 0,
    csrfVersion: 0,
    purgeAt: absoluteExpiresAt,
  });
  const token = signAccessToken({ user, session, configuration: configuration.auth });
  return {
    user,
    token,
    cookie: AUTH_COOKIE.adminAccess.name,
    csrf: createSessionCsrfToken(session, configuration.auth),
  };
}

function adminCall(agent, principal, method, path, { version, csrf = true } = {}) {
  let call = agent[method](path)
    .set('Origin', origin)
    .set('Cookie', `${principal.cookie}=${principal.token}`);
  if (csrf) call = call.set('X-CSRF-Token', principal.csrf);
  if (version !== undefined) call = call.set('If-Match', `"${version}"`);
  return call;
}

async function makeMealProduct(actorId, mealPeriod = 'breakfast') {
  const category = await Category.create({
    name: `Meals ${new mongoose.Types.ObjectId()}`,
    slug: `meals-${new mongoose.Types.ObjectId()}`,
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
  });
  const ingredient = await Ingredient.create({
    name: `Rice ${new mongoose.Types.ObjectId()}`,
    dimension: 'mass',
    baseUnit: 'mg',
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
  });
  const variantId = 'a2ddf4ef-132c-4b93-95fc-5a599d7ca710';
  const product = await Product.create({
    name: `${mealPeriod} ${new mongoose.Types.ObjectId()}`,
    slug: `${mealPeriod}-${new mongoose.Types.ObjectId()}`,
    categoryId: category._id,
    type: 'meal',
    dietaryClassification: 'vegetarian',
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
        pricePaise: 7500,
        status: 'active',
        composition: [{ ingredientId: ingredient._id, quantityBaseUnits: 1000 }],
      },
    ],
  });
  return { category, ingredient, product, variantId };
}

async function makeRegularProduct(actorId, { seasonalAvailability } = {}) {
  const suffix = new mongoose.Types.ObjectId().toString();
  const category = await Category.create({
    name: `Regular ${suffix}`,
    slug: `regular-${suffix}`,
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
  });
  const ingredient = await Ingredient.create({
    name: `Regular ingredient ${suffix}`,
    dimension: 'mass',
    baseUnit: 'mg',
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
  });
  const variantId = randomUUID();
  const product = await Product.create({
    name: `Regular item ${suffix}`,
    slug: `regular-item-${suffix}`,
    categoryId: category._id,
    type: 'prepared_ingredient',
    orderingPolicy: 'regular',
    allowedDeliverySlots: ['morning', 'noon', 'evening'],
    status: 'active',
    createdBy: actorId,
    updatedBy: actorId,
    ...(seasonalAvailability ? { seasonalAvailability } : {}),
    variants: [
      {
        id: variantId,
        name: 'One pack',
        quantity: { amount: '1', unit: 'serving', baseQuantity: 1, baseUnit: 'serving' },
        pricePaise: 1000,
        status: 'active',
        composition: [{ ingredientId: ingredient._id, quantityBaseUnits: 1000 }],
      },
    ],
  });
  return { product, variantId, category, ingredient };
}

const serviceRequest = (userId) => ({
  id: 'scheduling-integration',
  auth: { user: { _id: userId } },
});

suite('administrator scheduling on isolated replica set', () => {
  beforeAll(async () => connectTestDatabase());
  beforeEach(async () => {
    await clearTestDatabase();
    await Promise.all(testModels.map((model) => model.createIndexes()));
  });
  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('creates a private draft Special Day with transactional audit and excludes it from anonymous discovery', async () => {
    const agent = request.agent(testApp());
    const admin = await makeAdmin();
    const base = '/api/v1/admin/special-days';
    const body = {
      slug: `custom-event-${new mongoose.Types.ObjectId()}`,
      name: 'Neighbourhood harvest',
      description: 'A custom occasion collection',
      visibilityStartAt: new Date(Date.now() - 60_000).toISOString(),
      visibilityEndAt: new Date(Date.now() + 86_400_000).toISOString(),
      deliveryDates: [getNextBusinessDate(new Date())],
      offerings: [],
    };
    const denied = await request(testApp()).post(base).send(body);
    expect(denied.status).toBe(401);
    const created = await adminCall(agent, admin, 'post', base).send(body);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: body.name, status: 'draft', available: true });
    const preview = await adminCall(
      agent,
      admin,
      'get',
      `${base}/${created.body.data.id}/preview`,
      { csrf: false },
    );
    expect(preview.status).toBe(200);
    expect(preview.body.data.publicationReadiness).toMatchObject({
      ready: false,
      offeringCount: 0,
    });
    expect(
      await AuditLog.countDocuments({ targetType: 'special_day', targetId: created.body.data.id }),
    ).toBe(1);
    const hidden = await request(testApp()).get(`/api/v1/special-days/${created.body.data.id}`);
    expect(hidden.status).toBe(404);
    const listed = await request(testApp()).get('/api/v1/special-days');
    expect(listed.body.data).toEqual([]);
    const eventUpdates = await Promise.all([
      adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, { version: 0 }).send({
        description: 'Concurrent A',
      }),
      adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, { version: 0 }).send({
        description: 'Concurrent B',
      }),
    ]);
    expect(eventUpdates.map((response) => response.status).sort()).toEqual([200, 409]);
    const eventWinner = eventUpdates.find((response) => response.status === 200);
    const persistedEvent = await SpecialDay.findOne({ specialDayId: created.body.data.id }).lean();
    expect(persistedEvent.description).toBe(eventWinner.body.data.description);
    expect(
      await AuditLog.countDocuments({ targetType: 'special_day', targetId: created.body.data.id }),
    ).toBe(2);
    const specialService = createSpecialDaysService();
    const rollbackInput = {
      ...body,
      slug: `rollback-event-${new mongoose.Types.ObjectId()}`,
      visibilityStartAt: new Date(Date.now() - 60_000).toISOString(),
      visibilityEndAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    await expect(
      specialService.create(rollbackInput, {
        id: 'invalid request id',
        auth: { user: { _id: admin.user._id } },
      }),
    ).rejects.toThrow();
    expect(await SpecialDay.exists({ slug: rollbackInput.slug })).toBeNull();
  });

  it('evaluates all Special Day product references across the 90-id batch boundary and omits a hidden later-batch product', async () => {
    const admin = await makeAdmin();
    const category = await Category.create({
      name: `Batch category ${new mongoose.Types.ObjectId()}`,
      slug: `batch-category-${new mongoose.Types.ObjectId()}`,
      status: 'active',
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    const ingredient = await Ingredient.create({
      name: `Batch ingredient ${new mongoose.Types.ObjectId()}`,
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    const productRows = Array.from({ length: 92 }, (_, index) => {
      const suffix = new mongoose.Types.ObjectId().toString();
      return {
        name: `Batch item ${index} ${suffix}`,
        slug: `batch-item-${index}-${suffix}`,
        categoryId: category._id,
        type: 'prepared_ingredient',
        status: index === 91 ? 'inactive' : 'active',
        createdBy: admin.user._id,
        updatedBy: admin.user._id,
        variants: [
          {
            id: randomUUID(),
            name: 'One pack',
            quantity: { amount: '1', unit: 'serving', baseQuantity: 1, baseUnit: 'serving' },
            pricePaise: 1000,
            status: index === 91 ? 'inactive' : 'active',
            composition: [{ ingredientId: ingredient._id, quantityBaseUnits: 1000 }],
          },
        ],
      };
    });
    const products = await Product.create(productRows);
    const frozenNow = new Date('2026-05-10T10:00:00.000Z');
    await VariantCapacityLimit.create({
      productId: products[90]._id,
      variantId: products[90].variants[0].id,
      deliveryDate: getNextBusinessDate(frozenNow),
      maxQuantity: 12,
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    const event = await SpecialDay.create({
      slug: 'batch-event-92',
      name: 'Batch Event',
      description: '',
      visibilityStartAt: new Date(frozenNow.getTime() - 1000),
      visibilityEndAt: new Date(frozenNow.getTime() + 86400000),
      deliveryDates: [getNextBusinessDate(frozenNow)],
      offerings: products.map((product, index) => ({
        productId: product._id,
        variantIds: [product.variants[0].id],
        displayOrder: index,
      })),
      status: 'published',
      available: true,
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    const service = createSpecialDaysService({
      catalogService: createCatalogPublicService(),
      schedulingService: createSchedulingAdminService(),
      clock: () => frozenNow,
    });
    const result = await service.detail(event.specialDayId);
    expect(result.event.orderable).toBe(true);
    expect(result.offerings).toHaveLength(91);
    expect(result.offerings.at(-1).product.id).toBe(String(products[90]._id));
    expect(result.offerings.at(-1).eligible).toBe(true);
    expect(result.offerings.at(-1).variant.limitedOrders).toBe(true);
    expect(result.offerings.some((item) => item.product.id === String(products[91]._id))).toBe(
      false,
    );
    expect(
      new Set(result.offerings.map((item) => `${item.product.id}:${item.variant.id}`)).size,
    ).toBe(91);
  }, 20_000);

  it('uses inclusive visibility start, exclusive end, and browse-only future delivery dates', async () => {
    const admin = await makeAdmin();
    const now = new Date('2026-05-10T10:00:00.000Z');
    const event = await SpecialDay.create({
      slug: 'future-visibility-boundary',
      name: 'Future event',
      description: '',
      visibilityStartAt: now,
      visibilityEndAt: new Date(now.getTime() + 60_000),
      deliveryDates: ['2026-05-13'],
      offerings: [],
      status: 'published',
      available: true,
      createdBy: admin.user._id,
      updatedBy: admin.user._id,
    });
    const service = createSpecialDaysService({
      catalogService: createCatalogPublicService(),
      schedulingService: createSchedulingAdminService(),
      clock: () => now,
    });
    const atStart = await service.detail(event.specialDayId);
    expect(atStart.event.reasonCodes).toContain('ADVANCE_BOOKING_NOT_SUPPORTED');
    expect(atStart.offerings).toEqual([]);
    const atEnd = createSpecialDaysService({ clock: () => new Date(now.getTime() + 60_000) });
    expect(await atEnd.listPublic()).toEqual([]);
  });

  it('filters seasonal products before catalog totals and applies the same delivery date to detail and scheduling', async () => {
    const actor = new mongoose.Types.ObjectId();
    const frozenNow = new Date('2026-05-10T10:00:00.000Z');
    const { product, variantId } = await makeRegularProduct(actor, {
      seasonalAvailability: { startDate: '2026-05-11', endDate: '2026-05-15' },
    });
    const catalog = createCatalogPublicService();
    const inside = await catalog.listProducts({}, { now: frozenNow });
    expect(inside.pagination.totalItems).toBe(1);
    expect(inside.data[0].id).toBe(String(product._id));
    const scheduling = createSchedulingPublicService({
      schedulingService: createSchedulingAdminService(),
      catalogService: catalog,
      clock: () => frozenNow,
    });
    const available = await scheduling.getAvailability({
      productId: String(product._id),
      variantId,
    });
    expect(available.eligible).toBe(true);
    product.seasonalAvailability = { startDate: '2026-05-12', endDate: '2026-05-15' };
    await product.save();
    const outside = await catalog.listProducts({}, { now: frozenNow });
    expect(outside.pagination.totalItems).toBe(0);
    await expect(catalog.getProduct(product.slug, { now: frozenNow })).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(
      scheduling.getAvailability({ productId: String(product._id), variantId }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });

  it('configures independently priced combos and sparse variant/date limits without fabricating capacity', async () => {
    const agent = request.agent(testApp());
    const admin = await makeAdmin();
    const breakfastA = await makeMealProduct(admin.user._id, 'breakfast');
    const breakfastB = await makeMealProduct(admin.user._id, 'breakfast');
    const lunch = await makeMealProduct(admin.user._id, 'lunch');
    const comboPath = '/api/v1/admin/combo-offers';
    const components = [
      { productId: String(breakfastA.product._id), variantId: breakfastA.variantId, quantity: 2 },
      { productId: String(breakfastB.product._id), variantId: breakfastB.variantId, quantity: 1 },
    ];
    const body = {
      slug: `breakfast-pair-${new mongoose.Types.ObjectId()}`,
      name: 'Breakfast Pair',
      description: 'Two breakfast variants',
      pricePaise: 77700,
      components,
    };
    const missingAuth = await request(testApp()).post(comboPath).send(body);
    expect(missingAuth.status).toBe(401);
    const created = await adminCall(agent, admin, 'post', comboPath).send(body);
    expect(created.status).toBe(201);
    const incompatible = await adminCall(
      agent,
      admin,
      'patch',
      `${comboPath}/${created.body.data.id}`,
      {
        version: 0,
      },
    ).send({
      status: 'active',
      components: [
        components[0],
        {
          productId: String(lunch.product._id),
          variantId: lunch.variantId,
          quantity: 1,
        },
      ],
    });
    expect(incompatible.status).toBe(409);
    expect(incompatible.body.code).toBe('STRUCTURAL_SLOTS_INCOMPATIBLE');
    const active = await adminCall(agent, admin, 'patch', `${comboPath}/${created.body.data.id}`, {
      version: 0,
    }).send({ status: 'active' });
    expect(active.status).toBe(200);
    expect(active.body.data.pricePaise).toBe(77700);
    const preview = await adminCall(
      agent,
      admin,
      'get',
      `${comboPath}/${active.body.data.id}/preview`,
      { csrf: false },
    );
    expect(preview.status).toBe(200);
    expect(preview.body.data.structuralActivationReady).toBe(true);
    expect(preview.body.data.structuralCommonSlots).toEqual(['morning']);
    const comboService = createComboOffersService();
    const rollbackSlug = `rollback-combo-${new mongoose.Types.ObjectId()}`;
    await expect(
      comboService.create(
        { ...body, slug: rollbackSlug },
        {
          id: 'invalid request id',
          auth: { user: { _id: admin.user._id } },
        },
      ),
    ).rejects.toThrow();
    expect(await ComboOffer.exists({ slug: rollbackSlug })).toBeNull();
    const hiddenUnpublishedMeal = await request(testApp()).get(
      `/api/v1/combo-offers/${active.body.data.id}`,
    );
    expect(hiddenUnpublishedMeal.status).toBe(404);
    const simultaneous = await Promise.all([
      adminCall(agent, admin, 'patch', `${comboPath}/${active.body.data.id}`, { version: 1 }).send({
        name: 'Breakfast Pair A',
      }),
      adminCall(agent, admin, 'patch', `${comboPath}/${active.body.data.id}`, { version: 1 }).send({
        name: 'Breakfast Pair B',
      }),
    ]);
    expect(simultaneous.map((response) => response.status).sort()).toEqual([200, 409]);
    const persistedCombo = await ComboOffer.findOne({ comboId: active.body.data.id }).lean();
    expect(persistedCombo.name).toBe(
      simultaneous.find((response) => response.status === 200).body.data.name,
    );
    breakfastA.product.variants[0].pricePaise += 1000;
    await breakfastA.product.save();
    expect((await ComboOffer.findOne({ comboId: active.body.data.id }).lean()).pricePaise).toBe(
      77700,
    );

    const deliveryDate = getNextBusinessDate(new Date());
    const capPath = '/api/v1/admin/capacity-limits';
    const capBody = {
      productId: String(breakfastA.product._id),
      variantId: breakfastA.variantId,
      deliveryDate,
      maxQuantity: 50,
    };
    const demandService = createCapacityAllocationService();
    const demand = await demandService.prepareAuthorities([
      {
        productId: capBody.productId,
        variantId: capBody.variantId,
        deliveryDate,
        quantity: 60,
      },
    ]);
    await withCatalogTransaction((session) =>
      demandService.consumeInTransaction({
        session,
        orderId: randomUUID(),
        operationId: randomUUID(),
        inputDemand: demand,
      }),
    );
    const noCsrf = await adminCall(agent, admin, 'post', capPath, { csrf: false }).send(capBody);
    expect(noCsrf.status).toBe(403);
    const unconfirmed = await adminCall(agent, admin, 'post', capPath).send(capBody);
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.code).toBe('CAPACITY_OVERALLOCATION_CONFIRMATION_REQUIRED');
    const demandResponse = await adminCall(agent, admin, 'get', `${capPath}/demand`).query({
      productId: capBody.productId,
      variantId: capBody.variantId,
      deliveryDate,
    });
    expect(demandResponse.status).toBe(200);
    expect(demandResponse.body.data).toMatchObject({
      demandQuantity: 60,
      capacityAuthorityVersion: expect.any(Number),
    });
    const cap = await adminCall(agent, admin, 'post', capPath).send({
      ...capBody,
      confirmOverallocated: true,
      capacityAuthorityVersion: demandResponse.body.data.capacityAuthorityVersion,
    });
    expect(cap.status).toBe(201);
    expect(cap.body.data).toMatchObject({
      demandQuantity: 60,
      overallocated: true,
      overallocatedQuantity: 10,
      remainingCapacity: 0,
    });
    const comboMenu = await adminService.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate,
        mealPeriod: 'breakfast',
        offerings: components.map(({ productId, variantId }) => ({
          productId,
          variantId,
          displayOrder: 0,
        })),
      },
      request: serviceRequest(admin.user._id),
    });
    await adminService.publishMenu({
      id: comboMenu.id,
      expectedVersion: comboMenu.version,
      request: serviceRequest(admin.user._id),
    });
    const publicCombo = await request(testApp())
      .get(`/api/v1/combo-offers/${active.body.data.id}/availability`)
      .query({ deliveryDate, slot: 'morning' });
    expect(publicCombo.status).toBe(200);
    expect(publicCombo.headers['cache-control']).toBe('no-store');
    expect(publicCombo.body.data).toMatchObject({
      advisory: true,
      capacityReserved: false,
      requestedSlot: 'morning',
    });
    expect(publicCombo.body.data.components).toHaveLength(2);
    expect(publicCombo.body.data.components[0]).toMatchObject({
      quantity: 2,
      variant: { limitedOrders: true },
    });
    expect(publicCombo.body.data.structuralCommonSlots).toEqual(['morning']);
    expect(publicCombo.body.data.combo.pricePaise).toBe(77700);
    expect(publicCombo.body.data.components[0].variant.pricePaise).toBe(8500);
    expect(publicCombo.body.data.components[0].variant).not.toHaveProperty('sku');
    expect(publicCombo.body.data.components[0].variant).not.toHaveProperty('composition');
    const impossibleComboCap = await adminCall(
      agent,
      admin,
      'patch',
      `${capPath}/${cap.body.data.id}`,
      {
        version: 0,
      },
    ).send({
      maxQuantity: 1,
      confirmOverallocated: true,
      capacityAuthorityVersion: cap.body.data.capacityAuthorityVersion,
    });
    expect(impossibleComboCap.status).toBe(200);
    const quantityImpossible = await request(testApp())
      .get(`/api/v1/combo-offers/${active.body.data.id}/availability`)
      .query({ deliveryDate, slot: 'morning' });
    expect(quantityImpossible.body.data.eligible).toBe(false);
    expect(quantityImpossible.body.data.reasonCodes).toContain(
      'CONFIGURED_LIMIT_BELOW_COMPONENT_QUANTITY',
    );
    const futureComboDate = await request(testApp())
      .get(`/api/v1/combo-offers/${active.body.data.id}/availability`)
      .query({ deliveryDate: '2099-01-01' });
    expect(futureComboDate.status).toBe(400);
    const secondDate = getNextBusinessDate(new Date(Date.now() + 86_400_000));
    const secondDateLimit = await adminCall(agent, admin, 'post', capPath).send({
      ...capBody,
      deliveryDate: secondDate,
      maxQuantity: 25,
    });
    expect(secondDateLimit.status).toBe(201);
    const raceBody = {
      productId: String(lunch.product._id),
      variantId: lunch.variantId,
      deliveryDate,
      maxQuantity: 15,
    };
    const capacityRace = await Promise.all([
      adminCall(agent, admin, 'post', capPath).send(raceBody),
      adminCall(agent, admin, 'post', capPath).send({ ...raceBody, maxQuantity: 20 }),
    ]);
    expect(capacityRace.map((response) => response.status).sort()).toEqual([201, 409]);
    const capCatalog = createCatalogPublicService();
    const publicProduct = await capCatalog.getPublicProductById(capBody.productId, {
      deliveryDate: null,
      capacityDate: deliveryDate,
    });
    expect(publicProduct.variants[0]).toMatchObject({ limitedOrders: true });
    expect(publicProduct.variants[0]).not.toHaveProperty('remainingQuantity');
    const duplicate = await adminCall(agent, admin, 'post', capPath).send(capBody);
    expect(duplicate.status).toBe(409);
    const disabled = await adminCall(agent, admin, 'patch', `${capPath}/${cap.body.data.id}`, {
      version: 1,
    }).send({ state: 'disabled' });
    expect(disabled.status).toBe(200);
    expect(disabled.body.data).toMatchObject({
      demandQuantity: 60,
      state: 'disabled',
      remainingCapacity: null,
    });
    const staleCap = await adminCall(agent, admin, 'patch', `${capPath}/${cap.body.data.id}`, {
      version: 0,
    }).send({ maxQuantity: 75 });
    expect(staleCap.status).toBe(409);
    const stillConfigured = await VariantCapacityLimit.findOne({
      limitId: cap.body.data.id,
    }).lean();
    expect(stillConfigured).toMatchObject({ state: 'disabled', maxQuantity: 1 });
    const noLongerLimited = await capCatalog.getPublicProductById(capBody.productId, {
      deliveryDate: null,
      capacityDate: deliveryDate,
    });
    expect(noLongerLimited.variants[0].limitedOrders).toBe(false);
    const reenabled = await adminCall(agent, admin, 'patch', `${capPath}/${cap.body.data.id}`, {
      version: 2,
    }).send({ state: 'enabled' });
    expect(reenabled.status).toBe(200);
    expect(reenabled.body.data).toMatchObject({
      demandQuantity: 60,
      state: 'enabled',
      overallocated: true,
      remainingCapacity: 0,
    });

    const capacityService = createCapacityLimitsService();
    await expect(
      capacityService.create(
        { ...capBody, productId: String(breakfastB.product._id) },
        {
          id: 'invalid request id',
          auth: { user: { _id: admin.user._id } },
        },
      ),
    ).rejects.toThrow();
    expect(
      await VariantCapacityLimit.countDocuments({
        productId: breakfastB.product._id,
        deliveryDate,
      }),
    ).toBe(0);
    expect(
      await AuditLog.countDocuments({ targetType: 'combo_offer', targetId: active.body.data.id }),
    ).toBe(3);
  });

  it('paginates all structurally public combos across bounded batches with exact totals and stable ordering', async () => {
    const admin = await makeAdmin();
    const visibleA = await makeRegularProduct(admin.user._id);
    const visibleB = await makeRegularProduct(admin.user._id);
    const hidden = await makeRegularProduct(admin.user._id);
    hidden.product.status = 'inactive';
    await hidden.product.save();
    const common = [
      { productId: visibleA.product._id, variantId: visibleA.variantId, quantity: 1 },
      { productId: visibleB.product._id, variantId: visibleB.variantId, quantity: 1 },
    ];
    const hiddenComponents = [
      { productId: hidden.product._id, variantId: hidden.variantId, quantity: 1 },
      common[1],
    ];
    const documents = [];
    for (let i = 0; i < 65; i += 1) {
      const isHidden = i < 4 || i === 57;
      const doc = await ComboOffer.create({
        slug: `paged-combo-${i}-${new mongoose.Types.ObjectId()}`,
        name: `Paged Combo ${String(i).padStart(2, '0')}`,
        pricePaise: 1000 + i,
        components: isHidden ? hiddenComponents : common,
        displayOrder: 1,
        status: 'active',
        available: true,
        createdBy: admin.user._id,
        updatedBy: admin.user._id,
      });
      documents.push(doc);
    }

    const comboService = createComboOffersService({
      clock: () => new Date('2026-05-11T10:00:00Z'),
    });
    const first = await comboService.publicList({ page: 1, limit: 13 });
    const later = await comboService.publicList({ page: 4, limit: 13 });
    expect(first.pagination).toEqual({ page: 1, limit: 13, totalItems: 60, totalPages: 5 });
    expect(later.data).toHaveLength(13);
    expect(later.data[0].combo.name).toBe('Paged Combo 43');
    expect(later.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ combo: expect.objectContaining({ name: 'Paged Combo 50' }) }),
      ]),
    );
    expect(later.data.some((offer) => offer.combo.name === 'Paged Combo 57')).toBe(false);

    const pages = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        comboService.publicList({ page: index + 1, limit: 13 }),
      ),
    );
    const names = pages.flatMap((page) => page.data.map((offer) => offer.combo.name));
    expect(names).toHaveLength(60);
    expect(new Set(names).size).toBe(60);
    expect(names).toEqual(
      documents
        .filter((_, index) => (index < 4 || index === 57 ? false : true))
        .map((doc) => doc.name),
    );
    const sample = later.data[0];
    expect(sample.components[0].product).not.toHaveProperty('description');
    expect(sample.components[0].variant).not.toHaveProperty('sku');
    expect(sample.components[0].variant).not.toHaveProperty('composition');
    expect(sample).toMatchObject({ advisory: true, capacityReserved: false });

    const publicPage = await request(testApp())
      .get('/api/v1/combo-offers')
      .set('If-None-Match', 'W/"old-combo-list"')
      .query({ page: 5, limit: 13 });
    expect(publicPage.status).toBe(200);
    expect(publicPage.headers['cache-control']).toBe('no-store');
    expect(publicPage.body.pagination).toEqual({
      page: 5,
      limit: 13,
      totalItems: 60,
      totalPages: 5,
    });
    expect(publicPage.body.data.some((offer) => offer.combo.name === 'Paged Combo 57')).toBe(false);
  }, 20_000);

  it('integrates weekly packages, Special Days, combos and shared variant limits through public routes', async () => {
    const actor = new mongoose.Types.ObjectId();
    const bookingSunday = getWeeklyPackageWeek(new Date(), 'breakfast').bookingSunday;
    const frozenNow = businessDateTimeToUtc(bookingSunday, '15:00:00');
    const week = getWeeklyPackageWeek(frozenNow, 'breakfast');
    const monday = week.deliveryDates[0];
    const productA = await makeMealProduct(actor, 'breakfast');
    const productB = await makeMealProduct(actor, 'breakfast');
    for (const product of [productA.product, productB.product]) {
      product.seasonalAvailability = {
        startDate: monday,
        endDate: week.deliveryDates[4],
      };
      await product.save();
    }
    const context = serviceRequest(actor);
    for (const weekday of [1, 2, 3, 4, 5]) {
      const menu = await adminService.createMenuDraft({
        input: {
          kind: 'recurring',
          weekday,
          mealPeriod: 'breakfast',
          offerings: [productA, productB].map(({ product, variantId }, displayOrder) => ({
            productId: String(product._id),
            variantId,
            displayOrder,
          })),
        },
        request: context,
      });
      await adminService.publishMenu({
        id: menu.id,
        expectedVersion: menu.version,
        request: context,
      });
    }
    const schedulingService = createSchedulingAdminService();
    const catalogService = createCatalogPublicService({ schedulingService });
    const weeklyService = createWeeklyPackagesService({
      schedulingService,
      catalogService,
      clock: () => frozenNow,
    });
    const specialDaysService = createSpecialDaysService({
      schedulingService,
      catalogService,
      clock: () => frozenNow,
    });
    const comboService = createComboOffersService({
      schedulingService,
      catalogService,
      clock: () => frozenNow,
    });
    const capacityService = createCapacityLimitsService({ clock: () => frozenNow });
    const packageConfig = await weeklyService.create(
      { mealPeriod: 'breakfast', name: 'Five breakfasts', pricePaise: 35000 },
      context,
    );
    await weeklyService.update(
      packageConfig.id,
      packageConfig.version,
      { status: 'active' },
      context,
    );
    const eventConfig = await specialDaysService.create(
      {
        name: 'Cross-module Monday',
        slug: `cross-module-${new mongoose.Types.ObjectId()}`,
        visibilityStartAt: frozenNow.toISOString(),
        visibilityEndAt: new Date(frozenNow.getTime() + 86400000).toISOString(),
        deliveryDates: [monday],
        offerings: [productA, productB].map(({ product, variantId }, displayOrder) => ({
          productId: String(product._id),
          variantIds: [variantId],
          displayOrder,
        })),
      },
      context,
    );
    await specialDaysService.update(
      eventConfig.id,
      eventConfig.version,
      { status: 'published' },
      context,
    );
    const comboConfig = await comboService.create(
      {
        slug: `cross-combo-${new mongoose.Types.ObjectId()}`,
        name: 'Two breakfast items',
        pricePaise: 9000,
        components: [productA, productB].map(({ product, variantId }) => ({
          productId: String(product._id),
          variantId,
          quantity: 1,
        })),
      },
      context,
    );
    await comboService.update(comboConfig.id, comboConfig.version, { status: 'active' }, context);
    const cap = await capacityService.create(
      {
        productId: String(productA.product._id),
        variantId: productA.variantId,
        deliveryDate: monday,
        maxQuantity: 1,
      },
      context,
    );
    const [weeklyIndexes, eventIndexes, comboIndexes, capacityIndexes] = await Promise.all([
      WeeklyMealPackage.collection.indexes(),
      SpecialDay.collection.indexes(),
      ComboOffer.collection.indexes(),
      VariantCapacityLimit.collection.indexes(),
    ]);
    expect(
      weeklyIndexes.find((index) => index.name === 'weekly_packages_one_nonarchived_per_period'),
    ).toMatchObject({
      unique: true,
      partialFilterExpression: { archivedAt: null },
    });
    expect(
      eventIndexes.find((index) => index.name === 'special_day_live_slug_unique'),
    ).toMatchObject({
      unique: true,
      partialFilterExpression: { archivedAt: null },
    });
    expect(
      comboIndexes.find((index) => index.name === 'combo_offer_live_slug_unique'),
    ).toMatchObject({
      unique: true,
      partialFilterExpression: { archivedAt: null },
    });
    expect(
      capacityIndexes.find((index) => index.name === 'capacity_variant_date_unique'),
    ).toMatchObject({
      unique: true,
      key: { productId: 1, variantId: 1, deliveryDate: 1 },
    });

    const publicApp = express();
    publicApp.use(express.json());
    publicApp.use(
      '/api/v1/weekly-packages',
      createPublicWeeklyPackagesRoutes({ service: weeklyService }),
    );
    publicApp.use(
      '/api/v1/special-days',
      createPublicSpecialDaysRoutes({ service: specialDaysService }),
    );
    publicApp.use('/api/v1/combo-offers', createPublicComboOfferRoutes({ service: comboService }));
    publicApp.use(errorHandler);
    const client = request(publicApp);
    const beforeReads = {
      audit: await AuditLog.countDocuments({}),
      packages: await WeeklyMealPackage.countDocuments({}),
      events: await SpecialDay.countDocuments({}),
      combos: await ComboOffer.countDocuments({}),
      limits: await VariantCapacityLimit.countDocuments({}),
    };
    const packageDetail = await client.get(`/api/v1/weekly-packages/${packageConfig.id}`);
    const selectedWeek = await client
      .post(`/api/v1/weekly-packages/${packageConfig.id}/eligibility`)
      .send({
        bookingSunday: week.bookingSunday,
        selections: week.deliveryDates.map((deliveryDate) => ({
          deliveryDate,
          productId: String(productA.product._id),
          variantId: productA.variantId,
        })),
      });
    const event = await client.get(`/api/v1/special-days/${eventConfig.id}`);
    const combo = await client
      .get(`/api/v1/combo-offers/${comboConfig.id}/availability`)
      .query({ deliveryDate: monday, slot: 'morning' });
    expect(packageDetail.body.data.pricePaise).toBe(35000);
    expect(selectedWeek.body.data).toMatchObject({
      packageEligible: true,
      selection: { eligible: true },
      advisory: true,
      capacityReserved: false,
    });
    expect(selectedWeek.body.data.selection.selections[0].variant.limitedOrders).toBe(true);
    expect(event.body.data.offerings[0].variant.limitedOrders).toBe(true);
    expect(combo.body.data).toMatchObject({
      eligible: true,
      advisory: true,
      capacityReserved: false,
    });
    expect(combo.body.data.components[0].variant.limitedOrders).toBe(true);

    productA.product.variants[0].pricePaise = 12500;
    await productA.product.save();
    const liveEvent = await client.get(`/api/v1/special-days/${eventConfig.id}`);
    const repricedCombo = await client.get(`/api/v1/combo-offers/${comboConfig.id}`);
    const repricedPackage = await client.get(`/api/v1/weekly-packages/${packageConfig.id}`);
    expect(liveEvent.body.data.offerings[0].variant.pricePaise).toBe(12500);
    expect(repricedCombo.body.data.combo.pricePaise).toBe(9000);
    expect(repricedPackage.body.data.pricePaise).toBe(35000);

    productA.product.seasonalAvailability.startDate = week.deliveryDates[1];
    await productA.product.save();
    const seasonalEvent = await client.get(`/api/v1/special-days/${eventConfig.id}`);
    const seasonalCombo = await client
      .get(`/api/v1/combo-offers/${comboConfig.id}/availability`)
      .query({ deliveryDate: monday, slot: 'morning' });
    const seasonalWeeklySelection = await client
      .post(`/api/v1/weekly-packages/${packageConfig.id}/eligibility`)
      .send({
        bookingSunday: week.bookingSunday,
        selections: week.deliveryDates.map((deliveryDate) => ({
          deliveryDate,
          productId: String(productA.product._id),
          variantId: productA.variantId,
        })),
      });
    expect(
      seasonalEvent.body.data.offerings.some(
        (item) => item.product.id === String(productA.product._id),
      ),
    ).toBe(false);
    expect(seasonalCombo.body.data.eligible).toBe(false);
    expect(seasonalWeeklySelection.body.data.packageEligible).toBe(true);
    expect(seasonalWeeklySelection.body.data.selection.eligible).toBe(false);
    expect(seasonalWeeklySelection.body.data.dateAvailability[0].eligible).toBe(true);
    expect(seasonalWeeklySelection.body.data.selection.selections[0].eligible).toBe(false);
    expect(await AuditLog.countDocuments({})).toBe(beforeReads.audit);
    expect(await WeeklyMealPackage.countDocuments({})).toBe(beforeReads.packages);
    expect(await SpecialDay.countDocuments({})).toBe(beforeReads.events);
    expect(await ComboOffer.countDocuments({})).toBe(beforeReads.combos);
    expect(await VariantCapacityLimit.countDocuments({})).toBe(beforeReads.limits);
    expect(cap.state).toBe('enabled');
  }, 20_000);

  it('creates a draft weekly package, requires an admin session and CSRF, version-protects activation, audits atomically, and serves it publicly as advisory no-store data', async () => {
    const agent = request.agent(testApp());
    const admin = await makeAdmin();
    const base = '/api/v1/admin/weekly-packages';
    const unconfigured = await request(testApp()).get(
      '/api/v1/weekly-packages/00000000-0000-4000-8000-000000000000',
    );
    expect(unconfigured.status).toBe(404);
    expect(unconfigured.body.code).toBe('PACKAGE_NOT_CONFIGURED');
    const denied = await request(testApp())
      .post(base)
      .send({ mealPeriod: 'breakfast', name: 'Breakfast week', pricePaise: 35000 });
    expect(denied.status).toBe(401);
    const missingCsrf = await adminCall(agent, admin, 'post', base, { csrf: false }).send({
      mealPeriod: 'breakfast',
      name: 'Breakfast week',
      pricePaise: 35000,
    });
    expect(missingCsrf.status).toBe(403);
    const wrongOrigin = await agent
      .post(base)
      .set('Origin', 'http://untrusted.example')
      .set('Cookie', `${admin.cookie}=${admin.token}`)
      .set('X-CSRF-Token', admin.csrf)
      .send({ mealPeriod: 'lunch', name: 'Wrong origin', pricePaise: 35000 });
    expect(wrongOrigin.status).toBe(403);
    const created = await adminCall(agent, admin, 'post', base).send({
      mealPeriod: 'breakfast',
      name: 'Breakfast week',
      pricePaise: 35000,
    });
    expect(created.status).toBe(201);
    expect(created.headers.etag).toBe('"0"');
    expect(created.body.data).toMatchObject({
      status: 'draft',
      available: true,
      pricePaise: 35000,
    });
    const duplicate = await adminCall(agent, admin, 'post', base).send({
      mealPeriod: 'breakfast',
      name: 'Duplicate breakfast',
      pricePaise: 36000,
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('DUPLICATE_WEEKLY_PACKAGE');
    const missingVersion = await adminCall(
      agent,
      admin,
      'patch',
      `${base}/${created.body.data.id}`,
    ).send({ status: 'active' });
    expect(missingVersion.status).toBe(428);
    const activated = await adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, {
      version: 0,
    }).send({ status: 'active' });
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);
    expect(activated.headers.etag).toBe('"1"');
    const stale = await adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, {
      version: 0,
    }).send({ pricePaise: 36000 });
    expect(stale.status).toBe(409);
    const concurrent = await Promise.all([
      adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, { version: 1 }).send({
        pricePaise: 36000,
      }),
      adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, { version: 1 }).send({
        pricePaise: 37000,
      }),
    ]);
    expect(concurrent.map((item) => item.status).sort()).toEqual([200, 409]);
    const winner = concurrent.find((item) => item.status === 200);
    const persisted = await WeeklyMealPackage.findOne({ packageId: created.body.data.id }).lean();
    expect(persisted.pricePaise).toBe(winner.body.data.pricePaise);
    expect(
      await AuditLog.countDocuments({
        targetType: 'weekly_meal_package',
        targetId: created.body.data.id,
      }),
    ).toBe(3);
    const unavailable = await adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, {
      version: winner.body.data.version,
    }).send({ available: false });
    expect(unavailable.status).toBe(200);
    expect(unavailable.body.data.available).toBe(false);
    const listed = await request(testApp()).get('/api/v1/weekly-packages');
    expect(listed.status).toBe(200);
    expect(listed.headers['cache-control']).toBe('no-store');
    expect(listed.body.data[0]).toMatchObject({
      package: { id: created.body.data.id },
      pricePaise: winner.body.data.pricePaise,
      paymentPolicy: 'online_advance_full_payment',
      advisory: true,
      capacityReserved: false,
    });
    expect(listed.body.data[0].packageEligible).toBe(false);
    expect(listed.body.data[0].reasons).toContain('PACKAGE_UNAVAILABLE');
    const archived = await adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, {
      version: unavailable.body.data.version,
    }).send({ status: 'archived' });
    expect(archived.status).toBe(200);
    expect(archived.body.data.available).toBe(false);
    const reactivated = await adminCall(agent, admin, 'patch', `${base}/${created.body.data.id}`, {
      version: archived.body.data.version,
    }).send({ status: 'active' });
    expect(reactivated.status).toBe(409);
    const replacement = await adminCall(agent, admin, 'post', base).send({
      mealPeriod: 'breakfast',
      name: 'Replacement breakfast',
      pricePaise: 41000,
    });
    expect(replacement.status).toBe(201);
    expect(replacement.body.data.id).not.toBe(created.body.data.id);
    expect(
      (await WeeklyMealPackage.findOne({ packageId: created.body.data.id }).lean()).archivedAt,
    ).toBeInstanceOf(Date);
    const packageIndexes = await WeeklyMealPackage.collection.indexes();
    expect(packageIndexes).toContainEqual(
      expect.objectContaining({
        name: 'weekly_packages_one_nonarchived_per_period',
        unique: true,
        partialFilterExpression: { archivedAt: null },
      }),
    );
    const activateReplacement = await adminCall(
      agent,
      admin,
      'patch',
      `${base}/${replacement.body.data.id}`,
      { version: 0 },
    ).send({ status: 'active' });
    expect(activateReplacement.status).toBe(200);
    const discovery = await request(testApp()).get('/api/v1/weekly-packages');
    expect(discovery.body.data.map((item) => item.package.id)).toEqual([replacement.body.data.id]);
    const simultaneous = await Promise.all([
      adminCall(agent, admin, 'post', base).send({
        mealPeriod: 'lunch',
        name: 'Lunch A',
        pricePaise: 40000,
      }),
      adminCall(agent, admin, 'post', base).send({
        mealPeriod: 'lunch',
        name: 'Lunch B',
        pricePaise: 41000,
      }),
    ]);
    expect(simultaneous.map((item) => item.status).sort()).toEqual([201, 409]);
    const lunchWinner = simultaneous.find((item) => item.status === 201);
    const archivedLunch = await adminCall(
      agent,
      admin,
      'patch',
      `${base}/${lunchWinner.body.data.id}`,
      { version: lunchWinner.body.data.version },
    ).send({ status: 'archived' });
    expect(archivedLunch.status).toBe(200);
    const concurrentReplacements = await Promise.all([
      adminCall(agent, admin, 'post', base).send({
        mealPeriod: 'lunch',
        name: 'Lunch replacement A',
        pricePaise: 42000,
      }),
      adminCall(agent, admin, 'post', base).send({
        mealPeriod: 'lunch',
        name: 'Lunch replacement B',
        pricePaise: 43000,
      }),
    ]);
    expect(concurrentReplacements.map((item) => item.status).sort()).toEqual([201, 409]);
  });

  it('evaluates five recurring weekday meals at the fixed independent package price without writing state', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor, 'breakfast');
    const context = serviceRequest(actor);
    let fridayMenu;
    for (const weekday of [1, 2, 3, 4, 5]) {
      const menuDraft = await adminService.createMenuDraft({
        input: {
          kind: 'recurring',
          weekday,
          mealPeriod: 'breakfast',
          offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
        },
        request: context,
      });
      const published = await adminService.publishMenu({
        id: menuDraft.id,
        expectedVersion: menuDraft.version,
        request: context,
      });
      if (weekday === 5) fridayMenu = published;
    }
    const frozenNow = new Date('2026-05-10T09:30:00.000Z');
    const weeklyService = createWeeklyPackagesService({ clock: () => frozenNow });
    const config = await weeklyService.create(
      { mealPeriod: 'breakfast', name: 'Five breakfasts', description: '', pricePaise: 35000 },
      context,
    );
    await weeklyService.update(config.id, config.version, { status: 'active' }, context);
    const publicAgent = request(testApp());
    const detail = await publicAgent.get(`/api/v1/weekly-packages/${config.id}`);
    expect(detail.status).toBe(200);
    expect(detail.headers['cache-control']).toBe('no-store');
    expect(detail.body.data.days).toHaveLength(5);
    expect(JSON.stringify(detail.body.data)).not.toMatch(/composition|internalReason|sku/iu);
    const publicWeek = getWeeklyPackageWeek(new Date(), 'breakfast');
    const auditCountBeforeRequest = await AuditLog.countDocuments({});
    const publicEligibility = await publicAgent
      .post(`/api/v1/weekly-packages/${config.id}/eligibility`)
      .send({
        bookingSunday: publicWeek.bookingSunday,
        selections: publicWeek.deliveryDates.map((deliveryDate) => ({
          deliveryDate,
          productId: String(product._id),
          variantId,
        })),
      });
    expect(publicEligibility.status).toBe(200);
    expect(publicEligibility.body.data).toMatchObject({ advisory: true, capacityReserved: false });
    expect(await AuditLog.countDocuments({})).toBe(auditCountBeforeRequest);
    const auditCount = await AuditLog.countDocuments({});
    const dates = ['2026-05-11', '2026-05-12', '2026-05-13', '2026-05-14', '2026-05-15'];
    const result = await weeklyService.eligibility(config.id, {
      bookingSunday: '2026-05-10',
      selections: dates.map((deliveryDate) => ({
        deliveryDate,
        productId: String(product._id),
        variantId,
      })),
    });
    expect(result).toMatchObject({
      pricePaise: 35000,
      packageEligible: true,
      bookingState: 'open',
      advisory: true,
      capacityReserved: false,
    });
    expect(result.selection.eligible).toBe(true);
    expect(result.deliveryDates).toEqual(dates);
    expect(
      result.selection.selections.every(
        (item) =>
          item.slot === 'morning' && item.deliveryWindow.startsAt && item.product && item.variant,
      ),
    ).toBe(true);
    expect(result.pricePaise).not.toBe(5 * 7500);
    expect(await AuditLog.countDocuments({})).toBe(auditCount);
    await expect(
      weeklyService.eligibility(config.id, {
        bookingSunday: '2026-05-17',
        selections: dates.map((deliveryDate) => ({
          deliveryDate,
          productId: String(product._id),
          variantId,
        })),
      }),
    ).rejects.toMatchObject({ code: 'STALE_DELIVERY_WEEK' });
    await adminService.withdrawMenu({
      id: fridayMenu.id,
      expectedVersion: fridayMenu.version,
      reason: 'Planned service closure',
      request: context,
    });
    const incomplete = await weeklyService.eligibility(config.id, {
      bookingSunday: '2026-05-10',
      selections: dates.map((deliveryDate) => ({
        deliveryDate,
        productId: String(product._id),
        variantId,
      })),
    });
    expect(incomplete.packageEligible).toBe(false);
    expect(incomplete.dateAvailability[4]).toMatchObject({
      deliveryDate: '2026-05-15',
      eligible: false,
      reason: 'INCOMPLETE_WEEKLY_MENU',
    });
  }, 20000);

  it('blocks a complete weekly package when seasonal eligibility excludes one delivery date', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor, 'breakfast');
    product.seasonalAvailability = { startDate: '2026-05-12', endDate: '2026-05-15' };
    await product.save();
    const context = serviceRequest(actor);
    for (const weekday of [1, 2, 3, 4, 5]) {
      const draft = await adminService.createMenuDraft({
        input: {
          kind: 'recurring',
          weekday,
          mealPeriod: 'breakfast',
          offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
        },
        request: context,
      });
      await adminService.publishMenu({
        id: draft.id,
        expectedVersion: draft.version,
        request: context,
      });
    }
    const frozenNow = new Date('2026-05-10T10:00:00.000Z');
    await VariantCapacityLimit.create({
      productId: product._id,
      variantId,
      deliveryDate: '2026-05-12',
      maxQuantity: 10,
      createdBy: actor,
      updatedBy: actor,
    });
    const service = createWeeklyPackagesService({ clock: () => frozenNow });
    const config = await service.create(
      { mealPeriod: 'breakfast', name: 'Seasonal week', description: '', pricePaise: 40000 },
      context,
    );
    await service.update(config.id, config.version, { status: 'active' }, context);
    const detail = await service.detail(config.id);
    expect(detail.packageEligible).toBe(false);
    expect(detail.dateAvailability[0]).toMatchObject({
      deliveryDate: '2026-05-11',
      eligible: false,
    });
    expect(detail.dateAvailability.slice(1).every((day) => day.eligible)).toBe(true);
    expect(detail.days[1].meals[0].variant.limitedOrders).toBe(true);
  });

  it('rolls package creation back when its transactional audit record is invalid', async () => {
    const actor = new mongoose.Types.ObjectId();
    const weeklyService = createWeeklyPackagesService();
    await expect(
      weeklyService.create(
        { mealPeriod: 'dinner', name: 'Dinner week', description: '', pricePaise: 45000 },
        { id: 'invalid request id', auth: { user: { _id: actor } } },
      ),
    ).rejects.toMatchObject({ name: 'ValidationError' });
    expect(await WeeklyMealPackage.countDocuments({ mealPeriod: 'dinner' })).toBe(0);
    expect(await AuditLog.countDocuments({ targetType: 'weekly_meal_package' })).toBe(0);
  });

  it('keeps drafts separate, resolves published date overrides, and lets a published withdrawal block recurring fallback', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor);
    const tomorrow = getNextBusinessDate(new Date());
    const weekday = getBusinessWeekday(tomorrow);
    const requestContext = serviceRequest(actor);
    const recurring = await adminService.createMenuDraft({
      input: {
        kind: 'recurring',
        weekday,
        mealPeriod: 'breakfast',
        offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
      },
      request: requestContext,
    });
    const publishedRecurring = await adminService.publishMenu({
      id: recurring.id,
      expectedVersion: recurring.version,
      request: requestContext,
    });
    const dateDraft = await adminService.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate: tomorrow,
        mealPeriod: 'breakfast',
        offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
      },
      request: requestContext,
    });
    expect(
      (await adminService.getEffectiveMenu({ deliveryDate: tomorrow, mealPeriod: 'breakfast' }))
        .source,
    ).toBe('recurring');
    const publishedDate = await adminService.publishMenu({
      id: dateDraft.id,
      expectedVersion: dateDraft.version,
      request: requestContext,
    });
    expect(
      (await adminService.getEffectiveMenu({ deliveryDate: tomorrow, mealPeriod: 'breakfast' }))
        .source,
    ).toBe('date');
    const unusedDraft = await adminService.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate: tomorrow,
        mealPeriod: 'breakfast',
        offerings: [{ productId: String(product._id), variantId, displayOrder: 1 }],
      },
      request: requestContext,
    });
    expect(
      (await adminService.getEffectiveMenu({ deliveryDate: tomorrow, mealPeriod: 'breakfast' }))
        .version,
    ).toBe(publishedDate.version);
    const withdrawnDraft = await adminService.withdrawMenu({
      id: unusedDraft.id,
      expectedVersion: unusedDraft.version,
      reason: 'Draft no longer needed',
      request: requestContext,
    });
    expect(withdrawnDraft.effective).toBe(false);
    const withdrawnPublished = await adminService.withdrawMenu({
      id: publishedDate.id,
      expectedVersion: publishedDate.version,
      reason: 'Kitchen menu withdrawn',
      request: requestContext,
    });
    expect(withdrawnPublished.effective).toBe(true);
    const effective = await adminService.getEffectiveMenu({
      deliveryDate: tomorrow,
      mealPeriod: 'breakfast',
    });
    expect(effective).toMatchObject({
      published: false,
      eligible: false,
      source: 'date_override_withdrawn',
      offerings: [],
    });
    expect(await AuditLog.countDocuments({ targetType: 'menu_schedule' })).toBeGreaterThanOrEqual(
      6,
    );
    expect(publishedRecurring.status).toBe('published');
  });

  it('rejects stale menu publication without changing the persisted draft', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor);
    const deliveryDate = getNextBusinessDate(new Date());
    const requestContext = serviceRequest(actor);
    const draft = await adminService.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate,
        mealPeriod: 'breakfast',
        offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
      },
      request: requestContext,
    });

    await expect(
      adminService.publishMenu({
        id: draft.id,
        expectedVersion: draft.version + 1,
        request: requestContext,
      }),
    ).rejects.toMatchObject({ code: 'SCHEDULING_CONFLICT', statusCode: 409 });

    expect(await MenuSchedule.findById(draft.id).lean()).toMatchObject({
      status: 'draft',
      __v: draft.version,
    });
    expect(await AuditLog.countDocuments({ targetType: 'menu_schedule' })).toBe(1);
  });

  it('resolves authoritative default-open controls, independent global closures, scoped closures, and exact weekend exceptions', async () => {
    const actor = new mongoose.Types.ObjectId();
    const requestContext = serviceRequest(actor);
    const saturday = addBusinessDays(
      getNextBusinessDate(new Date()),
      (6 - getBusinessWeekday(getNextBusinessDate(new Date())) + 7) % 7 || 7,
    );
    const initial = await adminService.resolveOperationalSnapshot({ deliveryDate: saturday });
    expect(initial.operational).toMatchObject({
      resolved: true,
      kitchenOperating: true,
      newOrderAcceptance: true,
    });
    expect(initial.weekendMealExceptions).toEqual([]);
    const exception = await adminService.createRestriction({
      input: {
        scope: 'weekend_exception',
        deliveryDate: saturday,
        mealPeriod: 'lunch',
        open: true,
      },
      request: requestContext,
    });
    const withException = await adminService.resolveOperationalSnapshot({ deliveryDate: saturday });
    expect(withException.weekendMealExceptions).toEqual([
      { deliveryDate: saturday, mealPeriod: 'lunch', enabled: true },
    ]);
    await adminService.updateControl({
      id: exception.id,
      expectedVersion: exception.version,
      input: { active: false, reason: 'Weekend service cancelled' },
      request: requestContext,
      weekend: true,
    });
    const revoked = await adminService.resolveOperationalSnapshot({ deliveryDate: saturday });
    expect(revoked.weekendMealExceptions).toEqual([]);

    await adminService.setGlobalControls({
      input: { newOrderAcceptance: false, reason: 'Kitchen maintenance' },
      expectedVersion: revoked.coordinationVersion,
      request: requestContext,
    });
    const closed = await adminService.resolveOperationalSnapshot({ deliveryDate: saturday });
    expect(closed.operational).toMatchObject({ kitchenOperating: true, newOrderAcceptance: false });
    await adminService.setGlobalControls({
      input: { kitchenOperating: false, reason: 'Equipment outage' },
      expectedVersion: closed.coordinationVersion,
      request: requestContext,
    });
    const bothClosed = await adminService.resolveOperationalSnapshot({ deliveryDate: saturday });
    expect(bothClosed.operational).toMatchObject({
      kitchenOperating: false,
      newOrderAcceptance: false,
    });

    await adminService.createRestriction({
      input: {
        scope: 'delivery_slot',
        deliveryDate: saturday,
        slot: 'noon',
        reason: 'Driver coverage unavailable',
      },
      request: requestContext,
    });
    const slotClosed = await adminService.resolveOperationalSnapshot({ deliveryDate: saturday });
    expect(slotClosed.operational.deliverySlotClosures).toContainEqual({
      deliveryDate: saturday,
      slot: 'noon',
    });
  });

  it('feeds the published effective menu and persisted operational defaults into the ordering engine with live price', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor);
    const today = getBusinessDateTime(new Date()).businessDate;
    let deliveryDate;
    for (let offset = 1; offset <= 7; offset += 1) {
      const candidate = addBusinessDays(today, offset);
      if (getBusinessWeekday(candidate) >= 1 && getBusinessWeekday(candidate) <= 5) {
        deliveryDate = candidate;
        break;
      }
    }
    const orderInstant = businessDateTimeToUtc(addBusinessDays(deliveryDate, -1), '15:30:00');
    const draft = await adminService.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate,
        mealPeriod: 'breakfast',
        offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
      },
      request: serviceRequest(actor),
    });
    const beforePublish = await adminService.evaluateProductForDelivery({
      productId: String(product._id),
      variantId,
      deliveryDate,
      mealPeriod: 'breakfast',
      now: orderInstant,
    });
    expect(beforePublish.reasonCodes).toContain('MEAL_MENU_UNAVAILABLE');
    await adminService.publishMenu({
      id: draft.id,
      expectedVersion: draft.version,
      request: serviceRequest(actor),
    });
    const result = await adminService.evaluateProductForDelivery({
      productId: String(product._id),
      variantId,
      deliveryDate,
      mealPeriod: 'breakfast',
      now: orderInstant,
    });
    expect(result).toMatchObject({
      eligible: true,
      advisory: true,
      capacityReserved: false,
      currentlyEligibleSlots: ['morning'],
    });
    let current = await adminService.getEffectiveMenu({ deliveryDate, mealPeriod: 'breakfast' });
    expect(current.offerings[0].pricePaise).toBe(7500);
    const savedProduct = await Product.findById(product._id);
    savedProduct.variants[0].pricePaise = 8100;
    await savedProduct.save();
    current = await adminService.getEffectiveMenu({ deliveryDate, mealPeriod: 'breakfast' });
    expect(current.offerings[0].pricePaise).toBe(8100);
  });

  it('serializes competing same-version menu edits and prevents duplicate sparse closures', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor);
    const tomorrow = getNextBusinessDate(new Date());
    const context = serviceRequest(actor);
    const draft = await adminService.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate: tomorrow,
        mealPeriod: 'breakfast',
        offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
      },
      request: context,
    });
    const updates = await Promise.allSettled([
      adminService.updateMenuDraft({
        id: draft.id,
        expectedVersion: draft.version,
        input: { customerMessage: 'First edit' },
        request: context,
      }),
      adminService.updateMenuDraft({
        id: draft.id,
        expectedVersion: draft.version,
        input: { customerMessage: 'Second edit' },
        request: context,
      }),
    ]);
    expect(updates.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(updates.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const closures = await Promise.allSettled([
      adminService.createRestriction({
        input: {
          scope: 'delivery_date',
          deliveryDate: tomorrow,
          reason: 'Kitchen closed for service',
        },
        request: context,
      }),
      adminService.createRestriction({
        input: {
          scope: 'delivery_date',
          deliveryDate: tomorrow,
          reason: 'Kitchen closed for service',
        },
        request: context,
      }),
    ]);
    expect(closures.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(
      await OrderingControl.countDocuments({ scope: 'delivery_date', deliveryDate: tomorrow }),
    ).toBe(1);
  });

  it('rolls back menu mutations when transactional audit insertion fails', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor);
    const spy = vi.spyOn(AuditLog, 'create').mockRejectedValue(new Error('audit unavailable'));
    await expect(
      adminService.createMenuDraft({
        input: {
          kind: 'date',
          deliveryDate: getNextBusinessDate(new Date()),
          mealPeriod: 'breakfast',
          offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
        },
        request: serviceRequest(actor),
      }),
    ).rejects.toThrow('audit unavailable');
    spy.mockRestore();
    expect(await MenuSchedule.countDocuments()).toBe(0);
  });

  it('coordinates catalog deactivation against publication and excludes later-ineligible references', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor);
    const deliveryDate = getNextBusinessDate(new Date());
    const context = serviceRequest(actor);
    const draft = await adminService.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate,
        mealPeriod: 'breakfast',
        offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
      },
      request: context,
    });
    const [publish, deactivate] = await Promise.allSettled([
      adminService.publishMenu({ id: draft.id, expectedVersion: draft.version, request: context }),
      withCatalogTransaction(async (session) => {
        const current = await Product.findById(product._id).session(session);
        current.status = 'inactive';
        current.variants[0].status = 'inactive';
        await current.save({ session });
      }),
    ]);
    expect(deactivate.status).toBe('fulfilled');
    const effective = await adminService.getEffectiveMenu({
      deliveryDate,
      mealPeriod: 'breakfast',
    });
    expect(effective.offerings).toEqual([]);
    if (publish.status === 'fulfilled') expect(effective.published).toBe(true);
    else expect(await MenuSchedule.findById(draft.id).then((menu) => menu.status)).toBe('draft');
  });

  it('safely initializes scheduling coordination and serializes simultaneous first publication', async () => {
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor);
    const deliveryDate = getNextBusinessDate(new Date());
    const context = serviceRequest(actor);
    const drafts = await Promise.all(
      [1, 2].map(() =>
        adminService.createMenuDraft({
          input: {
            kind: 'date',
            deliveryDate,
            mealPeriod: 'breakfast',
            offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
          },
          request: context,
        }),
      ),
    );
    const published = await Promise.all(
      drafts.map((draft) =>
        adminService.publishMenu({
          id: draft.id,
          expectedVersion: draft.version,
          request: context,
        }),
      ),
    );
    expect(published).toHaveLength(2);
    expect(
      await MenuSchedule.countDocuments({
        kind: 'date',
        deliveryDate,
        mealPeriod: 'breakfast',
        effective: true,
      }),
    ).toBe(1);
    expect(await SchedulingFence.countDocuments({ _id: 'scheduling' })).toBe(1);
  });

  it('does not initialize or mutate the scheduling fence while serving public reads', async () => {
    expect(await SchedulingFence.countDocuments()).toBe(0);
    const response = await request(testApp()).get('/api/v1/scheduling/status');
    expect(response.status).toBe(200);
    expect(await SchedulingFence.countDocuments()).toBe(0);
  });

  it('retries a coordinated public read when a sparse delivery closure is inserted concurrently', async () => {
    const actor = new mongoose.Types.ObjectId();
    const deliveryDate = getNextBusinessDate(new Date());
    const publicService = createSchedulingPublicService({ schedulingService: adminService });
    let releaseFirstRead;
    let notifyFirstRead;
    const firstReadReached = new Promise((resolve) => {
      notifyFirstRead = resolve;
    });
    const pauseFirstRead = new Promise((resolve) => {
      releaseFirstRead = resolve;
    });
    let attempts = 0;
    const coordinated = publicService.withCoordinatedRead(async () => {
      attempts += 1;
      const snapshot = await adminService.resolveOperationalSnapshot({ deliveryDate });
      if (attempts === 1) {
        notifyFirstRead();
        await pauseFirstRead;
      }
      return snapshot;
    });
    await firstReadReached;
    await adminService.createRestriction({
      input: {
        scope: 'delivery_date',
        deliveryDate,
        open: false,
        reason: 'Planned kitchen closure',
        customerMessage: 'Delivery is unavailable for this date.',
      },
      request: serviceRequest(actor),
    });
    releaseFirstRead();
    const result = await coordinated;
    expect(attempts).toBe(2);
    expect(result.operational.deliveryDateClosures).toContain(deliveryDate);
    expect(result.customerMessages).toContain('Delivery is unavailable for this date.');
  });

  it('mounts administrator scheduling routes behind admin authentication, CSRF, origin checks, ETags and no-store headers', async () => {
    const unauthenticated = await request(testApp()).get('/api/v1/admin/scheduling/menus');
    expect(unauthenticated.status).toBe(401);
    const principal = await makeAdmin();
    const agent = request.agent(testApp());
    const state = await adminCall(
      agent,
      principal,
      'get',
      `/api/v1/admin/scheduling/controls/effective?deliveryDate=${getNextBusinessDate(new Date())}`,
      { csrf: false },
    );
    expect(state.status, JSON.stringify(state.body)).toBe(200);
    expect(state.headers['cache-control']).toBe('private, no-store');
    expect(state.headers.etag).toBe('"0"');
    const missingCsrf = await adminCall(
      agent,
      principal,
      'put',
      '/api/v1/admin/scheduling/controls/global',
      { version: 0, csrf: false },
    ).send({ newOrderAcceptance: false, reason: 'Planned maintenance' });
    expect(missingCsrf.status).toBe(403);
    const untrustedOrigin = await agent
      .put('/api/v1/admin/scheduling/controls/global')
      .set('Origin', 'https://untrusted.example')
      .set('Cookie', `${principal.cookie}=${principal.token}`)
      .set('X-CSRF-Token', principal.csrf)
      .set('If-Match', '"0"')
      .send({ newOrderAcceptance: false, reason: 'Planned maintenance' });
    expect(untrustedOrigin.status).toBe(403);
    const missingVersion = await adminCall(
      agent,
      principal,
      'put',
      '/api/v1/admin/scheduling/controls/global',
    ).send({ newOrderAcceptance: false, reason: 'Planned maintenance' });
    expect(missingVersion.status).toBe(428);
    const { product, variantId } = await makeMealProduct(principal.user._id);
    const deliveryDate = getNextBusinessDate(new Date());
    const created = await adminCall(
      agent,
      principal,
      'post',
      '/api/v1/admin/scheduling/menus',
    ).send({
      kind: 'date',
      deliveryDate,
      mealPeriod: 'breakfast',
      offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
    });
    expect(created.status).toBe(201);
    expect(created.headers.etag).toBe('"0"');
    const menuId = created.body.data.id;
    expect(
      (await adminCall(agent, principal, 'get', '/api/v1/admin/scheduling/menus')).body.data,
    ).toHaveLength(1);
    expect(
      (await adminCall(agent, principal, 'get', `/api/v1/admin/scheduling/menus/${menuId}`)).body
        .data.status,
    ).toBe('draft');
    const edited = await adminCall(
      agent,
      principal,
      'patch',
      `/api/v1/admin/scheduling/menus/${menuId}`,
      { version: 0 },
    ).send({ customerMessage: 'Fresh breakfast' });
    expect(edited.status).toBe(200);
    expect(edited.headers.etag).toBe('"1"');
    const published = await adminCall(
      agent,
      principal,
      'post',
      `/api/v1/admin/scheduling/menus/${menuId}/publish`,
      { version: 1 },
    ).send({});
    expect(published.status).toBe(200);
    expect(published.headers.etag).toBe('"2"');
    expect(
      (
        await adminCall(
          agent,
          principal,
          'get',
          `/api/v1/admin/scheduling/menus/effective?deliveryDate=${deliveryDate}&mealPeriod=breakfast`,
        )
      ).body.data.published,
    ).toBe(true);
    const withdrawn = await adminCall(
      agent,
      principal,
      'post',
      `/api/v1/admin/scheduling/menus/${menuId}/withdraw`,
      { version: 2 },
    ).send({ reason: 'Breakfast menu withdrawn' });
    expect(withdrawn.status).toBe(200);
    const menuControlState = await adminCall(
      agent,
      principal,
      'get',
      `/api/v1/admin/scheduling/controls/effective?deliveryDate=${deliveryDate}`,
      { csrf: false },
    );
    const closed = await adminCall(
      agent,
      principal,
      'put',
      '/api/v1/admin/scheduling/controls/global',
      { version: Number(menuControlState.headers.etag.replaceAll('"', '')) },
    ).send({ newOrderAcceptance: false, reason: 'Planned maintenance' });
    expect(closed.status).toBe(200);
    const closure = await adminCall(
      agent,
      principal,
      'post',
      '/api/v1/admin/scheduling/controls/restrictions',
    ).send({ scope: 'delivery_date', deliveryDate, reason: 'Kitchen unavailable' });
    expect(closure.status).toBe(201);
    const controls = await adminCall(
      agent,
      principal,
      'get',
      `/api/v1/admin/scheduling/controls?deliveryDate=${deliveryDate}`,
    );
    expect(controls.body.data).toHaveLength(1);
    const controlId = closure.body.data.id;
    expect(
      (await adminCall(agent, principal, 'get', `/api/v1/admin/scheduling/controls/${controlId}`))
        .body.data.open,
    ).toBe(false);
    const reopened = await adminCall(
      agent,
      principal,
      'patch',
      `/api/v1/admin/scheduling/controls/${controlId}`,
      { version: 0 },
    ).send({ open: true });
    expect(reopened.status).toBe(200);
    const saturday = addBusinessDays(
      deliveryDate,
      (6 - getBusinessWeekday(deliveryDate) + 7) % 7 || 7,
    );
    const weekend = await adminCall(
      agent,
      principal,
      'post',
      '/api/v1/admin/scheduling/controls/weekend-exceptions',
    ).send({ deliveryDate: saturday, mealPeriod: 'lunch' });
    expect(weekend.status).toBe(201);
    const revoked = await adminCall(
      agent,
      principal,
      'patch',
      `/api/v1/admin/scheduling/controls/weekend-exceptions/${weekend.body.data.id}`,
      { version: 0 },
    ).send({ active: false, reason: 'Weekend service cancelled' });
    expect(revoked.status).toBe(200);
  });

  it('serves public status, effective next-day meals, catalog visibility and advisory variant availability without authentication', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T06:30:00.000Z'));
    const actor = new mongoose.Types.ObjectId();
    const { product, variantId } = await makeMealProduct(actor);
    const deliveryDate = getNextBusinessDate(new Date());
    const context = serviceRequest(actor);
    const draft = await adminService.createMenuDraft({
      input: {
        kind: 'date',
        deliveryDate,
        mealPeriod: 'breakfast',
        offerings: [{ productId: String(product._id), variantId, displayOrder: 0 }],
      },
      request: context,
    });
    await adminService.publishMenu({
      id: draft.id,
      expectedVersion: draft.version,
      request: context,
    });
    const repriced = await Product.findById(product._id);
    repriced.variants[0].pricePaise = 8125;
    await repriced.save();
    const app = testApp();
    const status = await request(app).get('/api/v1/scheduling/status').set('If-None-Match', '*');
    expect(status.status).toBe(200);
    expect(status.headers['cache-control']).toBe('no-store');
    expect(status.body.data.timeZone).toBe('Asia/Kolkata');
    expect(status.body.data.targetDeliveryDate).toBe(deliveryDate);
    expect(status.body.data.capacityReserved).toBe(false);
    expect(status.body.data.publicMessages).not.toContain('');

    const menu = await request(app).get('/api/v1/scheduling/menu');
    expect(menu.status, JSON.stringify(menu.body)).toBe(200);
    expect(menu.headers['cache-control']).toBe('no-store');
    expect(menu.body.data.deliveryDate).toBe(deliveryDate);
    const breakfast = menu.body.data.mealPeriods.breakfast;
    expect(breakfast.visible).toBe(true);
    expect(breakfast.offerings).toHaveLength(1);
    expect(breakfast.offerings[0].variant.pricePaise).toBe(8125);
    expect(breakfast.offerings[0].availability.advisory).toBe(true);
    expect(breakfast.offerings[0].availability.capacityReserved).toBe(false);
    expect(JSON.stringify(menu.body)).not.toContain('composition');
    expect(JSON.stringify(menu.body)).not.toContain('createdBy');
    expect(JSON.stringify(menu.body)).not.toContain('internalReason');

    const catalog = await request(app).get('/api/v1/catalog/products?type=meal');
    expect(catalog.status).toBe(200);
    expect(catalog.headers['cache-control']).toBe('no-store');
    expect(catalog.body.data.map((item) => item.id)).toContain(String(product._id));
    expect(catalog.body.data[0].variants[0].orderingAvailability.advisory).toBe(true);
    const detail = await request(app).get(`/api/v1/catalog/products/${product.slug}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.variants[0].orderingAvailability).toBeDefined();

    const availability = await request(app).get(
      `/api/v1/scheduling/availability/${product._id}/${variantId}`,
    );
    expect(availability.status).toBe(200);
    expect(availability.body.data.deliveryDate).toBe(deliveryDate);
    expect(availability.body.data.configuredSlots).toEqual(['morning']);
    expect(availability.body.data.advisory).toBe(true);
    expect(availability.body.data.capacityReserved).toBe(false);

    const unsupportedDate = await request(app).get(
      `/api/v1/scheduling/availability/${product._id}/${variantId}?deliveryDate=2099-01-01`,
    );
    expect(unsupportedDate.status).toBe(400);
    const invalidSlot = await request(app).get(
      `/api/v1/scheduling/availability/${product._id}/${variantId}?slot=morning%2Cnoon`,
    );
    expect(invalidSlot.status).toBe(400);
    const incompatibleSlot = await request(app).get(
      `/api/v1/scheduling/availability/${product._id}/${variantId}?slot=noon`,
    );
    expect(incompatibleSlot.status).toBe(400);
  });

  it('keeps weekend public menu visibility isolated to an exact date and meal-period exception', async () => {
    const actor = new mongoose.Types.ObjectId();
    const deliveryDate = '2026-12-20';
    const breakfast = await makeMealProduct(actor, 'breakfast');
    const lunch = await makeMealProduct(actor, 'lunch');
    await MenuSchedule.create([
      {
        kind: 'date',
        deliveryDate,
        mealPeriod: 'breakfast',
        status: 'published',
        effective: true,
        offerings: [
          { productId: breakfast.product._id, variantId: breakfast.variantId, displayOrder: 0 },
        ],
        publishedAt: new Date(),
        createdBy: actor,
        updatedBy: actor,
      },
      {
        kind: 'date',
        deliveryDate,
        mealPeriod: 'lunch',
        status: 'published',
        effective: true,
        offerings: [{ productId: lunch.product._id, variantId: lunch.variantId, displayOrder: 0 }],
        publishedAt: new Date(),
        createdBy: actor,
        updatedBy: actor,
      },
    ]);
    await SchedulingFence.create({ _id: 'scheduling', version: 1 });
    await OrderingControl.create({
      controlKey: `weekend_exception:${deliveryDate}:lunch`,
      scope: 'weekend_exception',
      deliveryDate,
      mealPeriod: 'lunch',
      open: true,
      active: true,
      createdBy: actor,
      updatedBy: actor,
    });
    const clock = () => businessDateTimeToUtc('2026-12-19', '15:30:00');
    const service = createSchedulingPublicService({
      schedulingService: adminService,
      catalogService: createCatalogPublicService(),
      clock,
    });
    const publicCatalog = createCatalogPublicService({ schedulingService: service });
    const catalogListing = await publicCatalog.listProducts({}, { now: clock() });
    expect(catalogListing.data.map((item) => item.id)).toContain(String(lunch.product._id));
    expect(catalogListing.data.map((item) => item.id)).not.toContain(String(breakfast.product._id));
    await expect(
      publicCatalog.getProduct(breakfast.product.slug, { now: clock() }),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
    expect((await publicCatalog.getProduct(lunch.product.slug, { now: clock() })).id).toBe(
      String(lunch.product._id),
    );
    const app = express();
    app.use('/api/v1/scheduling', createPublicSchedulingRoutes({ service }));
    app.use(errorHandler);
    const response = await request(app).get(`/api/v1/scheduling/menu?deliveryDate=${deliveryDate}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.data.mealPeriods.breakfast.visible).toBe(false);
    expect(response.body.data.mealPeriods.breakfast.offerings).toHaveLength(0);
    expect(response.body.data.mealPeriods.lunch.visible).toBe(true);
    expect(response.body.data.mealPeriods.lunch.offerings).toHaveLength(1);
    expect(response.body.data.mealPeriods.dinner.visible).toBe(false);
    const hiddenAvailability = await request(app).get(
      `/api/v1/scheduling/availability/${breakfast.product._id}/${breakfast.variantId}`,
    );
    expect(hiddenAvailability.status).toBe(404);
  });
});
