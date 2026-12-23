import mongoose from 'mongoose';
import sharp from 'sharp';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import Category from '../../../src/models/Category.js';
import Ingredient from '../../../src/models/Ingredient.js';
import Product from '../../../src/models/Product.js';
import CatalogHierarchyFence from '../../../src/models/CatalogHierarchyFence.js';
import AuditLog from '../../../src/models/AuditLog.js';
import User from '../../../src/models/User.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import CatalogRequestReceipt from '../../../src/models/CatalogRequestReceipt.js';
import CatalogMedia from '../../../src/models/CatalogMedia.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';
import {
  signAccessToken,
  AUTH_COOKIE,
  createSessionCsrfToken,
} from '../../../src/utils/auth/authTokens.js';
import { USER_ROLE, USER_STATUS } from '../../../src/constants/auth/auth.constants.js';
import {
  fenceCategoryReference,
  fenceIngredientReference,
} from '../../../src/utils/catalog/catalogReferences.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;
const configuration = createEnabledAuthConfiguration();
const mediaRoot = join(tmpdir(), `greenmince-catalog-media-${process.pid}`);
const origin = 'http://localhost:3000';
const testModels = [
  Category,
  Ingredient,
  Product,
  CatalogHierarchyFence,
  AuditLog,
  User,
  AuthSession,
  CatalogRequestReceipt,
  CatalogMedia,
];

function testApp(appConfiguration = configuration) {
  return createApp({
    configuration: {
      ...appConfiguration,
      MEDIA_STORAGE_ROOT: mediaRoot,
      MEDIA_MAX_UPLOAD_BYTES: 5 * 1024 * 1024,
    },
    databaseConnected: () => true,
    startupReady: () => true,
    apiRateLimiter: (_request, _response, next) => next(),
  });
}

async function makePrincipal(role = USER_ROLE.ADMIN) {
  const suffix = new mongoose.Types.ObjectId().toString();
  const user = await User.create({
    name: `${role} tester`,
    email: `${role}-${suffix}@example.test`,
    emailNormalized: `${role}-${suffix}@example.test`,
    emailVerifiedAt: new Date(),
    role,
    status: USER_STATUS.ACTIVE,
    credentialVersion: 0,
    authMethods: { google: { subject: `subject-${suffix}` } },
  });
  const now = new Date();
  const sessionLifetime = role === USER_ROLE.ADMIN ? 24 * 60 * 60 * 1000 : 30 * 24 * 60 * 60 * 1000;
  const absoluteExpiresAt = new Date(now.getTime() + sessionLifetime);
  const session = await AuthSession.create({
    sessionId: Buffer.from(`catalog-session-${suffix}`).toString('base64url').padEnd(43, 'x'),
    userId: user._id,
    context: role === USER_ROLE.ADMIN ? 'admin' : 'customer',
    createdAt: now,
    lastAuthenticatedAt: now,
    absoluteExpiresAt,
    state: 'active',
    credentialVersion: 0,
    csrfVersion: 0,
    purgeAt: absoluteExpiresAt,
  });
  const token = signAccessToken({ user, session, configuration: configuration.auth });
  const csrf = createSessionCsrfToken(session, configuration.auth);
  const cookie =
    role === USER_ROLE.ADMIN ? AUTH_COOKIE.adminAccess.name : AUTH_COOKIE.customerAccess.name;
  return { user, session, token, csrf, cookie };
}

function asAdmin(
  agent,
  principal,
  method,
  path,
  { csrf = true, requestOrigin = origin, version } = {},
) {
  let call = agent[method](path)
    .set('Origin', requestOrigin)
    .set('Cookie', `${principal.cookie}=${principal.token}`);
  if (csrf) call = call.set('X-CSRF-Token', principal.csrf);
  if (version !== undefined) call = call.set('If-Match', `"${version}"`);
  return call;
}

function productDocument({
  category,
  ingredient,
  actor,
  status = 'inactive',
  variantStatus = 'inactive',
}) {
  const isSellable = status === 'active' && variantStatus === 'active';
  return new Product({
    name: `Test product ${new mongoose.Types.ObjectId()}`,
    slug: `test-${new mongoose.Types.ObjectId()}`,
    categoryId: category._id,
    type: 'meal',
    dietaryClassification: 'unknown',
    status,
    createdBy: actor._id,
    updatedBy: actor._id,
    variants: [
      {
        id: 'a2ddf4ef-132c-4b93-95fc-5a599d7ca710',
        name: 'One serving',
        quantity: { amount: '1', unit: 'serving', baseQuantity: 1, baseUnit: 'serving' },
        pricePaise: 10000,
        status: variantStatus,
        composition: isSellable ? [{ ingredientId: ingredient._id, quantityBaseUnits: 1_000 }] : [],
      },
    ],
  });
}

