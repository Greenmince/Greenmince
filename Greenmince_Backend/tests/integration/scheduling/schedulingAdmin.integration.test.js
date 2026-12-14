import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
import User from '../../../src/models/User.js';
import { createSchedulingAdminService } from '../../../src/modules/scheduling/schedulingAdmin.service.js';
import { createSchedulingPublicService } from '../../../src/modules/scheduling/schedulingPublic.service.js';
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
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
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
