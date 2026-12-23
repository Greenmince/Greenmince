import Category from '../../models/Category.js';
import Ingredient from '../../models/Ingredient.js';
import Product from '../../models/Product.js';
import AuditLog from '../../models/AuditLog.js';
import { CATALOG_LIMITS, CATALOG_STATUS } from '../../constants/catalog.constants.js';
import {
  allocateCatalogSlug,
  canonicalUnitForDimension,
  escapeRegex,
  normalizeCatalogName,
} from '../../utils/catalog/catalogRules.js';
import { AppError } from '../../utils/AppError.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import {
  fenceCategoryHierarchy,
  fenceCategoryReference,
} from '../../utils/catalog/catalogReferences.js';
import { projectCatalogImage } from '../../utils/catalog/mediaUrl.js';

const retentionMs = 365 * 24 * 60 * 60 * 1000;
const notFound = () => new AppError('Catalog resource not found.', 404, 'RESOURCE_NOT_FOUND');
const conflict = () =>
  new AppError('Catalog resource changed; reload and retry.', 409, 'CATALOG_CONFLICT');
const duplicate = () =>
  new AppError(
    'A catalog resource with that name or slug already exists.',
    409,
    'DUPLICATE_RESOURCE',
  );
const inUse = (message, code) => new AppError(message, 409, code);

function mapDuplicate(error) {
  if (error?.code === 11000) throw duplicate();
}

async function reserveSlug(Model, name, session) {
  const slug = await allocateCatalogSlug(name, async (value) =>
    Boolean(await Model.exists({ slug: value }).session(session)),
  );
  if (!slug)
    throw new AppError('Unable to allocate a unique catalog slug.', 409, 'SLUG_UNAVAILABLE');
  return slug;
}

function administratorId(request) {
  return request.auth.user._id;
}

function auditRecord({ request, actorId, targetType, targetId, eventName, changedFields }) {
  const occurredAt = new Date();
  return {
    actorId,
    eventName,
    targetType,
    targetId: String(targetId),
    result: 'success',
    requestId: request.id,
    occurredAt,
    purgeAt: new Date(occurredAt.getTime() + retentionMs),
    metadata: { context: 'admin', changedFields },
  };
}

async function appendAudit(session, record) {
  await AuditLog.create([record], { session });
}

function categoryProjection(document) {
  const value = document.toObject ? document.toObject() : document;
  return {
    id: String(value._id),
    name: value.name,
    normalizedName: value.normalizedName,
    slug: value.slug,
    parentId: value.parentId ? String(value.parentId) : null,
    description: value.description,
    image: projectCatalogImage(value.image),
    presentationStyle: value.presentationStyle ?? 'regular',
    featured: value.featured ?? false,
    promotionalLabel: value.promotionalLabel ?? '',
    customerVisible: value.customerVisible ?? true,
    orderAcceptanceEnabled: value.orderAcceptanceEnabled ?? true,
    orderClosureReason: value.orderClosureReason ?? null,
    displayOrder: value.displayOrder,
    status: value.status,
    archivedAt: value.archivedAt,
    createdBy: String(value.createdBy),
    updatedBy: String(value.updatedBy),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    version: value.__v,
  };
}

function ingredientProjection(document) {
  const value = document.toObject ? document.toObject() : document;
  return {
    id: String(value._id),
    name: value.name,
    normalizedName: value.normalizedName,
    description: value.description,
    dimension: value.dimension,
    baseUnit: value.baseUnit,
    status: value.status,
    archivedAt: value.archivedAt,
    createdBy: String(value.createdBy),
    updatedBy: String(value.updatedBy),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    version: value.__v,
  };
}

function makeListFilter(query) {
  const filter = {};
  if (!query.includeArchived) filter.archivedAt = null;
  if (query.status) filter.status = query.status;
  if (query.parentId) filter.parentId = query.parentId;
  if (query.presentationStyle) filter.presentationStyle = query.presentationStyle;
  if (query.featured !== undefined) filter.featured = query.featured;
  if (query.search)
    filter.normalizedName = new RegExp(`^${escapeRegex(normalizeCatalogName(query.search))}`, 'u');
  return filter;
}

function listSort(query, defaultField = 'displayOrder') {
  const field = query.sort ?? defaultField;
  return { [field]: query.direction === 'desc' ? -1 : 1, _id: 1 };
}

function pagination(page, limit, totalItems) {
  return { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) };
}