suite('administrator catalog masters on isolated replica set', () => {
  beforeAll(async () => {
    await connectTestDatabase();
  });
  beforeEach(async () => {
    await clearTestDatabase();
    await Promise.all(testModels.map((model) => model.createIndexes()));
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
    await rm(mediaRoot, { recursive: true, force: true });
  });

  it('creates an active visible empty category in one request and returns it publicly', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
      name: 'Empty public category',
      status: 'active',
      customerVisible: true,
    });

    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ status: 'active', customerVisible: true });
    const publicResponse = await request(testApp()).get('/api/v1/catalog/categories');
    expect(publicResponse.status).toBe(200);
    expect(publicResponse.body.data.map(({ slug }) => slug)).toContain('empty-public-category');

    const inactiveParent = await Category.create({
      name: 'Inactive parent',
      slug: 'inactive-parent',
      status: 'inactive',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    await Category.create([
      {
        name: 'Hidden category',
        slug: 'hidden-category',
        status: 'active',
        customerVisible: false,
        createdBy: principal.user._id,
        updatedBy: principal.user._id,
      },
      {
        name: 'Archived category',
        slug: 'archived-category',
        status: 'active',
        archivedAt: new Date(),
        createdBy: principal.user._id,
        updatedBy: principal.user._id,
      },
      {
        name: 'Invalid child path',
        slug: 'invalid-child-path',
        parentId: inactiveParent._id,
        status: 'active',
        createdBy: principal.user._id,
        updatedBy: principal.user._id,
      },
    ]);
    const slugs = (await request(testApp()).get('/api/v1/catalog/categories')).body.data.map(
      ({ slug }) => slug,
    );
    expect(slugs).toContain('empty-public-category');
    expect(slugs).not.toContain('hidden-category');
    expect(slugs).not.toContain('archived-category');
    expect(slugs).not.toContain('inactive-parent');
    expect(slugs).not.toContain('invalid-child-path');
  });

  it('publishes a composed product atomically and replays a matching publication key', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Fresh produce',
      slug: 'fresh-produce',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Carrot',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const agent = request.agent(testApp());
    const intent = {
      name: 'Cut carrot',
      categoryId: String(category._id),
      type: 'prepared_ingredient',
      dietaryClassification: 'vegan',
      allergenInformation: { status: 'declared', items: [] },
      variants: [
        {
          name: '250 g',
          amount: '250',
          unit: 'g',
          pricePaise: 3500,
          composition: [{ ingredientId: String(ingredient._id), amount: '250', unit: 'g' }],
        },
      ],
    };
    const publish = () =>
      asAdmin(agent, principal, 'post', '/api/v1/admin/products/publish')
        .set('Idempotency-Key', 'catalog-publish-cut-carrot-0001')
        .send(intent);
    const first = await publish();
    expect(first.status).toBe(201);
    const replay = await publish();
    expect(first.body.data).toMatchObject({ status: 'active', variants: [{ status: 'active' }] });
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(await Product.countDocuments({ slug: 'cut-carrot' })).toBe(1);
    const receipt = await CatalogRequestReceipt.findOne({
      administratorId: principal.user._id,
      operation: 'catalog.product.publish.create',
    }).lean();
    expect(receipt.resourceId.toString()).toBe(first.body.data.id);
    expect(receipt.outcome.id).toBe(first.body.data.id);
    expect(
      await AuditLog.countDocuments({
        eventName: 'catalog.product.published',
        targetId: first.body.data.id,
      }),
    ).toBe(1);
    const changedIntent = await asAdmin(agent, principal, 'post', '/api/v1/admin/products/publish')
      .set('Idempotency-Key', 'catalog-publish-cut-carrot-0001')
      .send({ ...intent, name: 'Different product' });
    expect(changedIntent.status).toBe(409);
    expect(changedIntent.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('enforces a two-level category tree and serializes competing hierarchy edits', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const rootResponse = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
      name: 'Meals',
      presentationStyle: 'regular',
      featured: true,
    });
    expect(rootResponse.status).toBe(201);
    const root = rootResponse.body.data;
    const activatedRoot = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${root.id}/status`,
      { version: 0 },
    ).send({ status: 'active' });
    expect(activatedRoot.status).toBe(200);

    const childResponse = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
      name: 'Breakfast',
      parentId: root.id,
      presentationStyle: 'kids',
    });
    expect(childResponse.status).toBe(201);
    const child = childResponse.body.data;
    expect(child.parentId).toBe(root.id);
    const activatedChild = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${child.id}/status`,
      { version: 0 },
    ).send({ status: 'active' });
    expect(activatedChild.status).toBe(200);

    const tooDeep = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
      name: 'Early Breakfast',
      parentId: child.id,
    });
    expect(tooDeep.status).toBe(409);
    const selfParent = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${child.id}`,
      { version: 1 },
    ).send({ parentId: child.id });
    expect(selfParent.status).toBe(409);
    const activeChildBlocksParentDeactivation = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${root.id}/status`,
      { version: 1 },
    ).send({ status: 'inactive' });
    expect(activeChildBlocksParentDeactivation.status).toBe(409);

    const otherRootResponse = await asAdmin(
      agent,
      principal,
      'post',
      '/api/v1/admin/categories',
    ).send({
      name: 'Other root',
    });
    const otherRoot = otherRootResponse.body.data;
    const race = await Promise.all([
      asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${root.id}`, {
        version: 1,
      }).send({ parentId: otherRoot.id }),
      asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${otherRoot.id}`, {
        version: 0,
      }).send({ parentId: root.id }),
    ]);
    expect(race.every((response) => response.status === 200)).toBe(false);
    const categories = await Category.find({ archivedAt: null }).lean();
    const parentById = new Map(
      categories.map((category) => [
        String(category._id),
        category.parentId && String(category.parentId),
      ]),
    );
    for (const category of categories) {
      let current = String(category._id);
      const seen = new Set();
      let depth = 0;
      while (current) {
        expect(seen.has(current)).toBe(false);
        seen.add(current);
        depth += 1;
        expect(depth).toBeLessThanOrEqual(2);
        current = parentById.get(current);
      }
    }
  });

  it('supports additive product policy, placements, lifecycle-independent closure, safe visibility and audit', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    async function createActiveCategory(name) {
      const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
        name,
      });
      expect(created.status).toBe(201);
      const activated = await asAdmin(
        agent,
        principal,
        'patch',
        `/api/v1/admin/categories/${created.body.data.id}/status`,
        { version: 0 },
      ).send({ status: 'active' });
      expect(activated.status).toBe(200);
      return activated.body.data;
    }
    const primaryRoot = await createActiveCategory('Prepared foods');
    const primaryChildResponse = await asAdmin(
      agent,
      principal,
      'post',
      '/api/v1/admin/categories',
    ).send({ name: 'Ready salads', parentId: primaryRoot.id });
    expect(primaryChildResponse.status).toBe(201);
    const primaryChild = primaryChildResponse.body.data;
    await asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${primaryChild.id}/status`, {
      version: 0,
    }).send({ status: 'active' });
    const promotion = await createActiveCategory('Kids Zone');
    const ingredientResponse = await asAdmin(
      agent,
      principal,
      'post',
      '/api/v1/admin/ingredients',
    ).send({ name: 'Lettuce', dimension: 'mass' });
    const ingredient = ingredientResponse.body.data;
    await asAdmin(agent, principal, 'patch', `/api/v1/admin/ingredients/${ingredient.id}/status`, {
      version: 0,
    }).send({ status: 'active' });

    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Kids salad',
      categoryId: primaryChild.id,
      promotionalCategoryIds: [promotion.id],
      type: 'ready_to_eat',
      dietaryClassification: 'egg',
      allergenInformation: { status: 'declared', items: [] },
      orderingPolicy: 'regular',
      allowedDeliverySlots: ['noon', 'evening'],
      featured: true,
      merchandisingTags: ['kids', 'seasonal'],
      images: [{ assetId: 'catalog/kids-salad', altText: 'Kids salad', format: 'webp' }],
      variants: [
        {
          name: '150 g',
          amount: '150',
          unit: 'g',
          pricePaise: 15000,
          composition: [{ ingredientId: ingredient.id, amount: '100', unit: 'g' }],
        },
      ],
    });
    expect(created.status).toBe(201);
    const productId = created.body.data.id;
    const variantId = created.body.data.variants[0].id;
    expect(created.body.data).toMatchObject({
      orderingPolicy: 'regular',
      allowedDeliverySlots: ['noon', 'evening'],
      dietaryClassification: 'egg',
      promotionalCategoryIds: [promotion.id],
      featured: true,
    });
    const variantActivated = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/variants/${variantId}/status`,
      { version: 0 },
    ).send({ status: 'active' });
    expect(variantActivated.status).toBe(200);
    const productActivated = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/status`,
      { version: 1 },
    ).send({ status: 'active' });
    expect(productActivated.status).toBe(200);

    const promoClosure = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${promotion.id}`,
      { version: 1 },
    ).send({ orderAcceptanceEnabled: false, orderClosureReason: 'Staffing limit' });
    expect(promoClosure.status).toBe(200);
    const publicViaPromo = await request(testApp()).get(
      `/api/v1/catalog/products?category=${promotion.slug}`,
    );
    expect(publicViaPromo.status).toBe(200);
    expect(publicViaPromo.body.data).toHaveLength(1);
    expect(publicViaPromo.body.data[0]).toMatchObject({
      category: { id: primaryChild.id },
      primaryCategory: { id: primaryChild.id },
      catalogAvailability: 'available',
    });
    expect(publicViaPromo.body.data[0].promotionalCategories[0].catalogAvailability).toBe(
      'temporarily_unavailable',
    );
    expect(JSON.stringify(publicViaPromo.body)).not.toContain('Staffing limit');

    const primaryClosure = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${primaryRoot.id}`,
      { version: 1 },
    ).send({
      customerVisible: false,
      orderAcceptanceEnabled: false,
      orderClosureReason: 'Kitchen maintenance',
    });
    expect(primaryClosure.status).toBe(200);
    const stillVisibleViaPromo = await request(testApp()).get(
      `/api/v1/catalog/products/${created.body.data.slug}`,
    );
    expect(stillVisibleViaPromo.status).toBe(200);
    expect(stillVisibleViaPromo.body.data.primaryCategory).toBeNull();
    expect(stillVisibleViaPromo.body.data).toMatchObject({
      category: { id: promotion.id },
      catalogAvailability: 'temporarily_unavailable',
    });
    expect(JSON.stringify(stillVisibleViaPromo.body)).not.toContain('Kitchen maintenance');
    expect(await AuditLog.countDocuments({ eventName: 'catalog.category.ordering_updated' })).toBe(
      2,
    );

    const badPolicy = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}`,
      { version: 2 },
    ).send({ orderingPolicy: 'breakfast', allowedDeliverySlots: ['noon'] });
    expect(badPolicy.status).toBe(400);
    const cannotActivateUnclassified = await asAdmin(
      agent,
      principal,
      'post',
      '/api/v1/admin/products',
    ).send({
      name: 'Unclassified draft',
      categoryId: primaryChild.id,
      type: 'prepared_ingredient',
      variants: [
        {
          name: 'Pack',
          amount: '250',
          unit: 'g',
          pricePaise: 1000,
          composition: [{ ingredientId: ingredient.id, amount: '100', unit: 'g' }],
        },
      ],
    });
    const unknownActivation = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${cannotActivateUnclassified.body.data.id}/status`,
      { version: 0 },
    ).send({ status: 'active' });
    expect(unknownActivation.status).toBe(409);
    expect(unknownActivation.body.code).toBe('DIETARY_CLASSIFICATION_REQUIRED');
  });

  it('implements all category endpoints with inactive creation, versions, filtering and soft archive', async () => {
    const principal = await makePrincipal();
    const app = testApp();
    const agent = request.agent(app);

    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
      name: 'Breakfast',
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: 'Breakfast', status: 'inactive', version: 0 });
    expect(created.body.data.createdBy).toBe(String(principal.user._id));
    expect(created.headers.etag).toBe('"0"');
    const creationAudit = await AuditLog.findOne({ eventName: 'catalog.category.created' }).lean();
    expect(String(creationAudit.actorId)).toBe(String(principal.user._id));
    expect(creationAudit).toMatchObject({
      targetType: 'category',
      targetId: created.body.data.id,
      result: 'success',
      metadata: {
        context: 'admin',
        changedFields: [
          'name',
          'parentId',
          'description',
          'image',
          'displayOrder',
          'presentationStyle',
          'featured',
          'promotionalLabel',
          'customerVisible',
          'orderAcceptanceEnabled',
          'status',
        ],
      },
    });
    const id = created.body.data.id;

    const list = await asAdmin(
      agent,
      principal,
      'get',
      '/api/v1/admin/categories?page=1&limit=20&sort=name',
    );
    expect(list.status).toBe(200);
    expect(list.body.pagination).toMatchObject({ page: 1, limit: 20, totalItems: 1 });
    expect(list.body.data[0].slug).toBe('breakfast');
    const detail = await asAdmin(agent, principal, 'get', `/api/v1/admin/categories/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.headers.etag).toBe('"0"');

    const missingPrecondition = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${id}`,
    ).send({ description: 'fresh' });
    expect(missingPrecondition.status).toBe(428);
    const update = await asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${id}`, {
      version: 0,
    }).send({ name: 'Morning meals', description: 'Cooked breakfasts' });
    expect(update.status).toBe(200);
    expect(update.body.data).toMatchObject({
      name: 'Morning meals',
      slug: 'breakfast',
      version: 1,
    });
    const stale = await asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${id}`, {
      version: 0,
    }).send({ description: 'stale' });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('CATALOG_CONFLICT');

    const activate = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${id}/status`,
      { version: 1 },
    ).send({ status: 'active' });
    expect(activate.status).toBe(200);
    const deactivate = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${id}/status`,
      { version: 2 },
    ).send({ status: 'inactive' });
    expect(deactivate.status).toBe(200);
    const archived = await asAdmin(agent, principal, 'delete', `/api/v1/admin/categories/${id}`, {
      version: 3,
    });
    expect(archived.status).toBe(204);
    expect(archived.text).toBe('');
    expect(
      (await asAdmin(agent, principal, 'get', '/api/v1/admin/categories')).body.pagination
        .totalItems,
    ).toBe(0);
    expect(
      (await asAdmin(agent, principal, 'get', '/api/v1/admin/categories?includeArchived=true')).body
        .pagination.totalItems,
    ).toBe(1);
    expect(
      (await asAdmin(agent, principal, 'get', `/api/v1/admin/categories/${id}`)).body.data
        .archivedAt,
    ).toBeTruthy();
    expect(
      (
        await asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${id}`, {
          version: 4,
        }).send({ description: 'no' })
      ).body.code,
    ).toBe('RESOURCE_ARCHIVED');
    const reusedName = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
      name: 'Breakfast',
    });
    expect(reusedName.status).toBe(201);
    expect(reusedName.body.data.slug).toBe('breakfast-2');
  });

  it('implements all ingredient endpoints and derives canonical units server-side', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/ingredients').send({
      name: 'Ladies finger',
      dimension: 'mass',
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      status: 'inactive',
      dimension: 'mass',
      baseUnit: 'mg',
      version: 0,
    });
    expect(created.body.data).not.toHaveProperty('hasBeenReferenced');
    const id = created.body.data.id;

    expect(
      (await asAdmin(agent, principal, 'get', '/api/v1/admin/ingredients?search=ladies')).body.data,
    ).toHaveLength(1);
    expect((await asAdmin(agent, principal, 'get', `/api/v1/admin/ingredients/${id}`)).status).toBe(
      200,
    );
    const update = await asAdmin(agent, principal, 'patch', `/api/v1/admin/ingredients/${id}`, {
      version: 0,
    }).send({ name: 'Okra', description: 'Fresh vegetable' });
    expect(update.body.data).toMatchObject({ name: 'Okra', normalizedName: 'okra', version: 1 });
    expect(
      (
        await asAdmin(agent, principal, 'patch', `/api/v1/admin/ingredients/${id}/status`, {
          version: 1,
        }).send({ status: 'active' })
      ).status,
    ).toBe(200);
    expect(
      (
        await asAdmin(agent, principal, 'patch', `/api/v1/admin/ingredients/${id}/status`, {
          version: 2,
        }).send({ status: 'inactive' })
      ).status,
    ).toBe(200);
    expect(
      (await asAdmin(agent, principal, 'delete', `/api/v1/admin/ingredients/${id}`, { version: 3 }))
        .status,
    ).toBe(204);
    expect(
      (await asAdmin(agent, principal, 'get', '/api/v1/admin/ingredients?includeArchived=true'))
        .body.pagination.totalItems,
    ).toBe(1);
  });

  it('rejects duplicate normalized names, unknown fields, NoSQL query keys and malformed version headers', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
      name: 'Cut Vegetables',
    });
    expect(created.status).toBe(201);
    const duplicateName = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
      name: '  CUT   VEGETABLES ',
    });
    expect(duplicateName.status).toBe(409);
    expect(duplicateName.body.code).toBe('DUPLICATE_RESOURCE');
    const massAssignment = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send(
      { name: 'Dinner', status: 'active', createdBy: String(principal.user._id) },
    );
    expect(massAssignment.status).toBe(400);
    const injection = await asAdmin(
      agent,
      principal,
      'get',
      '/api/v1/admin/categories?%24where=true',
    );
    expect(injection.status).toBe(400);
    const malformed = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${created.body.data.id}`,
    ).set('If-Match', 'W/"0"');
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe('INVALID_PRECONDITION');
    expect(
      (await asAdmin(agent, principal, 'get', '/api/v1/admin/categories/not-an-id')).status,
    ).toBe(400);
  });

  it('prevents category and ingredient lifecycle changes that conflict with persisted product references', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Lunch',
      slug: 'lunch',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
      status: 'active',
    });
    const ingredient = await Ingredient.create({
      name: 'Onion',
      dimension: 'mass',
      baseUnit: 'mg',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
      status: 'active',
    });
    await productDocument({
      category,
      ingredient,
      actor: principal.user,
      status: 'active',
      variantStatus: 'active',
    }).save();
    const agent = request.agent(testApp());

    const categoryDeactivate = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/categories/${category.id}/status`,
      { version: 0 },
    ).send({ status: 'inactive' });
    expect(categoryDeactivate.status).toBe(409);
    expect(categoryDeactivate.body.code).toBe('CATEGORY_IN_USE');
    const categoryArchive = await asAdmin(
      agent,
      principal,
      'delete',
      `/api/v1/admin/categories/${category.id}`,
      { version: 0 },
    );
    expect(categoryArchive.status).toBe(409);

    const ingredientDeactivate = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/ingredients/${ingredient.id}/status`,
      { version: 0 },
    ).send({ status: 'inactive' });
    expect(ingredientDeactivate.status).toBe(409);
    expect(ingredientDeactivate.body.code).toBe('INGREDIENT_IN_USE');
    const ingredientArchive = await asAdmin(
      agent,
      principal,
      'delete',
      `/api/v1/admin/ingredients/${ingredient.id}`,
      { version: 0 },
    );
    expect(ingredientArchive.status).toBe(409);
  });

  it('correlates ingredient status and archive predicates to the same embedded variant', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Prepared Fruit',
      slug: 'prepared-fruit',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const referenced = await Ingredient.create({
      name: 'Pineapple',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const unrelated = await Ingredient.create({
      name: 'Papaya',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const product = productDocument({
      category,
      ingredient: unrelated,
      actor: principal.user,
      status: 'active',
      variantStatus: 'active',
    });
    product.variants.unshift({
      id: 'a2ddf4ef-132c-4b93-95fc-5a599d7ca711',
      name: 'Archived variant',
      quantity: { amount: '1', unit: 'serving', baseQuantity: 1, baseUnit: 'serving' },
      pricePaise: 10000,
      status: 'inactive',
      archivedAt: new Date(),
      composition: [{ ingredientId: referenced._id, quantityBaseUnits: 1000 }],
    });
    await product.save();

    const agent = request.agent(testApp());
    const deactivated = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/ingredients/${referenced.id}/status`,
      { version: 0 },
    ).send({ status: 'inactive' });
    expect(deactivated.status).toBe(200);
    const archived = await asAdmin(
      agent,
      principal,
      'delete',
      `/api/v1/admin/ingredients/${referenced.id}`,
      { version: 1 },
    );
    expect(archived.status).toBe(204);
  });

  it('retains ingredient dimension immutability after a composition reference is recorded', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Cut Fruits',
      slug: 'cut-fruits',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Mango',
      dimension: 'mass',
      baseUnit: 'mg',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    await productDocument({ category, ingredient, actor: principal.user }).save();
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() => fenceIngredientReference(ingredient._id, session));
    } finally {
      await session.endSession();
    }

    const loaded = await Ingredient.findById(ingredient._id).select('+hasBeenReferenced');
    expect(loaded.hasBeenReferenced).toBe(true);
    loaded.dimension = 'volume';
    loaded.baseUnit = 'uL';
    await expect(loaded.save()).rejects.toThrow(/immutable/u);
    await expect(
      Ingredient.findOneAndUpdate(
        { _id: ingredient._id },
        { $set: { dimension: 'volume', baseUnit: 'uL' } },
      ),
    ).rejects.toThrow(/immutable/u);
    await expect(
      Ingredient.findOneAndUpdate({ _id: ingredient._id }, { $set: { hasBeenReferenced: false } }),
    ).rejects.toThrow(/immutable/u);
  });

  it('rolls back a catalog write when transactional audit persistence fails', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const spy = vi
      .spyOn(AuditLog, 'create')
      .mockRejectedValueOnce(new Error('synthetic audit failure'));
    try {
      const response = await asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
        name: 'Rollback me',
      });
      expect(response.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(await Category.countDocuments({ name: 'Rollback me' })).toBe(0);
    expect(await AuditLog.countDocuments({ eventName: 'catalog.category.created' })).toBe(0);
  });

  it('serializes concurrent duplicate creates and same-version updates', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const duplicateResults = await Promise.all([
      asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({ name: 'Curry Mix' }),
      asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({ name: 'Curry Mix' }),
    ]);
    expect(duplicateResults.map((result) => result.status).sort()).toEqual([201, 409]);
    const resource = duplicateResults.find((result) => result.status === 201).body.data;
    const edits = await Promise.all([
      asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${resource.id}`, {
        version: 0,
      }).send({ description: 'first' }),
      asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${resource.id}`, {
        version: 0,
      }).send({ description: 'second' }),
    ]);
    expect(edits.map((result) => result.status).sort()).toEqual([200, 409]);

    const slugCollision = await Promise.all([
      asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
        name: 'Vegetable Curry',
      }),
      asAdmin(agent, principal, 'post', '/api/v1/admin/categories').send({
        name: 'Vegetable-Curry',
      }),
    ]);
    expect(slugCollision.map((result) => result.status).sort()).toEqual([201, 201]);
    expect(new Set(slugCollision.map((result) => result.body.data.slug)).size).toBe(2);
  });

  it('serializes category deactivation against a concurrent sellable product reference', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Dinner',
      slug: 'dinner',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Rice',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const session = await mongoose.startSession();
    const writer = session.withTransaction(async () => {
      await fenceCategoryReference(category._id, session, { requireActive: true });
      await fenceIngredientReference(ingredient._id, session, { requireActive: true });
      await productDocument({
        category,
        ingredient,
        actor: principal.user,
        status: 'active',
        variantStatus: 'active',
      }).save({ session });
    });
    const deactivation = asAdmin(
      request.agent(testApp()),
      principal,
      'patch',
      `/api/v1/admin/categories/${category.id}/status`,
      { version: 0 },
    ).send({ status: 'inactive' });
    const [writerResult, deactivationResult] = await Promise.allSettled([writer, deactivation]);
    await session.endSession();

    const finalCategory = await Category.findById(category._id);
    const activeProductCount = await Product.countDocuments({
      categoryId: category._id,
      status: 'active',
      archivedAt: null,
    });
    expect(writerResult.status === 'fulfilled' || deactivationResult.status === 'fulfilled').toBe(
      true,
    );
    if (activeProductCount > 0) expect(finalCategory.status).toBe('active');
    else expect(finalCategory.status).toBe('inactive');
    expect(
      activeProductCount + (finalCategory.status === 'inactive' ? 1 : 0),
    ).toBeGreaterThanOrEqual(1);
  });

  it('serializes ingredient deactivation against a concurrent sellable composition reference', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Breakfast',
      slug: 'breakfast',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Egg',
      dimension: 'count',
      baseUnit: 'each',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const session = await mongoose.startSession();
    const writer = session.withTransaction(async () => {
      await fenceCategoryReference(category._id, session, { requireActive: true });
      await fenceIngredientReference(ingredient._id, session, { requireActive: true });
      await productDocument({
        category,
        ingredient,
        actor: principal.user,
        status: 'active',
        variantStatus: 'active',
      }).save({ session });
    });
    const deactivation = asAdmin(
      request.agent(testApp()),
      principal,
      'patch',
      `/api/v1/admin/ingredients/${ingredient.id}/status`,
      { version: 0 },
    ).send({ status: 'inactive' });
    const [writerResult, deactivationResult] = await Promise.allSettled([writer, deactivation]);
    await session.endSession();

    const finalIngredient = await Ingredient.findById(ingredient._id);
    const activeReference = await Product.exists({
      status: 'active',
      archivedAt: null,
      variants: {
        $elemMatch: {
          status: 'active',
          archivedAt: null,
          composition: { $elemMatch: { ingredientId: ingredient._id } },
        },
      },
    });
    expect(writerResult.status === 'fulfilled' || deactivationResult.status === 'fulfilled').toBe(
      true,
    );
    if (activeReference) expect(finalIngredient.status).toBe('active');
    else expect(finalIngredient.status).toBe('inactive');
  });

  it('requires admin auth, trusted origin and CSRF, keeps routes unavailable when auth is disabled, and allows If-Match preflight', async () => {
    const app = testApp();
    const unauthenticated = await request(app).get('/api/v1/admin/categories');
    expect(unauthenticated.status).toBe(401);

    const customer = await makePrincipal(USER_ROLE.CUSTOMER);
    expect(
      (await asAdmin(request.agent(app), customer, 'get', '/api/v1/admin/categories')).status,
    ).toBe(401);

    const admin = await makePrincipal();
    const agent = request.agent(app);
    const missingCsrf = await asAdmin(agent, admin, 'post', '/api/v1/admin/categories', {
      csrf: false,
    }).send({ name: 'No CSRF' });
    expect(missingCsrf.status).toBe(403);
    const badOrigin = await asAdmin(agent, admin, 'post', '/api/v1/admin/categories', {
      requestOrigin: 'https://attacker.example',
    }).send({ name: 'Bad origin' });
    expect(badOrigin.status).toBe(403);

    const preflight = await request(app)
      .options('/api/v1/admin/categories/64a000000000000000000001')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'PATCH')
      .set('Access-Control-Request-Headers', 'if-match,x-csrf-token');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-headers'].toLowerCase()).toContain('if-match');

    const disabled = testApp({ ...configuration, AUTH_ENABLED: false, auth: { enabled: false } });
    expect(
      (await request(disabled).post('/api/v1/admin/categories').send({ name: 'Unavailable' }))
        .status,
    ).toBe(404);
  });

  it('persists reference fences for product writers to serialize against master lifecycle updates', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Breakfast',
      slug: 'breakfast',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Oats',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await fenceCategoryReference(category._id, session, { requireActive: true });
        await fenceIngredientReference(ingredient._id, session, { requireActive: true });
        await productDocument({
          category,
          ingredient,
          actor: principal.user,
          status: 'active',
          variantStatus: 'active',
        }).save({ session });
      });
    } finally {
      await session.endSession();
    }
    const currentCategory = await Category.findById(category._id).select('+referenceFence');
    const currentIngredient = await Ingredient.findById(ingredient._id).select(
      '+referenceFence +hasBeenReferenced',
    );
    expect(currentCategory.referenceFence).toBe(1);
    expect(currentIngredient.referenceFence).toBe(1);
    expect(currentIngredient.hasBeenReferenced).toBe(true);
  });

  it('creates and activates products and variants, fences composition references, and exposes only eligible public data', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const categoryResponse = await asAdmin(
      agent,
      principal,
      'post',
      '/api/v1/admin/categories',
    ).send({ name: 'Fresh meals' });
    const category = categoryResponse.body.data;
    const ingredientResponse = await asAdmin(
      agent,
      principal,
      'post',
      '/api/v1/admin/ingredients',
    ).send({ name: 'Rice', dimension: 'mass' });
    const ingredient = ingredientResponse.body.data;
    expect(
      (
        await asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${category.id}/status`, {
          version: 0,
        }).send({ status: 'active' })
      ).status,
    ).toBe(200);
    expect(
      (
        await asAdmin(
          agent,
          principal,
          'patch',
          `/api/v1/admin/ingredients/${ingredient.id}/status`,
          { version: 0 },
        ).send({ status: 'active' })
      ).status,
    ).toBe(200);

    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Rice bowl',
      categoryId: category.id,
      type: 'prepared_ingredient',
      dietaryClassification: 'vegetarian',
      allergenInformation: { status: 'declared', items: [] },
      variants: [
        {
          name: 'One serving',
          amount: '1',
          unit: 'serving',
          pricePaise: 12500,
          composition: [{ ingredientId: ingredient.id, amount: '80', unit: 'g' }],
        },
      ],
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      status: 'inactive',
      version: 0,
      type: 'prepared_ingredient',
    });
    expect(created.body.data.variants[0]).toMatchObject({
      status: 'inactive',
      quantity: { amount: '1', unit: 'serving' },
      pricePaise: 12500,
    });
    const productId = created.body.data.id;
    const variantId = created.body.data.variants[0].id;
    expect((await AuditLog.findOne({ eventName: 'catalog.product.created' }).lean()).targetId).toBe(
      productId,
    );
    const duplicateProduct = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send(
      {
        name: ' RICE bowl ',
        categoryId: category.id,
        type: 'prepared_ingredient',
      },
    );
    expect(duplicateProduct.status).toBe(409);

    const activatedVariant = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/variants/${variantId}/status`,
      { version: 0 },
    ).send({ status: 'active' });
    expect(activatedVariant.status).toBe(200);
    expect(activatedVariant.headers.etag).toBe('"1"');
    const activated = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/status`,
      { version: 1 },
    ).send({ status: 'active' });
    expect(activated.status).toBe(200);
    expect(activated.headers.etag).toBe('"2"');
    const marker = await Ingredient.findById(ingredient.id).select('+hasBeenReferenced');
    expect(marker.hasBeenReferenced).toBe(true);
    const variantAudit = await AuditLog.findOne({
      eventName: 'catalog.product_variant.activated',
    }).lean();
    expect(variantAudit.targetId).toBe(`${productId}_${variantId}`);

    const publicCategory = await request(testApp()).get('/api/v1/catalog/categories');
    expect(publicCategory.status).toBe(200);
    expect(publicCategory.body.data.map((item) => item.id)).toContain(category.id);
    const publicList = await request(testApp()).get('/api/v1/catalog/products?page=1&limit=20');
    expect(publicList.status).toBe(200);
    expect(publicList.body.pagination).toMatchObject({ totalItems: 1, totalPages: 1 });
    const publicProduct = publicList.body.data[0];
    expect(publicProduct).toMatchObject({
      id: productId,
      category: { id: category.id },
      type: 'prepared_ingredient',
    });
    expect(publicProduct.variants[0]).toMatchObject({ id: variantId, pricePaise: 12500 });
    expect(JSON.stringify(publicProduct)).not.toMatch(
      /composition|ingredientId|sku|createdBy|updatedBy|version|referenceFence|hasBeenReferenced/u,
    );
    const detail = await request(testApp()).get(`/api/v1/catalog/products/${publicProduct.slug}`);
    expect(detail.status).toBe(200);
    const adminList = await asAdmin(
      agent,
      principal,
      'get',
      '/api/v1/admin/products?type=prepared_ingredient&search=Rice',
    );
    expect(adminList.status).toBe(200);
    expect(adminList.body.pagination.totalItems).toBe(1);
    expect(adminList.body.data[0].variants[0]).not.toHaveProperty('composition');
    const adminDetail = await asAdmin(
      agent,
      principal,
      'get',
      `/api/v1/admin/products/${productId}`,
    );
    expect(adminDetail.headers.etag).toBe('"2"');
    expect(adminDetail.headers['cache-control']).toContain('no-store');
    expect(adminDetail.headers.pragma).toBe('no-cache');
    expect(adminDetail.body.data.variants[0].composition[0]).toMatchObject({
      quantityBaseUnits: 80_000,
      ingredientId: ingredient.id,
    });
    expect((await request(testApp()).get('/api/v1/admin/products')).status).toBe(401);
    expect(
      (
        await asAdmin(agent, principal, 'patch', `/api/v1/admin/products/${productId}`).send({
          description: 'missing precondition',
        })
      ).status,
    ).toBe(428);

    const disabledApp = testApp({
      ...configuration,
      AUTH_ENABLED: false,
      auth: { enabled: false },
    });
    expect((await request(disabledApp).get('/api/v1/catalog/categories')).status).toBe(200);
    expect((await request(disabledApp).post('/api/v1/admin/products')).status).toBe(404);

    const retiredCategoryResponse = await asAdmin(
      agent,
      principal,
      'post',
      '/api/v1/admin/categories',
    ).send({ name: 'Retired category' });
    const retiredCategory = retiredCategoryResponse.body.data;
    const retired = await asAdmin(
      agent,
      principal,
      'delete',
      `/api/v1/admin/categories/${retiredCategory.id}`,
      { version: 0 },
    );
    expect(retired.status).toBe(204);
    const rejectedRetiredCategory = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}`,
      { version: 2 },
    ).send({ categoryId: retiredCategory.id });
    expect(rejectedRetiredCategory.status).toBe(409);
    const replacementCategoryResponse = await asAdmin(
      agent,
      principal,
      'post',
      '/api/v1/admin/categories',
    ).send({ name: 'Cooked Meals' });
    const replacementCategory = replacementCategoryResponse.body.data;
    expect(
      (
        await asAdmin(
          agent,
          principal,
          'patch',
          `/api/v1/admin/categories/${replacementCategory.id}/status`,
          { version: 0 },
        ).send({ status: 'active' })
      ).status,
    ).toBe(200);
    const updated = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}`,
      { version: 2 },
    ).send({ shortDescription: 'A cooked rice bowl', categoryId: replacementCategory.id });
    expect(updated.status).toBe(200);
    expect(updated.body.data.categoryId).toBe(replacementCategory.id);
    const duplicateComposition = await asAdmin(
      agent,
      principal,
      'post',
      `/api/v1/admin/products/${productId}/variants`,
      { version: 3 },
    ).send({
      name: 'Duplicate composition',
      amount: '1',
      unit: 'serving',
      pricePaise: 1000,
      composition: [
        { ingredientId: ingredient.id, amount: '10', unit: 'g' },
        { ingredientId: ingredient.id, amount: '5', unit: 'g' },
      ],
    });
    expect(duplicateComposition.status).toBe(400);
    const incompatibleDimension = await asAdmin(
      agent,
      principal,
      'post',
      `/api/v1/admin/products/${productId}/variants`,
      { version: 3 },
    ).send({
      name: 'Incompatible dimension',
      amount: '1',
      unit: 'serving',
      pricePaise: 1000,
      composition: [{ ingredientId: ingredient.id, amount: '10', unit: 'ml' }],
    });
    expect(incompatibleDimension.status).toBe(400);
    const secondVariant = await asAdmin(
      agent,
      principal,
      'post',
      `/api/v1/admin/products/${productId}/variants`,
      { version: 3 },
    ).send({
      name: 'Two servings',
      sku: 'RICE-2',
      amount: '2',
      unit: 'serving',
      pricePaise: 22000,
      composition: [{ ingredientId: ingredient.id, amount: '160', unit: 'g' }],
    });
    expect(secondVariant.status).toBe(201);
    const secondVariantId = secondVariant.body.data.variants[1].id;
    expect(secondVariant.body.data.variants[1].sku).toBe('RICE-2');
    const duplicateSku = await asAdmin(
      agent,
      principal,
      'post',
      `/api/v1/admin/products/${productId}/variants`,
      { version: 4 },
    ).send({
      name: 'Duplicate SKU',
      sku: 'RICE-2',
      amount: '1',
      unit: 'serving',
      pricePaise: 1000,
    });
    expect(duplicateSku.status).toBe(409);
    const fractionalServing = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/variants/${secondVariantId}`,
      { version: 4 },
    ).send({ amount: '2.5' });
    expect(fractionalServing.status).toBe(400);
    const changedVariant = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/variants/${secondVariantId}`,
      { version: 4 },
    ).send({ pricePaise: 22500, amount: '3' });
    expect(changedVariant.status).toBe(200);
    expect(changedVariant.body.data.variants[1]).toMatchObject({
      pricePaise: 22500,
      quantity: { amount: '3', unit: 'serving' },
    });
    const archivedDraft = await asAdmin(
      agent,
      principal,
      'delete',
      `/api/v1/admin/products/${productId}/variants/${secondVariantId}`,
      { version: 5 },
    );
    expect(archivedDraft.status).toBe(204);
    const deactivatedProduct = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/status`,
      { version: 6 },
    ).send({ status: 'inactive' });
    expect(deactivatedProduct.status).toBe(200);
    const changedType = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}`,
      { version: 7 },
    ).send({ type: 'ingredient_kit' });
    expect(changedType.body.data.type).toBe('ingredient_kit');
    const deactivatedVariant = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/variants/${variantId}/status`,
      { version: 8 },
    ).send({ status: 'inactive' });
    expect(deactivatedVariant.status).toBe(200);
    const reactivatedVariant = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/variants/${variantId}/status`,
      { version: 9 },
    ).send({ status: 'active' });
    expect(reactivatedVariant.status).toBe(200);
    const reactivatedProduct = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/status`,
      { version: 10 },
    ).send({ status: 'active' });
    expect(reactivatedProduct.status).toBe(200);
    const archivedProduct = await asAdmin(
      agent,
      principal,
      'delete',
      `/api/v1/admin/products/${productId}`,
      { version: 11 },
    );
    expect(archivedProduct.status).toBe(204);
    const archivedState = await Product.findById(productId).lean();
    const editArchived = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}`,
      { version: archivedState.__v },
    ).send({ name: 'Must remain archived' });
    expect(editArchived.status).toBe(409);
    expect(editArchived.body.code).toBe('RESOURCE_ARCHIVED');
    expect((await Product.findById(productId).lean()).name).toBe(archivedState.name);
    expect(
      (await request(testApp()).get(`/api/v1/catalog/products/${publicProduct.slug}`)).status,
    ).toBe(404);
    expect(
      (await request(testApp()).get('/api/v1/catalog/products')).body.pagination.totalItems,
    ).toBe(0);
  });

  it('rolls back product creation and reference usage markers when audit append fails', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Quick meals',
      slug: 'quick-meals',
      status: 'inactive',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Coconut',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'inactive',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const agent = request.agent(testApp());
    const spy = vi
      .spyOn(AuditLog, 'create')
      .mockRejectedValueOnce(new Error('synthetic product audit failure'));
    try {
      const response = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
        name: 'Coconut mix',
        categoryId: String(category._id),
        type: 'ingredient_kit',
        variants: [
          {
            name: 'Small',
            amount: '100',
            unit: 'g',
            pricePaise: 1000,
            composition: [{ ingredientId: String(ingredient._id), amount: '20', unit: 'g' }],
          },
        ],
      });
      expect(response.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(await Product.countDocuments({ name: 'Coconut mix' })).toBe(0);
    const unchanged = await Ingredient.findById(ingredient._id).select(
      '+hasBeenReferenced +referenceFence',
    );
    expect(unchanged.hasBeenReferenced).toBe(false);
    expect(unchanged.referenceFence).toBe(0);

    const draftResponse = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Audit rollback draft',
      categoryId: String(category._id),
      type: 'ingredient_kit',
    });
    expect(draftResponse.status).toBe(201);
    const productId = draftResponse.body.data.id;
    const variantAuditFailure = vi
      .spyOn(AuditLog, 'create')
      .mockRejectedValueOnce(new Error('synthetic variant audit failure'));
    try {
      const response = await asAdmin(
        agent,
        principal,
        'post',
        `/api/v1/admin/products/${productId}/variants`,
        { version: 0 },
      ).send({
        name: 'Pending variant',
        amount: '100',
        unit: 'g',
        pricePaise: 500,
        composition: [{ ingredientId: String(ingredient._id), amount: '20', unit: 'g' }],
      });
      expect(response.status).toBe(500);
    } finally {
      variantAuditFailure.mockRestore();
    }
    const unchangedProduct = await Product.findById(productId);
    expect(unchangedProduct.__v).toBe(0);
    expect(unchangedProduct.variants).toHaveLength(0);
    const unchangedIngredient = await Ingredient.findById(ingredient._id).select(
      '+hasBeenReferenced +referenceFence',
    );
    expect(unchangedIngredient.hasBeenReferenced).toBe(false);
    expect(unchangedIngredient.referenceFence).toBe(0);
  });

  it('serializes concurrent product edits that use the same parent version', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Drafts',
      slug: 'drafts',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const agent = request.agent(testApp());
    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Versioned draft',
      categoryId: String(category._id),
      type: 'meal',
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const results = await Promise.all([
      asAdmin(agent, principal, 'patch', `/api/v1/admin/products/${id}`, { version: 0 }).send({
        shortDescription: 'First writer',
      }),
      asAdmin(agent, principal, 'patch', `/api/v1/admin/products/${id}`, { version: 0 }).send({
        shortDescription: 'Second writer',
      }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const saved = await Product.findById(id);
    expect(saved.__v).toBe(1);
    expect(
      await AuditLog.countDocuments({ eventName: 'catalog.product.updated', targetId: id }),
    ).toBe(1);
  });

  it('prevents ingredient deactivation from racing product activation into an invalid sellable state', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const category = await Category.create({
      name: 'Activation race',
      slug: 'activation-race',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Activation ingredient',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Activation race meal',
      categoryId: String(category._id),
      type: 'meal',
      dietaryClassification: 'non_vegetarian',
      variants: [
        {
          name: 'Serving',
          amount: '1',
          unit: 'serving',
          pricePaise: 100,
          composition: [{ ingredientId: String(ingredient._id), amount: '10', unit: 'g' }],
        },
      ],
    });
    const productId = created.body.data.id;
    const variantId = created.body.data.variants[0].id;
    expect(created.status).toBe(201);
    expect(
      (
        await asAdmin(
          agent,
          principal,
          'patch',
          `/api/v1/admin/products/${productId}/variants/${variantId}/status`,
          { version: 0 },
        ).send({ status: 'active' })
      ).status,
    ).toBe(200);
    const [activation, deactivation] = await Promise.all([
      asAdmin(agent, principal, 'patch', `/api/v1/admin/products/${productId}/status`, {
        version: 1,
      }).send({ status: 'active' }),
      asAdmin(agent, principal, 'patch', `/api/v1/admin/ingredients/${ingredient._id}/status`, {
        version: 0,
      }).send({ status: 'inactive' }),
    ]);
    expect([activation.status, deactivation.status].sort()).toEqual([200, 409]);
    const [savedProduct, savedIngredient] = await Promise.all([
      Product.findById(productId),
      Ingredient.findById(ingredient._id),
    ]);
    expect(
      !(
        savedProduct.status === 'active' &&
        savedIngredient.status !== 'active' &&
        savedProduct.variants.some(
          (variant) =>
            variant.status === 'active' &&
            variant.composition.some((row) => String(row.ingredientId) === String(ingredient._id)),
        )
      ),
    ).toBe(true);
  });

  it('prevents ingredient deactivation from racing variant activation on an active product', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const category = await Category.create({
      name: 'Variant race',
      slug: 'variant-race',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredients = await Ingredient.create([
      {
        name: 'Stable ingredient',
        dimension: 'mass',
        baseUnit: 'mg',
        status: 'active',
        createdBy: principal.user._id,
        updatedBy: principal.user._id,
      },
      {
        name: 'Racing ingredient',
        dimension: 'mass',
        baseUnit: 'mg',
        status: 'active',
        createdBy: principal.user._id,
        updatedBy: principal.user._id,
      },
    ]);
    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Variant race meal',
      categoryId: String(category._id),
      type: 'meal',
      dietaryClassification: 'egg',
      allergenInformation: { status: 'declared', items: [] },
      variants: ingredients.map((ingredient, index) => ({
        name: `Serving ${index + 1}`,
        amount: '1',
        unit: 'serving',
        pricePaise: 100 + index,
        composition: [{ ingredientId: String(ingredient._id), amount: '10', unit: 'g' }],
      })),
    });
    const productId = created.body.data.id;
    const [stableId, racingId] = created.body.data.variants.map((variant) => variant.id);
    expect(
      (
        await asAdmin(
          agent,
          principal,
          'patch',
          `/api/v1/admin/products/${productId}/variants/${stableId}/status`,
          { version: 0 },
        ).send({ status: 'active' })
      ).status,
    ).toBe(200);
    expect(
      (
        await asAdmin(agent, principal, 'patch', `/api/v1/admin/products/${productId}/status`, {
          version: 1,
        }).send({ status: 'active' })
      ).status,
    ).toBe(200);
    const [variantActivation, ingredientDeactivation] = await Promise.all([
      asAdmin(
        agent,
        principal,
        'patch',
        `/api/v1/admin/products/${productId}/variants/${racingId}/status`,
        { version: 2 },
      ).send({ status: 'active' }),
      asAdmin(agent, principal, 'patch', `/api/v1/admin/ingredients/${ingredients[1]._id}/status`, {
        version: 0,
      }).send({ status: 'inactive' }),
    ]);
    expect([variantActivation.status, ingredientDeactivation.status].sort()).toEqual([200, 409]);
    const [savedProduct, savedIngredient] = await Promise.all([
      Product.findById(productId),
      Ingredient.findById(ingredients[1]._id),
    ]);
    const racingVariant = savedProduct.variants.find((variant) => variant.id === racingId);
    expect(!(racingVariant.status === 'active' && savedIngredient.status !== 'active')).toBe(true);
    expect(savedProduct.status).toBe('active');
  });

  it('serializes duplicate product creation and allocates distinct slugs for colliding names', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const category = await Category.create({
      name: 'Product races',
      slug: 'product-races',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const body = {
      name: 'Concurrent fruit bowl',
      categoryId: String(category._id),
      type: 'cut_fruit',
    };
    const duplicateResults = await Promise.all([
      asAdmin(agent, principal, 'post', '/api/v1/admin/products').send(body),
      asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
        ...body,
        name: ' CONCURRENT fruit bowl ',
      }),
    ]);
    expect(duplicateResults.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(await Product.countDocuments({ normalizedName: 'concurrent fruit bowl' })).toBe(1);
    expect(await AuditLog.countDocuments({ eventName: 'catalog.product.created' })).toBe(1);
    const collisionResults = await Promise.all([
      asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
        ...body,
        name: 'Curry mix',
      }),
      asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
        ...body,
        name: 'Curry-mix',
      }),
    ]);
    expect(collisionResults.map((result) => result.status).sort()).toEqual([201, 201]);
    expect(new Set(collisionResults.map((result) => result.body.data.slug)).size).toBe(2);
    expect(await Product.countDocuments({ slug: { $in: ['curry-mix', 'curry-mix-2'] } })).toBe(2);
  });

  it('serializes same-version mutations to different embedded variants without overwriting either result', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const category = await Category.create({
      name: 'Variant edits',
      slug: 'variant-edits',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Competing variants',
      categoryId: String(category._id),
      type: 'meal',
      variants: [1, 2].map((number) => ({
        name: `Option ${number}`,
        amount: '1',
        unit: 'serving',
        pricePaise: 100,
      })),
    });
    const productId = created.body.data.id;
    const [firstId, secondId] = created.body.data.variants.map((variant) => variant.id);
    const mutations = [
      { variantId: firstId, originalPricePaise: 100, intendedPricePaise: 201 },
      { variantId: secondId, originalPricePaise: 100, intendedPricePaise: 202 },
    ];
    const results = await Promise.all(
      mutations.map(async (mutation) => ({
        ...mutation,
        response: await asAdmin(
          agent,
          principal,
          'patch',
          `/api/v1/admin/products/${productId}/variants/${mutation.variantId}`,
          { version: 0 },
        ).send({ pricePaise: mutation.intendedPricePaise }),
      })),
    );
    const successful = results.filter(({ response }) => response.status === 200);
    const conflicted = results.filter(({ response }) => response.status === 409);
    expect(successful).toHaveLength(1);
    expect(conflicted).toHaveLength(1);
    expect(conflicted[0].response.body.code).toBe('CATALOG_CONFLICT');

    const winner = successful[0];
    const loser = conflicted[0];
    const updatedWinner = winner.response.body.data.variants.find(
      (variant) => variant.id === winner.variantId,
    );
    expect(updatedWinner.pricePaise).toBe(winner.intendedPricePaise);

    const saved = await Product.findById(productId);
    expect(saved.__v).toBe(1);
    const savedVariants = new Map(saved.variants.map((variant) => [variant.id, variant]));
    expect(savedVariants.get(winner.variantId).pricePaise).toBe(winner.intendedPricePaise);
    expect(savedVariants.get(loser.variantId).pricePaise).toBe(loser.originalPricePaise);

    const audits = await AuditLog.find({ eventName: 'catalog.product_variant.updated' }).lean();
    expect(audits).toHaveLength(1);
    expect(audits[0].targetId).toBe(`${productId}_${winner.variantId}`);
    expect(audits.some((entry) => entry.targetId === `${productId}_${loser.variantId}`)).toBe(
      false,
    );
  });

  it('records the generated UUID in a variant creation audit target', async () => {
    const principal = await makePrincipal();
    const agent = request.agent(testApp());
    const category = await Category.create({
      name: 'Variant audit targets',
      slug: 'variant-audit-targets',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const product = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Variant audit target product',
      categoryId: String(category._id),
      type: 'meal',
    });
    const createdVariant = await asAdmin(
      agent,
      principal,
      'post',
      `/api/v1/admin/products/${product.body.data.id}/variants`,
      { version: 0 },
    ).send({ name: 'Serving', amount: '1', unit: 'serving', pricePaise: 250 });
    expect(createdVariant.status).toBe(201);
    const variantId = createdVariant.body.data.variants[0].id;
    const audit = await AuditLog.findOne({
      eventName: 'catalog.product_variant.created',
    }).lean();
    expect(audit.targetId).toBe(`${product.body.data.id}_${variantId}`);
  });

  it('excludes persisted products with malformed canonical composition from public pages and totals', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Malformed public catalog',
      slug: 'malformed-public-catalog',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Malformed public ingredient',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const product = await Product.create({
      name: 'Malformed public product',
      slug: 'malformed-public-product',
      categoryId: category._id,
      type: 'meal',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
      variants: [
        {
          id: '2e17eb9d-e913-4fd7-957d-d3f8244a66b0',
          name: 'Serving',
          quantity: { amount: '1', unit: 'serving', baseQuantity: 1, baseUnit: 'serving' },
          pricePaise: 100,
          status: 'active',
          composition: [{ ingredientId: ingredient._id, quantityBaseUnits: 1_000 }],
        },
      ],
    });
    await Product.collection.updateOne(
      { _id: product._id },
      { $set: { 'variants.0.composition.0.quantityBaseUnits': 1.5 } },
    );
    const publicApp = testApp();
    const [categories, products, detail] = await Promise.all([
      request(publicApp).get('/api/v1/catalog/categories'),
      request(publicApp).get('/api/v1/catalog/products'),
      request(publicApp).get(`/api/v1/catalog/products/${product.slug}`),
    ]);
    expect(categories.body.data.map(({ slug }) => slug)).toContain('malformed-public-catalog');
    expect(products.body.data).toEqual([]);
    expect(products.body.pagination).toMatchObject({ totalItems: 0, totalPages: 0 });
    expect(detail.status).toBe(404);
  });

  it('serializes category deactivation against product activation through shared reference fences', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Meals',
      slug: 'meals',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'Beans',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const agent = request.agent(testApp());
    const created = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'Beans plate',
      categoryId: String(category._id),
      type: 'meal',
      dietaryClassification: 'vegetarian',
      variants: [
        {
          name: 'One serving',
          amount: '1',
          unit: 'serving',
          pricePaise: 9000,
          composition: [{ ingredientId: String(ingredient._id), amount: '50', unit: 'g' }],
        },
      ],
    });
    const productId = created.body.data.id;
    const variantId = created.body.data.variants[0].id;
    const variantActivated = await asAdmin(
      agent,
      principal,
      'patch',
      `/api/v1/admin/products/${productId}/variants/${variantId}/status`,
      { version: 0 },
    ).send({ status: 'active' });
    expect(variantActivated.status).toBe(200);
    const race = await Promise.all([
      asAdmin(agent, principal, 'patch', `/api/v1/admin/products/${productId}/status`, {
        version: 1,
      }).send({ status: 'active' }),
      asAdmin(agent, principal, 'patch', `/api/v1/admin/categories/${category.id}/status`, {
        version: 0,
      }).send({ status: 'inactive' }),
    ]);
    expect(race.some((response) => response.status === 200)).toBe(true);
    const [savedProduct, savedCategory] = await Promise.all([
      Product.findById(productId),
      Category.findById(category._id),
    ]);
    expect(savedProduct.status === 'active' && savedCategory.status === 'inactive').toBe(false);
    if (savedProduct.status === 'active') expect(savedCategory.status).toBe('active');
  });

  it('serializes category archival against product creation through the category fence', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Race category',
      slug: 'race-category',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const agent = request.agent(testApp());
    const [productResponse, archiveResponse] = await Promise.all([
      asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
        name: 'Race product',
        categoryId: String(category._id),
        type: 'meal',
      }),
      asAdmin(agent, principal, 'delete', `/api/v1/admin/categories/${category.id}`, {
        version: 0,
      }),
    ]);
    expect([201, 409]).toContain(productResponse.status);
    expect([204, 409]).toContain(archiveResponse.status);
    const [savedProduct, savedCategory] = await Promise.all([
      Product.findOne({ name: 'Race product' }),
      Category.findById(category._id),
    ]);
    expect(Boolean(savedProduct) && Boolean(savedCategory.archivedAt)).toBe(false);
  });

  it('serializes ingredient archival against composition insertion and dimension changes against first use', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Composition drafts',
      slug: 'composition-drafts',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const ingredient = await Ingredient.create({
      name: 'First-use ingredient',
      dimension: 'mass',
      baseUnit: 'mg',
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const agent = request.agent(testApp());
    const draft = await asAdmin(agent, principal, 'post', '/api/v1/admin/products').send({
      name: 'First-use draft',
      categoryId: String(category._id),
      type: 'ingredient_kit',
    });
    const productId = draft.body.data.id;
    const insertionAndArchive = await Promise.all([
      asAdmin(agent, principal, 'post', `/api/v1/admin/products/${productId}/variants`, {
        version: 0,
      }).send({
        name: 'First variant',
        amount: '100',
        unit: 'g',
        pricePaise: 1000,
        composition: [{ ingredientId: String(ingredient._id), amount: '20', unit: 'g' }],
      }),
      asAdmin(agent, principal, 'delete', `/api/v1/admin/ingredients/${ingredient.id}`, {
        version: 0,
      }),
    ]);
    expect([201, 409]).toContain(insertionAndArchive[0].status);
    expect([204, 409]).toContain(insertionAndArchive[1].status);
    let [savedProduct, savedIngredient] = await Promise.all([
      Product.findById(productId),
      Ingredient.findById(ingredient._id),
    ]);
    const hasReference = savedProduct.variants.some((variant) =>
      variant.composition.some((row) => String(row.ingredientId) === String(ingredient._id)),
    );
    expect(hasReference && Boolean(savedIngredient.archivedAt)).toBe(false);

    if (!hasReference && !savedIngredient.archivedAt) {
      const session = await mongoose.startSession();
      const dimensionChange = session.withTransaction(async () =>
        Ingredient.findOneAndUpdate(
          { _id: ingredient._id, __v: 0, referenceFence: 0 },
          { $set: { dimension: 'volume', baseUnit: 'uL' }, $inc: { __v: 1 } },
          { session, runValidators: true, returnDocument: 'after' },
        ),
      );
      const compositionInsert = asAdmin(
        agent,
        principal,
        'post',
        `/api/v1/admin/products/${productId}/variants`,
        { version: 0 },
      ).send({
        name: 'First variant',
        amount: '100',
        unit: 'g',
        pricePaise: 1000,
        composition: [{ ingredientId: String(ingredient._id), amount: '20', unit: 'g' }],
      });
      await Promise.allSettled([dimensionChange, compositionInsert]);
      await session.endSession();
      [savedProduct, savedIngredient] = await Promise.all([
        Product.findById(productId),
        Ingredient.findById(ingredient._id).select('+hasBeenReferenced'),
      ]);
      const finalReference = savedProduct.variants.some((variant) =>
        variant.composition.some((row) => String(row.ingredientId) === String(ingredient._id)),
      );
      expect(
        finalReference
          ? savedIngredient.dimension === 'mass' && savedIngredient.hasBeenReferenced
          : true,
      ).toBe(true);
    }
  });

  it('stages, attaches, serves and removes local catalog media with ownership and version checks', async () => {
    const principal = await makePrincipal();
    const category = await Category.create({
      name: 'Media test category',
      slug: 'media-test-category',
      status: 'active',
      customerVisible: true,
      createdBy: principal.user._id,
      updatedBy: principal.user._id,
    });
    const agent = request.agent(testApp());
    const imageBuffer = await sharp({
      create: { width: 32, height: 24, channels: 3, background: { r: 20, g: 80, b: 40 } },
    })
      .png()
      .toBuffer();
    const uploaded = await asAdmin(agent, principal, 'post', '/api/v1/admin/catalog/media').attach(
      'image',
      imageBuffer,
      {
        filename: 'untrusted-original-name.png',
        contentType: 'image/png',
      },
    );
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.data).toMatchObject({ width: 32, height: 24, format: 'webp' });
    const assetId = uploaded.body.data.assetId;
    expect((await CatalogMedia.findOne({ assetId })).status).toBe('staged');

    const denied = await request(testApp())
      .get(`/api/v1/admin/catalog/media/${assetId}`)
      .set('Origin', origin)
      .set('Cookie', `${principal.cookie}=${principal.token}`);
    expect(denied.status).toBe(200);
    const otherAdministrator = await makePrincipal();
    const otherPreview = await request(testApp())
      .get(`/api/v1/admin/catalog/media/${assetId}`)
      .set('Origin', origin)
      .set('Cookie', `${otherAdministrator.cookie}=${otherAdministrator.token}`);
    expect(otherPreview.status).toBe(404);
    const badCsrf = await asAdmin(agent, principal, 'post', '/api/v1/admin/catalog/media', {
      csrf: false,
    }).attach('image', imageBuffer, { filename: 'image.png', contentType: 'image/png' });
    expect(badCsrf.status).toBe(403);

    const attached = await asAdmin(
      agent,
      principal,
      'post',
      `/api/v1/admin/catalog/media/${assetId}/attachment`,
      { version: 0 },
    ).send({
      resourceType: 'category',
      resourceId: String(category._id),
      altText: 'Fresh category',
    });
    expect(attached.status).toBe(200);
    expect(attached.body.data.version).toBe(1);
    expect((await Category.findById(category._id)).image).toMatchObject({
      assetId,
      altText: 'Fresh category',
      width: 32,
      height: 24,
      format: 'webp',
    });
    const publicImage = await request(testApp()).get(`/api/v1/catalog/media/${assetId}`);
    expect(publicImage.status).toBe(200);
    expect(publicImage.headers['content-type']).toContain('image/webp');
    expect(publicImage.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
    expect(publicImage.headers['x-content-type-options']).toBe('nosniff');
    expect(publicImage.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(publicImage.body).toBeInstanceOf(Buffer);
    expect((await CatalogMedia.findOne({ assetId })).status).toBe('attached');

    const detached = await asAdmin(
      agent,
      principal,
      'delete',
      `/api/v1/admin/catalog/media/${assetId}/attachment`,
      { version: 1 },
    ).send({ resourceType: 'category', resourceId: String(category._id) });
    expect(detached.status).toBe(200);
    expect((await Category.findById(category._id)).image).toBeUndefined();
    expect((await CatalogMedia.findOne({ assetId })).status).toBe('staged');
    expect((await request(testApp()).get(`/api/v1/catalog/media/${assetId}`)).status).toBe(404);
  });
});
