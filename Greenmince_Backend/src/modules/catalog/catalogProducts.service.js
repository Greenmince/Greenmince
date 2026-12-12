import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import Category from '../../models/Category.js';
import Ingredient from '../../models/Ingredient.js';
import Product from '../../models/Product.js';
import AuditLog from '../../models/AuditLog.js';
import {
  CATALOG_LIMITS,
  CATALOG_STATUS,
  VARIANT_UNIT_RULES,
} from '../../constants/catalog.constants.js';
import {
  allocateCatalogSlug,
  escapeRegex,
  normalizeCatalogName,
  parseExactBaseQuantity,
  isValidCanonicalIngredientQuantity,
} from '../../utils/catalog/catalogRules.js';
import { fenceCatalogReferences } from '../../utils/catalog/catalogReferences.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import { AppError } from '../../utils/AppError.js';

const bad = (message, code = 'VALIDATION_ERROR', status = 400) =>
  new AppError(message, status, code);
const missing = () => new AppError('Catalog resource not found.', 404, 'RESOURCE_NOT_FOUND');
const conflict = () =>
  new AppError('Catalog resource changed; reload and retry.', 409, 'CATALOG_CONFLICT');
const duplicate = () =>
  new AppError('A product with that name or slug already exists.', 409, 'DUPLICATE_RESOURCE');