async function getCategory(id, session) {
  const query = Category.findById(id).select('+referenceFence');
  if (session) query.session(session);
  const value = await query;
  if (!value) throw notFound();
  return value;
}

async function getIngredient(id, session) {
  const query = Ingredient.findById(id).select('+referenceFence +hasBeenReferenced');
  if (session) query.session(session);
  const value = await query;
  if (!value) throw notFound();
  return value;
}

function assertValidCategoryTree(categories) {
  const byId = new Map(categories.map((category) => [String(category._id), category]));
  for (const category of categories) {
    const visited = new Set([String(category._id)]);
    let parentId = category.parentId ? String(category.parentId) : null;
    let depth = 1;
    while (parentId) {
      if (visited.has(parentId)) {
        throw inUse('Category hierarchy cannot contain a cycle.', 'CATEGORY_HIERARCHY_INVALID');
      }
      visited.add(parentId);
      const parent = byId.get(parentId);
      if (!parent || parent.archivedAt) {
        throw inUse('Category parent is missing or archived.', 'CATEGORY_PARENT_INVALID');
      }
      depth += 1;
      if (depth > CATALOG_LIMITS.categoryHierarchyDepth) {
        throw inUse('Category hierarchy supports at most two levels.', 'CATEGORY_DEPTH_EXCEEDED');
      }
      parentId = parent.parentId ? String(parent.parentId) : null;
    }
  }
}

async function assertCategoryTreeMutation({ id, candidate, session }) {
  const categories = await Category.find({}).session(session).lean();
  const next = categories.filter((category) => String(category._id) !== String(id));
  next.push(candidate);
  assertValidCategoryTree(next);
  return next;
}

async function categorySubtreeIds(categoryId, session) {
  const all = await Category.find({}).select('_id parentId').session(session).lean();
  const descendants = new Set([String(categoryId)]);
  let frontier = [String(categoryId)];
  while (frontier.length) {
    const children = all.filter((category) => frontier.includes(String(category.parentId)));
    frontier = children.map((category) => String(category._id));
    frontier.forEach((id) => descendants.add(id));
  }
  return [...descendants];
}

async function assertActiveCategoryPath(categoryId, session) {
  const tree = await Category.find({}).session(session).lean();
  const byId = new Map(tree.map((category) => [String(category._id), category]));
  const path = [];
  let cursorId = String(categoryId);
  while (cursorId) {
    const category = byId.get(cursorId);
    if (!category || category.archivedAt || category.status !== CATALOG_STATUS.ACTIVE) {
      throw inUse(
        'Active categories require an active, non-archived parent path.',
        'CATEGORY_PARENT_INACTIVE',
      );
    }
    path.push(category);
    cursorId = category.parentId ? String(category.parentId) : null;
  }
  if (path.length > CATALOG_LIMITS.categoryHierarchyDepth) {
    throw inUse('Category hierarchy supports at most two levels.', 'CATEGORY_DEPTH_EXCEEDED');
  }
  return path;
}

function assertActivePathInTree(categories, categoryId) {
  const byId = new Map(categories.map((category) => [String(category._id), category]));
  let cursorId = String(categoryId);
  let depth = 0;
  while (cursorId) {
    const category = byId.get(cursorId);
    if (!category || category.archivedAt || category.status !== CATALOG_STATUS.ACTIVE) {
      throw inUse(
        'Active categories require an active, non-archived parent path.',
        'CATEGORY_PARENT_INACTIVE',
      );
    }
    depth += 1;
    if (depth > CATALOG_LIMITS.categoryHierarchyDepth) {
      throw inUse('Category hierarchy supports at most two levels.', 'CATEGORY_DEPTH_EXCEEDED');
    }
    cursorId = category.parentId ? String(category.parentId) : null;
  }
}

function assertMutable(resource, expectedVersion) {
  if (resource.archivedAt)
    throw inUse('Archived catalog resources cannot be edited.', 'RESOURCE_ARCHIVED');
  if (resource.__v !== expectedVersion) throw conflict();
}

