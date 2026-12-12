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
    description: value.description,
    image: value.image ?? null,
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
  referenceFence = false,
}) {
  return withCatalogTransaction(async (session) => {
    const current = await getCategory(id, session);
    assertMutable(current, expectedVersion);
    const update = await Category.findOneAndUpdate(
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
            const [category] = await Category.create(
              [
                {
                  ...input,
                  slug,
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
                targetType: 'category',
                targetId: category._id,
                eventName: 'catalog.category.created',
                changedFields: ['name', 'description', 'displayOrder', 'status'],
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
      try {
        return await updateCategory({
          id,
          expectedVersion,
          actorId: administratorId(request),
          request,
          changes,
          eventName: 'catalog.category.updated',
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
        const current = await getCategory(id, session);
        assertMutable(current, expectedVersion);
        if (current.status === status) return categoryProjection(current);
        if (status === CATALOG_STATUS.INACTIVE) {
          const referenced = await Product.exists({
            categoryId: id,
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
        const current = await getCategory(id, session);
        assertMutable(current, expectedVersion);
        const referenced = await Product.exists({ categoryId: id, archivedAt: null }).session(
          session,
        );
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