const retentionMs = 365 * 86400000;
const oid = (id) => new mongoose.Types.ObjectId(id);
const actor = (request) => request.auth.user._id;
const safeProduct = (doc, admin = true) => {
  const p = doc.toObject ? doc.toObject() : doc;
  const variant = (v) => ({
    id: v.id,
    name: v.name,
    ...(admin && v.sku ? { sku: v.sku } : {}),
    quantity: { amount: v.quantity.amount, unit: v.quantity.unit },
    pricePaise: v.pricePaise,
    status: v.status,
    archivedAt: v.archivedAt,
    displayOrder: v.displayOrder,
    ...(admin
      ? {
          composition: (v.composition ?? []).map((c) => ({
            ingredientId: String(c.ingredientId),
            quantityBaseUnits: c.quantityBaseUnits,
          })),
        }
      : {}),
  });
  const result = {
    id: String(p._id),
    slug: p.slug,
    name: p.name,
    shortDescription: p.shortDescription,
    description: p.description,
    categoryId: String(p.categoryId),
    type: p.type,
    images: p.images ?? [],
    dietaryClassification: p.dietaryClassification,
    allergenInformation: p.allergenInformation,
    storageInstructions: p.storageInstructions,
    preparationInstructions: p.preparationInstructions,
    consumptionInstructions: p.consumptionInstructions,
    displayOrder: p.displayOrder,
    status: p.status,
    archivedAt: p.archivedAt,
    variants: (p.variants ?? []).map(variant),
    version: p.__v,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
  if (admin) {
    result.createdBy = String(p.createdBy);
    result.updatedBy = String(p.updatedBy);
  } else {
    delete result.categoryId;
  }
  return result;
};
function audit(request, type, id, event, fields) {
  const now = new Date();
  return {
    actorId: actor(request),
    eventName: `catalog.${type}.${event}`,
    targetType: type,
    targetId: String(id),
    result: 'success',
    requestId: request.id,
    occurredAt: now,
    purgeAt: new Date(now.getTime() + retentionMs),
    metadata: { context: 'admin', changedFields: [...new Set(fields)].slice(0, 20) },
  };
}
async function appendAudit(session, entry) {
  await AuditLog.create([entry], { session });
}
function validateQuantity(amount, unit) {
  const parsed = parseExactBaseQuantity(amount, unit);
  if (!parsed)
    throw bad(
      'Quantity is invalid or exceeds its supported precision and limit.',
      'INVALID_QUANTITY',
    );
  return { amount, unit, baseQuantity: parsed.baseQuantity, baseUnit: parsed.baseUnit };
}
async function canonicalComposition(rows = [], session) {
  if (rows.length > CATALOG_LIMITS.compositionRowsPerVariant)
    throw bad('Composition has too many rows.');
  const seen = new Set();
  const ingredientIds = [];
  const normalized = rows.map((row) => {
    if (seen.has(row.ingredientId))
      throw bad('Composition cannot contain duplicate ingredients.', 'DUPLICATE_INGREDIENT');
    seen.add(row.ingredientId);
    ingredientIds.push(row.ingredientId);
    const quantity = parseExactBaseQuantity(row.amount, row.unit);
    if (!quantity || !isValidCanonicalIngredientQuantity(quantity.dimension, quantity.baseQuantity))
      throw bad('Composition quantity is invalid.', 'INVALID_QUANTITY');
    return {
      ingredientId: oid(row.ingredientId),
      quantityBaseUnits: quantity.baseQuantity,
      dimension: quantity.dimension,
      baseUnit: quantity.baseUnit,
    };
  });
  const referenced = await Ingredient.find({
    _id: { $in: ingredientIds.map(oid) },
    archivedAt: null,
  }).session(session);
  const byId = new Map(referenced.map((ingredient) => [String(ingredient._id), ingredient]));
  for (let index = 0; index < normalized.length; index += 1) {
    const ingredient = byId.get(String(normalized[index].ingredientId));
    if (!ingredient)
      throw bad(
        'Composition references a missing or archived ingredient.',
        'INGREDIENT_REFERENCE_INVALID',
        409,
      );
    if (
      ingredient.dimension !== normalized[index].dimension ||
      ingredient.baseUnit !== normalized[index].baseUnit
    )
      throw bad(
        'Composition unit is incompatible with the ingredient dimension.',
        'INGREDIENT_DIMENSION_MISMATCH',
      );
  }
  return { normalized, ingredientIds };
}
function variantFromInput(input, compositionRows = []) {
  return {
    id: randomUUID(),
    name: input.name,
    ...(input.sku ? { sku: input.sku } : {}),
    quantity: validateQuantity(input.amount, input.unit),
    pricePaise: input.pricePaise,
    displayOrder: input.displayOrder ?? 0,
    status: CATALOG_STATUS.INACTIVE,
    archivedAt: null,
    composition: compositionRows.map(({ ingredientId, quantityBaseUnits }) => ({
      ingredientId,
      quantityBaseUnits,
    })),
  };
}
const idsInVariants = (variants = []) =>
  variants.flatMap((variant) => (variant.composition ?? []).map((row) => String(row.ingredientId)));

async function validateReferences({
  product,
  session,
  categoryIds = [],
  validateCategoryIds = [],
  requireActiveCategoryIds = [],
  ingredientIds = [],
  validateIngredientIds = [],
  requireActiveIngredientIds = [],
}) {
  await fenceCatalogReferences({
    categoryIds,
    ingredientIds,
    requireActiveCategoryIds,
    requireActiveIngredientIds,
    session,
  });
  const categories = await Category.find({
    _id: { $in: validateCategoryIds.map(oid) },
    archivedAt: null,
  }).session(session);
  const categoryById = new Map(categories.map((category) => [String(category._id), category]));
  const requiredActiveCategories = new Set(requireActiveCategoryIds.map(String));
  for (const id of validateCategoryIds.map(String)) {
    const category = categoryById.get(id);
    if (!category)
      throw bad(
        'Category is unavailable for product reference.',
        'CATEGORY_REFERENCE_INVALID',
        409,
      );
    if (requiredActiveCategories.has(id) && category.status !== 'active')
      throw bad('Active products require an active category.', 'CATEGORY_REFERENCE_INVALID', 409);
  }

  const validationIds = new Set(validateIngredientIds.map(String));
  const ingredients = await Ingredient.find({
    _id: { $in: [...validationIds].map(oid) },
    archivedAt: null,
  })
    .select('dimension baseUnit status')
    .session(session);
  const byId = new Map(ingredients.map((i) => [String(i._id), i]));
  const requiredActiveIngredients = new Set(requireActiveIngredientIds.map(String));
  for (const v of product.variants) {
    if (v.archivedAt) continue;
    for (const c of v.composition) {
      const id = String(c.ingredientId);
      if (!validationIds.has(id)) continue;
      const ingredient = byId.get(id);
      if (!ingredient)
        throw bad(
          'Composition references a missing or archived ingredient.',
          'INGREDIENT_REFERENCE_INVALID',
          409,
        );
      const expected = VARIANT_UNIT_RULES[ingredient.baseUnit];
      if (
        !expected ||
        !isValidCanonicalIngredientQuantity(ingredient.dimension, c.quantityBaseUnits) ||
        expected.dimension !== ingredient.dimension
      )
        throw bad(
          'Composition quantity does not match the ingredient dimension.',
          'INGREDIENT_DIMENSION_MISMATCH',
        );
      if (requiredActiveIngredients.has(id) && ingredient.status !== 'active')
        throw bad(
          'Sellable variants require active ingredients.',
          'INGREDIENT_REFERENCE_INVALID',
          409,
        );
    }
  }
}
function assertActiveInvariant(product) {
  if (product.status !== 'active') return;
  const active = product.variants.filter((v) => v.status === 'active' && !v.archivedAt);
  if (!active.length || active.some((v) => !v.composition.length))
    throw bad(
      'Active products require active variants with composition.',
      'PRODUCT_NOT_SELLABLE',
      409,
    );
}
async function loadForMutation(id, expectedVersion, session) {
  const product = await Product.findOne({ _id: id, __v: expectedVersion }).session(session);
  if (!product) {
    if (!(await Product.exists({ _id: id }).session(session))) throw missing();
    throw conflict();
  }
  if (product.archivedAt)
    throw bad('Archived products cannot be edited.', 'RESOURCE_ARCHIVED', 409);
  return product;
}
async function persistMutation({
  id,
  expectedVersion,
  request,
  eventType = 'product',
  event,
  fields,
  mutate,
  referencePlan = () => ({}),
}) {
  try {
    return await withCatalogTransaction(async (session) => {
      const product = await loadForMutation(id, expectedVersion, session);
      const before = product.toObject();
      await mutate(product, session);
      assertActiveInvariant(product);
      await validateReferences({
        product,
        session,
        ...referencePlan({ product, before }),
      });
      product.updatedBy = actor(request);
      await product.save({ session });
      const auditVariantId =
        eventType === 'product_variant' && event.variantId === 'pending'
          ? product.variants.find(
              (variant) => !before.variants.some((old) => old.id === variant.id),
            )?.id
          : event.variantId;
      const targetId =
        eventType === 'product_variant' ? `${product._id}_${auditVariantId}` : product._id;
      await appendAudit(session, audit(request, eventType, targetId, event.name, fields));
      return safeProduct(product);
    });
  } catch (error) {
    if (error?.code === 11000) throw duplicate();
    if (error?.name === 'VersionError') throw conflict();
    if (error?.name === 'ValidationError' && /SKUs must be unique/u.test(error.message)) {
      throw new AppError(
        'Variant SKU is already reserved within this product.',
        409,
        'DUPLICATE_RESOURCE',
      );
    }
    throw error;
  }
}
function pageInfo(page, limit, totalItems) {
  return { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) };
}