async function updateCategory({
  id,
  expectedVersion,
  actorId,
  request,
  changes,
  eventName,
  changedFields,
}) {
  return withCatalogTransaction(async (session) => {
    await fenceCategoryHierarchy(session);
    const current = await getCategory(id, session);
    assertMutable(current, expectedVersion);
    const parentChanged = Object.hasOwn(changes, 'parentId');
    if (parentChanged) {
      if (changes.parentId) await fenceCategoryReference(changes.parentId, session);
      const candidate = { ...current.toObject(), ...changes };
      const tree = await assertCategoryTreeMutation({ id, candidate, session });
      assertValidCategoryTree(tree);
      if (candidate.status === CATALOG_STATUS.ACTIVE) assertActivePathInTree(tree, id);
    }
    const update = await Category.findOneAndUpdate(
      { _id: id, __v: expectedVersion, archivedAt: null, referenceFence: current.referenceFence },
      {
        $set: { ...changes, updatedBy: actorId },
        $inc: { __v: 1, referenceFence: 1 },
      },
      { returnDocument: 'after', runValidators: true, session, context: 'query' },
    );
    if (!update) throw conflict();
    await appendAudit(
      session,
      auditRecord({
        request,
        actorId,
        targetType: 'category',
        targetId: id,
        eventName,
        changedFields,
      }),
    );
    return categoryProjection(update);
  });
}

async function updateIngredient({
  id,
  expectedVersion,
  actorId,
  request,
  changes,
  eventName,
  changedFields,
  referenceFence = false,
}) {
  return withCatalogTransaction(async (session) => {
    const current = await getIngredient(id, session);
    assertMutable(current, expectedVersion);
    const update = await Ingredient.findOneAndUpdate(
      { _id: id, __v: expectedVersion, archivedAt: null, referenceFence: current.referenceFence },
      {
        $set: { ...changes, updatedBy: actorId },
        $inc: { __v: 1, ...(referenceFence ? { referenceFence: 1 } : {}) },
      },
      { returnDocument: 'after', runValidators: true, session, context: 'query' },
    );
    if (!update) throw conflict();
    await appendAudit(
      session,
      auditRecord({
        request,
        actorId,
        targetType: 'ingredient',
        targetId: id,
        eventName,
        changedFields,
      }),
    );
    return ingredientProjection(update);
  });
}