export function createCatalogProductsService() {
  return {
    async createProduct({ input, request }) {
      try {
        return await withCatalogTransaction(async (session) => {
          const slug = await allocateCatalogSlug(input.name, async (value) =>
            Boolean(await Product.exists({ slug: value }).session(session)),
          );
          if (!slug) throw bad('Unable to reserve a unique product slug.', 'SLUG_UNAVAILABLE', 409);
          const product = new Product({
            ...input,
            normalizedName: normalizeCatalogName(input.name),
            slug,
            status: 'inactive',
            archivedAt: null,
            createdBy: actor(request),
            updatedBy: actor(request),
            variants: [],
          });
          for (const incoming of input.variants ?? []) {
            const comp = await canonicalComposition(incoming.composition ?? [], session);
            product.variants.push(variantFromInput(incoming, comp.normalized));
          }
          const ingredientIds = idsInVariants(product.variants);
          await validateReferences({
            product,
            session,
            categoryIds: [String(product.categoryId)],
            validateCategoryIds: [String(product.categoryId)],
            ingredientIds,
            validateIngredientIds: ingredientIds,
          });
          await product.save({ session });
          await appendAudit(
            session,
            audit(request, 'product', product._id, 'created', [
              'name',
              'categoryId',
              'type',
              'variants',
              'status',
            ]),
          );
          return safeProduct(product);
        });
      } catch (error) {
        if (error?.code === 11000) throw duplicate();
        throw error;
      }
    },
    async listProducts(query) {
      const page = query.page ?? 1;
      const limit = query.limit ?? CATALOG_LIMITS.defaultPageSize;
      const filter = {};
      if (!query.includeArchived) filter.archivedAt = null;
      if (query.status) filter.status = query.status;
      if (query.categoryId) filter.categoryId = oid(query.categoryId);
      if (query.type) filter.type = query.type;
      if (query.search)
        filter.normalizedName = new RegExp(escapeRegex(normalizeCatalogName(query.search)), 'u');
      const sort = { [query.sort ?? 'displayOrder']: query.direction === 'desc' ? -1 : 1, _id: 1 };
      const [docs, totalItems] = await Promise.all([
        Product.find(filter)
          .sort(sort)
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Product.countDocuments(filter),
      ]);
      return {
        data: docs.map((p) => {
          const item = safeProduct(p);
          item.variants = item.variants.map(({ composition, ...variant }) => variant);
          return item;
        }),
        pagination: pageInfo(page, limit, totalItems),
      };
    },
    async getProduct(id) {
      const p = await Product.findById(id);
      if (!p) throw missing();
      return safeProduct(p);
    },
    async updateProduct({ id, expectedVersion, input, request }) {
      return persistMutation({
        id,
        expectedVersion,
        request,
        event: { name: 'updated' },
        fields: Object.keys(input),
        referencePlan: ({ product, before }) => {
          const oldCategoryId = String(before.categoryId);
          const categoryId = String(product.categoryId);
          if (oldCategoryId === categoryId) return {};
          return {
            categoryIds: [oldCategoryId, categoryId],
            validateCategoryIds: [categoryId],
            requireActiveCategoryIds: product.status === 'active' ? [categoryId] : [],
          };
        },
        mutate: async (p) => {
          const nextType = input.type ?? p.type;
          if (input.type && input.type !== p.type && p.status !== 'inactive')
            throw bad(
              'Product type can change only while inactive.',
              'PRODUCT_TYPE_TRANSITION_INVALID',
              409,
            );
          if (
            input.type &&
            input.type !== p.type &&
            p.variants.some((v) => !v.archivedAt && v.composition.length === 0)
          )
            throw bad(
              'Product type change requires all non-archived variants to have valid composition.',
              'PRODUCT_TYPE_TRANSITION_INVALID',
              409,
            );
          Object.assign(p, input);
          if (input.name) p.normalizedName = normalizeCatalogName(input.name);
          p.type = nextType;
        },
      });
    },
    async setProductStatus({ id, expectedVersion, status, request }) {
      return persistMutation({
        id,
        expectedVersion,
        request,
        event: { name: status === 'active' ? 'activated' : 'deactivated' },
        fields: ['status'],
        referencePlan: ({ product, before }) => {
          const relevantVariants = (
            status === 'active' ? product.variants : before.variants
          ).filter((variant) => variant.status === 'active' && !variant.archivedAt);
          const ingredientIds = idsInVariants(relevantVariants);
          return {
            categoryIds: [String(product.categoryId)],
            validateCategoryIds: [String(product.categoryId)],
            requireActiveCategoryIds: status === 'active' ? [String(product.categoryId)] : [],
            ingredientIds,
            validateIngredientIds: status === 'active' ? ingredientIds : [],
            requireActiveIngredientIds: status === 'active' ? ingredientIds : [],
          };
        },
        mutate: (p) => {
          p.status = status;
        },
      });
    },
    async archiveProduct({ id, expectedVersion, request }) {
      await persistMutation({
        id,
        expectedVersion,
        request,
        event: { name: 'archived' },
        fields: ['archivedAt', 'status'],
        referencePlan: ({ product, before }) => ({
          categoryIds: [String(before.categoryId)],
          validateCategoryIds: [String(before.categoryId)],
          ingredientIds: idsInVariants(before.variants.filter((variant) => !variant.archivedAt)),
        }),
        mutate: (p) => {
          p.status = 'inactive';
          p.archivedAt = new Date();
        },
      });
    },
    async createVariant({ id, expectedVersion, input, request }) {
      return persistMutation({
        id,
        expectedVersion,
        request,
        eventType: 'product_variant',
        event: { name: 'created', variantId: 'pending' },
        fields: ['variants'],
        referencePlan: ({ product, before }) => {
          const previousIds = new Set(before.variants.map((variant) => variant.id));
          const added = product.variants.filter((variant) => !previousIds.has(variant.id));
          const ingredientIds = idsInVariants(added);
          return { ingredientIds, validateIngredientIds: ingredientIds };
        },
        mutate: async (p, session) => {
          if (p.variants.length >= CATALOG_LIMITS.variantsPerProduct)
            throw bad('Product variant limit reached.', 'VARIANT_LIMIT_REACHED', 409);
          const comp = await canonicalComposition(input.composition ?? [], session);
          const variant = variantFromInput(input, comp.normalized);
          p.variants.push(variant);
          p.markModified('variants');
        },
      });
    },
    async updateVariant({ id, variantId, expectedVersion, input, request }) {
      return persistMutation({
        id,
        expectedVersion,
        request,
        eventType: 'product_variant',
        event: { name: 'updated', variantId },
        fields: Object.keys(input),
        referencePlan: ({ product, before }) => {
          if (!Object.hasOwn(input, 'composition')) return {};
          const oldVariant = before.variants.find((variant) => variant.id === variantId);
          const newVariant = product.variants.find((variant) => variant.id === variantId);
          const ingredientIds = [
            ...idsInVariants(oldVariant ? [oldVariant] : []),
            ...idsInVariants(newVariant ? [newVariant] : []),
          ];
          const currentIds = idsInVariants(newVariant ? [newVariant] : []);
          const requireActiveIngredientIds = newVariant?.status === 'active' ? currentIds : [];
          return {
            ingredientIds,
            validateIngredientIds: currentIds,
            requireActiveIngredientIds,
          };
        },
        mutate: async (p, session) => {
          const v = p.variants.find((item) => item.id === variantId);
          if (!v) throw missing();
          if (v.archivedAt)
            throw bad('Archived variants cannot be edited.', 'RESOURCE_ARCHIVED', 409);
          if (input.composition) {
            const comp = await canonicalComposition(input.composition, session);
            v.composition = comp.normalized.map(({ ingredientId, quantityBaseUnits }) => ({
              ingredientId,
              quantityBaseUnits,
            }));
          }
          const changes = { ...input };
          delete changes.composition;
          if (changes.amount !== undefined || changes.unit !== undefined) {
            changes.amount ??= v.quantity.amount;
            changes.unit ??= v.quantity.unit;
            v.quantity = validateQuantity(changes.amount, changes.unit);
            delete changes.amount;
            delete changes.unit;
          }
          Object.assign(v, changes);
          if (v.status === 'active' && !v.archivedAt && v.composition.length === 0)
            throw bad(
              'Active variants require ingredient composition.',
              'VARIANT_NOT_SELLABLE',
              409,
            );
          p.markModified('variants');
        },
      });
    },
    async setVariantStatus({ id, variantId, expectedVersion, status, request }) {
      return persistMutation({
        id,
        expectedVersion,
        request,
        eventType: 'product_variant',
        event: { name: status === 'active' ? 'activated' : 'deactivated', variantId },
        fields: ['status'],
        referencePlan: ({ product }) => {
          const variant = product.variants.find((item) => item.id === variantId);
          const ingredientIds = idsInVariants(variant ? [variant] : []);
          return {
            ingredientIds,
            validateIngredientIds: status === 'active' ? ingredientIds : [],
            requireActiveIngredientIds: status === 'active' ? ingredientIds : [],
          };
        },
        mutate: (p) => {
          const v = p.variants.find((item) => item.id === variantId);
          if (!v) throw missing();
          if (v.archivedAt)
            throw bad('Archived variants cannot be restored.', 'RESOURCE_ARCHIVED', 409);
          if (status === 'active' && v.composition.length === 0)
            throw bad(
              'Active variants require ingredient composition.',
              'VARIANT_NOT_SELLABLE',
              409,
            );
          if (
            status === 'inactive' &&
            p.status === 'active' &&
            v.status === 'active' &&
            p.variants.filter((item) => item.status === 'active' && !item.archivedAt).length === 1
          )
            throw bad(
              'Deactivate the product before deactivating its last active variant.',
              'LAST_ACTIVE_VARIANT',
              409,
            );
          v.status = status;
          p.markModified('variants');
        },
      });
    },
    async archiveVariant({ id, variantId, expectedVersion, request }) {
      await persistMutation({
        id,
        expectedVersion,
        request,
        eventType: 'product_variant',
        event: { name: 'archived', variantId },
        fields: ['archivedAt', 'status'],
        referencePlan: ({ before }) => {
          const variant = before.variants.find((item) => item.id === variantId);
          return { ingredientIds: idsInVariants(variant ? [variant] : []) };
        },
        mutate: (p) => {
          const v = p.variants.find((item) => item.id === variantId);
          if (!v) throw missing();
          if (v.archivedAt) throw bad('Variant is already archived.', 'RESOURCE_ARCHIVED', 409);
          if (
            p.status === 'active' &&
            v.status === 'active' &&
            p.variants.filter((item) => item.status === 'active' && !item.archivedAt).length === 1
          )
            throw bad(
              'Deactivate the product before archiving its last active variant.',
              'LAST_ACTIVE_VARIANT',
              409,
            );
          v.status = 'inactive';
          v.archivedAt = new Date();
          p.markModified('variants');
        },
      });
    },
  };
}