export function createCatalogMastersService() {
  return {
    async createCategory({ input, request }) {
      const actorId = administratorId(request);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await withCatalogTransaction(async (session) => {
            const slug = await reserveSlug(Category, input.name, session);
            await fenceCategoryHierarchy(session);
            if (input.parentId) {
              await fenceCategoryReference(input.parentId, session);
              const parent = await Category.findOne({ _id: input.parentId, archivedAt: null })
                .session(session)
                .lean();
              if (!parent)
                throw inUse('Category parent is missing or archived.', 'CATEGORY_PARENT_INVALID');
              if (parent.parentId) {
                throw inUse(
                  'A child category must be placed directly under a root category.',
                  'CATEGORY_DEPTH_EXCEEDED',
                );
              }
              if (
                input.status === CATALOG_STATUS.ACTIVE &&
                parent.status !== CATALOG_STATUS.ACTIVE
              ) {
                throw inUse(
                  'Activate the parent category before creating an active child category.',
                  'CATEGORY_REFERENCE_INVALID',
                );
              }
            }
            const [category] = await Category.create(
              [
                {
                  ...input,
                  slug,
                  status: input.status ?? CATALOG_STATUS.INACTIVE,
                  archivedAt: null,
                  createdBy: actorId,
                  updatedBy: actorId,
                },
              ],
              { session },
            );
            await appendAudit(
              session,
              auditRecord({
                request,
                actorId,
                targetType: 'category',
                targetId: category._id,
                eventName: 'catalog.category.created',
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
              }),
            );
            return categoryProjection(category);
          });
        } catch (error) {
          const slugCollision =
            error?.code === 11000 &&
            (error.keyPattern?.slug === 1 ||
              Object.hasOwn(error.keyValue ?? {}, 'slug') ||
              /index:\s*slug_1/u.test(error.message ?? ''));
          if (slugCollision && attempt < 2) continue;
          mapDuplicate(error);
          throw error;
        }
      }
      throw new AppError('Unable to allocate a unique catalog slug.', 409, 'SLUG_UNAVAILABLE');
    },

    async listCategories(query) {
      const page = query.page ?? 1;
      const limit = query.limit ?? CATALOG_LIMITS.defaultPageSize;
      const skip = (page - 1) * limit;
      const filter = makeListFilter(query);
      const [documents, totalItems] = await Promise.all([
        Category.find(filter).sort(listSort(query)).skip(skip).limit(limit).lean(),
        Category.countDocuments(filter),
      ]);
      return {
        data: documents.map(categoryProjection),
        pagination: pagination(page, limit, totalItems),
      };
    },

    async getCategory(id) {
      const category = await Category.findById(id).lean();
      if (!category) throw notFound();
      return categoryProjection(category);
    },

    async updateCategory({ id, expectedVersion, input, request }) {
      const changes = { ...input };
      if (changes.name) changes.normalizedName = normalizeCatalogName(changes.name);
      if (
        changes.orderAcceptanceEnabled === true &&
        !Object.hasOwn(changes, 'orderClosureReason')
      ) {
        changes.orderClosureReason = '';
      }
      try {
        return await updateCategory({
          id,
          expectedVersion,
          actorId: administratorId(request),
          request,
          changes,
          eventName:
            input.orderAcceptanceEnabled !== undefined
              ? 'catalog.category.ordering_updated'
              : 'catalog.category.updated',
          changedFields: Object.keys(input),
        });
      } catch (error) {
        mapDuplicate(error);
        throw error;
      }
    },

    async setCategoryStatus({ id, expectedVersion, status, request }) {
      const actorId = administratorId(request);
      return withCatalogTransaction(async (session) => {
        await fenceCategoryHierarchy(session);
        const current = await getCategory(id, session);
        assertMutable(current, expectedVersion);
        const subtreeIds = await categorySubtreeIds(id, session);
        if (current.status === status) return categoryProjection(current);
        if (status === CATALOG_STATUS.ACTIVE && current.parentId) {
          await assertActiveCategoryPath(current.parentId, session);
        }
        if (status === CATALOG_STATUS.INACTIVE) {
          const activeChild = await Category.exists({
            parentId: id,
            status: CATALOG_STATUS.ACTIVE,
            archivedAt: null,
          }).session(session);
          if (activeChild)
            throw inUse(
              'Deactivate child categories before their parent.',
              'CATEGORY_HAS_ACTIVE_CHILDREN',
            );
          const referenced = await Product.exists({
            categoryId: { $in: subtreeIds },
            status: CATALOG_STATUS.ACTIVE,
            archivedAt: null,
          }).session(session);
          if (referenced)
            throw inUse(
              'Category has active products and cannot be deactivated.',
              'CATEGORY_IN_USE',
            );
        }
        const updated = await Category.findOneAndUpdate(
          {
            _id: id,
            __v: expectedVersion,
            archivedAt: null,
            referenceFence: current.referenceFence,
          },
          { $set: { status, updatedBy: actorId }, $inc: { __v: 1, referenceFence: 1 } },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!updated) throw conflict();
        await appendAudit(
          session,
          auditRecord({
            request,
            actorId,
            targetType: 'category',
            targetId: id,
            eventName: `catalog.category.${status === CATALOG_STATUS.ACTIVE ? 'activated' : 'deactivated'}`,
            changedFields: ['status'],
          }),
        );
        return categoryProjection(updated);
      });
    },

    async archiveCategory({ id, expectedVersion, request }) {
      const actorId = administratorId(request);
      return withCatalogTransaction(async (session) => {
        await fenceCategoryHierarchy(session);
        const current = await getCategory(id, session);
        assertMutable(current, expectedVersion);
        const child = await Category.exists({ parentId: id, archivedAt: null }).session(session);
        if (child)
          throw inUse('Reparent or archive child categories first.', 'CATEGORY_HAS_CHILDREN');
        const referenced = await Product.exists({
          archivedAt: null,
          $or: [{ categoryId: id }, { promotionalCategoryIds: id }],
        }).session(session);
        if (referenced)
          throw inUse('Category is referenced by a non-archived product.', 'CATEGORY_IN_USE');
        const now = new Date();
        const updated = await Category.findOneAndUpdate(
          {
            _id: id,
            __v: expectedVersion,
            archivedAt: null,
            referenceFence: current.referenceFence,
          },
          {
            $set: { archivedAt: now, status: CATALOG_STATUS.INACTIVE, updatedBy: actorId },
            $inc: { __v: 1, referenceFence: 1 },
          },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!updated) throw conflict();
        await appendAudit(
          session,
          auditRecord({
            request,
            actorId,
            targetType: 'category',
            targetId: id,
            eventName: 'catalog.category.archived',
            changedFields: ['archivedAt', 'status'],
          }),
        );
      });
    },

    async createIngredient({ input, request }) {
      const actorId = administratorId(request);
      try {
        return await withCatalogTransaction(async (session) => {
          const [ingredient] = await Ingredient.create(
            [
              {
                ...input,
                baseUnit: canonicalUnitForDimension(input.dimension),
                status: CATALOG_STATUS.INACTIVE,
                archivedAt: null,
                createdBy: actorId,
                updatedBy: actorId,
              },
            ],
            { session },
          );
          await appendAudit(
            session,
            auditRecord({
              request,
              actorId,
              targetType: 'ingredient',
              targetId: ingredient._id,
              eventName: 'catalog.ingredient.created',
              changedFields: ['name', 'description', 'dimension', 'baseUnit', 'status'],
            }),
          );
          return ingredientProjection(ingredient);
        });
      } catch (error) {
        mapDuplicate(error);
        throw error;
      }
    },

    async listIngredients(query) {
      const page = query.page ?? 1;
      const limit = query.limit ?? CATALOG_LIMITS.defaultPageSize;
      const filter = makeListFilter(query);
      const [documents, totalItems] = await Promise.all([
        Ingredient.find(filter)
          .sort(listSort(query, 'name'))
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Ingredient.countDocuments(filter),
      ]);
      return {
        data: documents.map(ingredientProjection),
        pagination: pagination(page, limit, totalItems),
      };
    },

    async getIngredient(id) {
      const ingredient = await Ingredient.findById(id).lean();
      if (!ingredient) throw notFound();
      return ingredientProjection(ingredient);
    },

    async updateIngredient({ id, expectedVersion, input, request }) {
      const changes = { ...input };
      if (changes.name) changes.normalizedName = normalizeCatalogName(changes.name);
      try {
        return await updateIngredient({
          id,
          expectedVersion,
          actorId: administratorId(request),
          request,
          changes,
          eventName: 'catalog.ingredient.updated',
          changedFields: Object.keys(input),
        });
      } catch (error) {
        mapDuplicate(error);
        throw error;
      }
    },

    async setIngredientStatus({ id, expectedVersion, status, request }) {
      const actorId = administratorId(request);
      return withCatalogTransaction(async (session) => {
        const current = await getIngredient(id, session);
        assertMutable(current, expectedVersion);
        if (current.status === status) return ingredientProjection(current);
        if (status === CATALOG_STATUS.INACTIVE) {
          const referenced = await Product.exists({
            status: CATALOG_STATUS.ACTIVE,
            archivedAt: null,
            variants: {
              $elemMatch: {
                status: CATALOG_STATUS.ACTIVE,
                archivedAt: null,
                composition: { $elemMatch: { ingredientId: id } },
              },
            },
          }).session(session);
          if (referenced)
            throw inUse('Ingredient is used by a sellable product variant.', 'INGREDIENT_IN_USE');
        }
        const updated = await Ingredient.findOneAndUpdate(
          {
            _id: id,
            __v: expectedVersion,
            archivedAt: null,
            referenceFence: current.referenceFence,
          },
          { $set: { status, updatedBy: actorId }, $inc: { __v: 1, referenceFence: 1 } },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!updated) throw conflict();
        await appendAudit(
          session,
          auditRecord({
            request,
            actorId,
            targetType: 'ingredient',
            targetId: id,
            eventName: `catalog.ingredient.${status === CATALOG_STATUS.ACTIVE ? 'activated' : 'deactivated'}`,
            changedFields: ['status'],
          }),
        );
        return ingredientProjection(updated);
      });
    },

    async archiveIngredient({ id, expectedVersion, request }) {
      const actorId = administratorId(request);
      return withCatalogTransaction(async (session) => {
        const current = await getIngredient(id, session);
        assertMutable(current, expectedVersion);
        const referenced = await Product.exists({
          archivedAt: null,
          variants: {
            $elemMatch: {
              archivedAt: null,
              composition: { $elemMatch: { ingredientId: id } },
            },
          },
        }).session(session);
        if (referenced)
          throw inUse(
            'Ingredient is referenced by a non-archived product variant.',
            'INGREDIENT_IN_USE',
          );
        const now = new Date();
        const updated = await Ingredient.findOneAndUpdate(
          {
            _id: id,
            __v: expectedVersion,
            archivedAt: null,
            referenceFence: current.referenceFence,
          },
          {
            $set: { archivedAt: now, status: CATALOG_STATUS.INACTIVE, updatedBy: actorId },
            $inc: { __v: 1, referenceFence: 1 },
          },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!updated) throw conflict();
        await appendAudit(
          session,
          auditRecord({
            request,
            actorId,
            targetType: 'ingredient',
            targetId: id,
            eventName: 'catalog.ingredient.archived',
            changedFields: ['archivedAt', 'status'],
          }),
        );
      });
    },
  };
}
