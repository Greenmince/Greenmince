import AuditLog from '../../models/AuditLog.js';
import Category from '../../models/Category.js';
import Ingredient from '../../models/Ingredient.js';
import MenuSchedule from '../../models/MenuSchedule.js';
import OrderingControl from '../../models/OrderingControl.js';
import Product from '../../models/Product.js';
import SchedulingFence from '../../models/SchedulingFence.js';
import {
  CATALOG_LIMITS,
  CATALOG_STATUS,
  VARIANT_UNIT_RULES,
} from '../../constants/catalog.constants.js';
import {
  MEAL_PERIODS,
  SCHEDULING_LIMITS,
  SCHEDULING_SLOTS,
} from '../../constants/scheduling.constants.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import { fenceCatalogReferences } from '../../utils/catalog/catalogReferences.js';
import { isValidCanonicalIngredientQuantity } from '../../utils/catalog/catalogRules.js';
import { AppError } from '../../utils/AppError.js';
import {
  assertBusinessDate,
  getBusinessWeekday,
  getBusinessDateTime,
  getNextBusinessDate,
  isBusinessDate,
  isFutureMenuDate,
  isWithinMenuPlanningHorizon,
} from '../../utils/scheduling/businessTime.js';
import {
  ensureSchedulingFence,
  writeSchedulingFence,
} from '../../utils/scheduling/schedulingCoordination.js';
import {
  evaluateHomepageAvailability,
  evaluateOrderingEligibility,
} from './orderingEligibility.js';

const retentionMs = 365 * 24 * 60 * 60 * 1000;
const fail = (message, status, code) => new AppError(message, status, code);
const conflict = () =>
  fail('Scheduling data changed; reload and retry.', 409, 'SCHEDULING_CONFLICT');
const notFound = () => fail('Scheduling resource not found.', 404, 'RESOURCE_NOT_FOUND');
const objectIdPattern = /^[a-f\d]{24}$/iu;

function isValidComposition(variant, ingredients, { requireActive = false } = {}) {
  if (
    !Array.isArray(variant.composition) ||
    variant.composition.length === 0 ||
    variant.composition.length > CATALOG_LIMITS.compositionRowsPerVariant
  )
    return false;
  const seen = new Set();
  return variant.composition.every((row) => {
    const ingredientId = String(row.ingredientId);
    const ingredient = ingredients.get(ingredientId);
    const unitRule = ingredient && VARIANT_UNIT_RULES[ingredient.baseUnit];
    if (
      seen.has(ingredientId) ||
      !ingredient ||
      !unitRule ||
      unitRule.dimension !== ingredient.dimension ||
      !isValidCanonicalIngredientQuantity(ingredient.dimension, row.quantityBaseUnits) ||
      (requireActive && ingredient.status !== CATALOG_STATUS.ACTIVE)
    )
      return false;
    seen.add(ingredientId);
    return true;
  });
}

function actorId(request) {
  return request.auth.user._id;
}

function versionProjection(document) {
  return document.__v;
}

function menuProjection(document, { internal = true } = {}) {
  const value = document.toObject ? document.toObject() : document;
  return {
    id: String(value._id),
    kind: value.kind,
    weekday: value.weekday ?? null,
    deliveryDate: value.deliveryDate ?? null,
    mealPeriod: value.mealPeriod,
    status: value.status,
    effective: value.effective,
    offerings: value.offerings.map((offering) => ({
      productId: String(offering.productId),
      variantId: offering.variantId,
      displayOrder: offering.displayOrder,
    })),
    customerMessage: value.customerMessage ?? null,
    ...(internal ? { internalReason: value.internalReason ?? null } : {}),
    publishedAt: value.publishedAt ?? null,
    createdBy: String(value.createdBy),
    updatedBy: String(value.updatedBy),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    version: versionProjection(value),
  };
}

function controlProjection(document) {
  const value = document.toObject ? document.toObject() : document;
  return {
    id: String(value._id),
    controlKey: value.controlKey,
    scope: value.scope,
    deliveryDate: value.deliveryDate ?? null,
    mealPeriod: value.mealPeriod ?? null,
    slot: value.slot ?? null,
    targetId: value.targetId ?? null,
    open: value.open,
    active: value.active,
    internalReason: value.internalReason ?? null,
    customerMessage: value.customerMessage ?? null,
    createdBy: String(value.createdBy),
    updatedBy: String(value.updatedBy),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    version: value.__v,
  };
}

function auditRecord({
  request,
  targetType,
  targetId,
  eventName,
  scope,
  previousState,
  newState,
  reason,
}) {
  const now = new Date();
  return {
    actorId: actorId(request),
    eventName,
    targetType,
    targetId: String(targetId),
    result: 'success',
    requestId: request.id,
    occurredAt: now,
    purgeAt: new Date(now.getTime() + retentionMs),
    metadata: {
      context: 'admin',
      affectedScope: scope,
      ...(previousState ? { previousState } : {}),
      ...(newState ? { newState } : {}),
      ...(reason ? { internalReason: reason } : {}),
    },
  };
}

async function audit(session, data) {
  await AuditLog.create([auditRecord(data)], { session });
}

async function transaction(work, expectedFenceVersion) {
  await ensureSchedulingFence();
  return withCatalogTransaction(async (session) => {
    await writeSchedulingFence(session, expectedFenceVersion);
    if (expectedFenceVersion !== undefined) {
      const current = await SchedulingFence.findById('scheduling').session(session).lean();
      if (current?.version !== expectedFenceVersion + 1) throw conflict();
    }
    return work(session);
  });
}

function menuTarget(input) {
  return input.kind === 'recurring'
    ? { kind: input.kind, weekday: input.weekday, mealPeriod: input.mealPeriod }
    : { kind: input.kind, deliveryDate: input.deliveryDate, mealPeriod: input.mealPeriod };
}

function menuScope(menu) {
  return menu.kind === 'recurring'
    ? `recurring:${menu.weekday}:${menu.mealPeriod}`
    : `date:${menu.deliveryDate}:${menu.mealPeriod}`;
}

function assertMenuDate(date, now, { futureOnly = true } = {}) {
  if (!isBusinessDate(date))
    throw fail('A valid Gregorian delivery date is required.', 400, 'INVALID_DELIVERY_DATE');
  if (!isWithinMenuPlanningHorizon(date, now)) {
    throw fail(
      'Menu date is outside the 90-day planning horizon.',
      400,
      'MENU_DATE_OUTSIDE_HORIZON',
    );
  }
  if (futureOnly && !isFutureMenuDate(date, now)) {
    throw fail('Menu changes apply to future delivery dates only.', 409, 'MENU_DATE_NOT_FUTURE');
  }
}

function assertReason(reason) {
  if (
    typeof reason !== 'string' ||
    reason.trim().length < 3 ||
    reason.trim().length > SCHEDULING_LIMITS.reasonLength
  ) {
    throw fail('A short internal reason is required.', 400, 'CLOSURE_REASON_REQUIRED');
  }
  return reason.trim();
}

function assertVersion(document, expectedVersion) {
  if (document.__v !== expectedVersion) throw conflict();
}

function assertEffectiveMenuWritable(menu, now) {
  if (menu.kind === 'date') assertMenuDate(menu.deliveryDate, now);
}

async function validateOfferings(
  offerings,
  mealPeriod,
  session,
  { requireActive = false, fence = false } = {},
) {
  if (!Array.isArray(offerings) || offerings.length > SCHEDULING_LIMITS.offeringsPerMenu) {
    throw fail('Menu offering count exceeds the supported limit.', 400, 'MENU_LIMIT_EXCEEDED');
  }
  const unique = new Set(offerings.map((item) => `${item.productId}:${item.variantId}`));
  if (unique.size !== offerings.length)
    throw fail('Duplicate menu selections are not allowed.', 400, 'DUPLICATE_MENU_SELECTION');
  const productIds = [...new Set(offerings.map((item) => String(item.productId)))].sort();
  const products = await Product.find({ _id: { $in: productIds } })
    .select('+referenceFence')
    .session(session)
    .lean();
  if (products.length !== productIds.length)
    throw fail('A menu product reference is unavailable.', 409, 'MENU_REFERENCE_INVALID');
  const byId = new Map(products.map((product) => [String(product._id), product]));
  const ingredientIds = new Set();
  const categoryIds = new Set();
  const primaryCategoryIds = new Set();
  for (const product of products) {
    if (product.archivedAt || (requireActive && product.status !== CATALOG_STATUS.ACTIVE)) {
      throw fail(
        'Menu publication requires active, non-archived products.',
        409,
        'MENU_PRODUCT_INELIGIBLE',
      );
    }
    if (product.orderingPolicy !== mealPeriod)
      throw fail(
        'Product ordering policy does not match the menu meal period.',
        409,
        'MENU_POLICY_MISMATCH',
      );
    if (product.categoryId) {
      categoryIds.add(String(product.categoryId));
      primaryCategoryIds.add(String(product.categoryId));
    }
    for (const placement of product.promotionalCategoryIds ?? [])
      categoryIds.add(String(placement));
  }
  for (const offering of offerings) {
    const product = byId.get(String(offering.productId));
    const variant = product.variants.find((candidate) => candidate.id === offering.variantId);
    if (
      !variant ||
      variant.archivedAt ||
      (requireActive && variant.status !== CATALOG_STATUS.ACTIVE)
    ) {
      throw fail('A menu selling variant is unavailable.', 409, 'MENU_VARIANT_INELIGIBLE');
    }
    if (!Array.isArray(variant.composition) || variant.composition.length === 0)
      throw fail(
        'Menu variants require valid ingredient composition.',
        409,
        'MENU_COMPOSITION_INVALID',
      );
    for (const component of variant.composition) ingredientIds.add(String(component.ingredientId));
  }
  const ingredients = await Ingredient.find({ _id: { $in: [...ingredientIds] } })
    .session(session)
    .lean();
  if (ingredients.length !== ingredientIds.size || ingredients.some((item) => item.archivedAt)) {
    throw fail('Menu ingredient composition is unavailable.', 409, 'MENU_COMPOSITION_INVALID');
  }
  const ingredientMap = new Map(ingredients.map((item) => [String(item._id), item]));
  for (const offering of offerings) {
    const variant = byId
      .get(String(offering.productId))
      .variants.find((item) => item.id === offering.variantId);
    if (!isValidComposition(variant, ingredientMap, { requireActive }))
      throw fail('Menu ingredient composition is unavailable.', 409, 'MENU_COMPOSITION_INVALID');
  }
  if (fence) {
    const categories = await Category.find({ _id: { $in: [...categoryIds] } })
      .select('_id parentId')
      .session(session)
      .lean();
    const allCategories = new Map(categories.map((item) => [String(item._id), item]));
    let cursor = [...categories];
    while (cursor.some((item) => item.parentId && !allCategories.has(String(item.parentId)))) {
      const missingIds = cursor
        .map((item) => item.parentId)
        .filter((id) => id && !allCategories.has(String(id)))
        .map(String);
      if (!missingIds.length) break;
      const parents = await Category.find({ _id: { $in: missingIds } })
        .select('_id parentId')
        .session(session)
        .lean();
      parents.forEach((item) => allCategories.set(String(item._id), item));
      cursor = parents;
    }
    for (const category of allCategories.values()) {
      if (category.parentId && primaryCategoryIds.has(String(category._id)))
        primaryCategoryIds.add(String(category.parentId));
    }
    const refs = await fenceCatalogReferences({
      categoryIds: [...allCategories.keys()],
      ingredientIds: [...ingredientIds],
      requireActiveCategoryIds: [...primaryCategoryIds],
      requireActiveIngredientIds: [...ingredientIds],
      session,
    });
    if (
      refs.categories.some(
        (item) =>
          primaryCategoryIds.has(String(item._id)) &&
          (item.archivedAt || item.status !== CATALOG_STATUS.ACTIVE),
      )
    ) {
      throw fail(
        'Menu publication requires active category paths.',
        409,
        'MENU_CATEGORY_INELIGIBLE',
      );
    }
    for (const product of products) {
      const locked = await Product.findOneAndUpdate(
        {
          _id: product._id,
          __v: product.__v,
          referenceFence: product.referenceFence,
          status: CATALOG_STATUS.ACTIVE,
          archivedAt: null,
        },
        { $inc: { referenceFence: 1 } },
        {
          session,
          runValidators: true,
          returnDocument: 'after',
          timestamps: false,
          catalogReferenceFence: true,
        },
      );
      if (!locked) throw conflict();
    }
  }
  return products;
}

function targetQuery(target) {
  return {
    kind: target.kind,
    weekday: target.weekday,
    deliveryDate: target.deliveryDate,
    mealPeriod: target.mealPeriod,
  };
}

function controlKeyFor(scope, values = {}) {
  return [scope, values.deliveryDate, values.mealPeriod, values.slot, values.targetId]
    .filter((part) => part !== undefined)
    .join(':');
}

function controlToRestriction(control) {
  if (!control.active || control.open) return null;
  if (control.scope === 'delivery_date') return { deliveryDate: control.deliveryDate };
  if (control.scope === 'delivery_slot')
    return { deliveryDate: control.deliveryDate, slot: control.slot };
  const scopeMap = {
    meals_date: 'meals_date',
    regular_date: 'regular_date',
    meal_date: 'meal_period',
    date_category: 'date_category',
    date_product: 'date_product',
    date_variant: 'date_variant',
  };
  const scope = scopeMap[control.scope];
  return scope
    ? {
        scope,
        enabled: false,
        deliveryDate: control.deliveryDate,
        mealPeriod: control.mealPeriod,
        targetId: control.targetId,
      }
    : null;
}

function validPersistedControl(control) {
  const hasDate = control.deliveryDate !== undefined;
  const hasMeal = control.mealPeriod !== undefined;
  const hasSlot = control.slot !== undefined;
  const hasTarget = control.targetId !== undefined;
  const dateValid = !hasDate || isBusinessDate(control.deliveryDate);
  const global = ['kitchen', 'new_orders', 'meal_period'].includes(control.scope);
  if (!dateValid) return false;
  if (control.scope === 'kitchen' || control.scope === 'new_orders') {
    return !hasDate && !hasMeal && !hasSlot && !hasTarget;
  }
  if (control.scope === 'meal_period') {
    return !hasDate && MEAL_PERIODS.includes(control.mealPeriod) && !hasSlot && !hasTarget;
  }
  if (
    control.scope === 'delivery_date' ||
    control.scope === 'meals_date' ||
    control.scope === 'regular_date'
  ) {
    return hasDate && !hasMeal && !hasSlot && !hasTarget;
  }
  if (control.scope === 'meal_date')
    return hasDate && MEAL_PERIODS.includes(control.mealPeriod) && !hasSlot && !hasTarget;
  if (control.scope === 'delivery_slot')
    return hasDate && SCHEDULING_SLOTS.includes(control.slot) && !hasMeal && !hasTarget;
  if (['date_category', 'date_product'].includes(control.scope))
    return hasDate && !hasMeal && !hasSlot && objectIdPattern.test(control.targetId ?? '');
  if (control.scope === 'date_variant')
    return (
      hasDate &&
      !hasMeal &&
      !hasSlot &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        control.targetId ?? '',
      )
    );
  if (control.scope === 'weekend_exception')
    return (
      hasDate &&
      [0, 6].includes(getBusinessWeekday(control.deliveryDate)) &&
      MEAL_PERIODS.includes(control.mealPeriod) &&
      !hasSlot &&
      !hasTarget &&
      control.open === true
    );
  return global;
}

export function createSchedulingAdminService() {
  return {
    async createMenuDraft({ input, request }) {
      const now = new Date();
      if (input.kind === 'date') assertMenuDate(input.deliveryDate, now);
      try {
        return await transaction(async (session) => {
          await validateOfferings(input.offerings, input.mealPeriod, session);
          const target = menuTarget(input);
          const document = await MenuSchedule.create(
            [
              {
                ...target,
                status: 'draft',
                effective: false,
                offerings: input.offerings,
                customerMessage: input.customerMessage,
                createdBy: actorId(request),
                updatedBy: actorId(request),
              },
            ],
            { session },
          );
          await audit(session, {
            request,
            targetType: 'menu_schedule',
            targetId: document[0]._id,
            eventName: 'admin.scheduling.menu_draft_created',
            scope: menuScope(document[0]),
            newState: 'draft',
          });
          return menuProjection(document[0]);
        });
      } catch (error) {
        if (error?.code === 11000) throw conflict();
        throw error;
      }
    },

    async listMenus(query) {
      const filter = {};
      if (query.kind) filter.kind = query.kind;
      if (query.mealPeriod) filter.mealPeriod = query.mealPeriod;
      if (query.status) filter.status = query.status;
      if (query.weekday !== undefined) filter.weekday = query.weekday;
      if (query.fromDate || query.toDate)
        filter.deliveryDate = {
          ...(query.fromDate ? { $gte: query.fromDate } : {}),
          ...(query.toDate ? { $lte: query.toDate } : {}),
        };
      const page = query.page ?? 1;
      const limit = query.limit ?? 50;
      const [documents, totalItems] = await Promise.all([
        MenuSchedule.find(filter)
          .sort({ deliveryDate: 1, weekday: 1, mealPeriod: 1, updatedAt: -1, _id: 1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        MenuSchedule.countDocuments(filter),
      ]);
      return {
        data: documents.map((item) => menuProjection(item)),
        pagination: { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) },
      };
    },

    async getMenu(id) {
      const item = await MenuSchedule.findById(id).select('+internalReason').lean();
      if (!item) throw notFound();
      return menuProjection(item);
    },

    async updateMenuDraft({ id, expectedVersion, input, request }) {
      return transaction(async (session) => {
        const current = await MenuSchedule.findById(id).session(session);
        if (!current) throw notFound();
        assertVersion(current, expectedVersion);
        if (!['draft', 'published'].includes(current.status))
          throw fail('This menu lifecycle state cannot be edited.', 409, 'MENU_LIFECYCLE_INVALID');
        assertEffectiveMenuWritable(current, new Date());
        const offerings =
          input.offerings ??
          current.offerings.map((item) => ({
            productId: String(item.productId),
            variantId: item.variantId,
            displayOrder: item.displayOrder,
          }));
        await validateOfferings(offerings, current.mealPeriod, session, {
          requireActive: current.status === 'published',
          fence: current.status === 'published',
        });
        const previous = current.status;
        if (input.offerings) current.offerings = offerings;
        if (Object.hasOwn(input, 'customerMessage'))
          current.customerMessage = input.customerMessage;
        current.updatedBy = actorId(request);
        await current.save({ session });
        await audit(session, {
          request,
          targetType: 'menu_schedule',
          targetId: current._id,
          eventName: 'admin.scheduling.menu_updated',
          scope: menuScope(current),
          previousState: previous,
          newState: current.status,
        });
        return menuProjection(current);
      });
    },

    async publishMenu({ id, expectedVersion, request }) {
      const now = new Date();
      return transaction(async (session) => {
        const current = await MenuSchedule.findById(id).session(session);
        if (!current) throw notFound();
        assertVersion(current, expectedVersion);
        if (current.status !== 'draft')
          throw fail('Only a draft menu can be published.', 409, 'MENU_LIFECYCLE_INVALID');
        assertEffectiveMenuWritable(current, now);
        if (current.offerings.length === 0)
          throw fail(
            'An empty menu cannot be published; withdraw the offering explicitly.',
            409,
            'EMPTY_MENU_NOT_PUBLISHABLE',
          );
        await validateOfferings(current.offerings, current.mealPeriod, session, {
          requireActive: true,
          fence: true,
        });
        const target = targetQuery(current);
        const prior = await MenuSchedule.findOne({ ...target, effective: true }).session(session);
        if (prior) {
          const previous = prior.status;
          prior.status = 'superseded';
          prior.effective = false;
          prior.updatedBy = actorId(request);
          await prior.save({ session });
          await audit(session, {
            request,
            targetType: 'menu_schedule',
            targetId: prior._id,
            eventName: 'admin.scheduling.menu_superseded',
            scope: menuScope(prior),
            previousState: previous,
            newState: 'superseded',
          });
        }
        current.status = 'published';
        current.effective = true;
        current.publishedAt = now;
        current.internalReason = undefined;
        current.updatedBy = actorId(request);
        await current.save({ session });
        await audit(session, {
          request,
          targetType: 'menu_schedule',
          targetId: current._id,
          eventName: 'admin.scheduling.menu_published',
          scope: menuScope(current),
          previousState: 'draft',
          newState: 'published',
        });
        return menuProjection(current);
      });
    },

    async withdrawMenu({ id, expectedVersion, reason, request }) {
      const internalReason = assertReason(reason);
      return transaction(async (session) => {
        const current = await MenuSchedule.findById(id).select('+internalReason').session(session);
        if (!current) throw notFound();
        assertVersion(current, expectedVersion);
        if (!['draft', 'published'].includes(current.status))
          throw fail(
            'This menu lifecycle state cannot be withdrawn.',
            409,
            'MENU_LIFECYCLE_INVALID',
          );
        assertEffectiveMenuWritable(current, new Date());
        const previous = current.status;
        current.status = 'withdrawn';
        current.effective = previous === 'published';
        current.internalReason = internalReason;
        current.updatedBy = actorId(request);
        await current.save({ session });
        await audit(session, {
          request,
          targetType: 'menu_schedule',
          targetId: current._id,
          eventName: 'admin.scheduling.menu_withdrawn',
          scope: menuScope(current),
          previousState: previous,
          newState: 'withdrawn',
          reason: internalReason,
        });
        return menuProjection(current);
      });
    },

    async getEffectiveMenu({ deliveryDate, mealPeriod }) {
      assertBusinessDate(deliveryDate, 'deliveryDate');
      const dateSpecific = await MenuSchedule.findOne({
        kind: 'date',
        deliveryDate,
        mealPeriod,
        effective: true,
      }).lean();
      let source = dateSpecific;
      if (!source) {
        const weekday = getBusinessWeekday(deliveryDate);
        source = await MenuSchedule.findOne({
          kind: 'recurring',
          weekday,
          mealPeriod,
          status: 'published',
          effective: true,
        }).lean();
      }
      if (!source || source.status === 'withdrawn') {
        return {
          resolved: true,
          published: false,
          eligible: false,
          source: source ? 'date_override_withdrawn' : 'none',
          customerMessage: source?.customerMessage ?? null,
          deliveryDate,
          mealPeriod,
          offerings: [],
        };
      }
      const products = await Product.find({
        _id: { $in: source.offerings.map((item) => item.productId) },
      }).lean();
      const byId = new Map(products.map((item) => [String(item._id), item]));
      const primaryIds = [
        ...new Set(
          products.flatMap((item) => [
            String(item.categoryId),
            ...(item.promotionalCategoryIds ?? []).map(String),
          ]),
        ),
      ];
      const primaryCategories = await Category.find({ _id: { $in: primaryIds } })
        .select('_id parentId status archivedAt customerVisible orderAcceptanceEnabled')
        .lean();
      const categoryMap = new Map(primaryCategories.map((item) => [String(item._id), item]));
      const parentIds = [
        ...new Set(
          primaryCategories
            .map((item) => item.parentId)
            .filter(Boolean)
            .map(String),
        ),
      ];
      if (parentIds.length) {
        const parents = await Category.find({ _id: { $in: parentIds } })
          .select('_id parentId status archivedAt customerVisible orderAcceptanceEnabled')
          .lean();
        parents.forEach((item) => categoryMap.set(String(item._id), item));
      }
      const selectedIngredientIds = new Set();
      for (const selection of source.offerings) {
        const product = byId.get(String(selection.productId));
        const variant = product?.variants?.find((item) => item.id === selection.variantId);
        for (const component of variant?.composition ?? [])
          selectedIngredientIds.add(String(component.ingredientId));
      }
      const ingredients = await Ingredient.find({
        _id: { $in: [...selectedIngredientIds] },
        status: CATALOG_STATUS.ACTIVE,
        archivedAt: null,
      })
        .select('_id dimension baseUnit status')
        .lean();
      const activeIngredients = new Map(ingredients.map((item) => [String(item._id), item]));
      const offerings = [];
      for (const selected of source.offerings) {
        const product = byId.get(String(selected.productId));
        const variant = product?.variants?.find((item) => item.id === selected.variantId);
        if (
          !product ||
          product.archivedAt ||
          product.status !== CATALOG_STATUS.ACTIVE ||
          product.orderingPolicy !== mealPeriod ||
          !variant ||
          variant.archivedAt ||
          variant.status !== CATALOG_STATUS.ACTIVE ||
          !variant.composition?.length
        )
          continue;
        const category = categoryMap.get(String(product.categoryId));
        const parent = category?.parentId ? categoryMap.get(String(category.parentId)) : null;
        const categoryPath = [parent, category].filter(Boolean);
        if (
          !category ||
          category.archivedAt ||
          category.status !== CATALOG_STATUS.ACTIVE ||
          categoryPath.some((item) => item.archivedAt || item.status !== CATALOG_STATUS.ACTIVE)
        )
          continue;
        if (!isValidComposition(variant, activeIngredients, { requireActive: true })) continue;
        const promotionalPlacements = (product.promotionalCategoryIds ?? []).map((categoryId) => {
          const promotion = categoryMap.get(String(categoryId));
          const promotionParent = promotion?.parentId
            ? categoryMap.get(String(promotion.parentId))
            : null;
          return {
            categoryPath: [promotionParent, promotion].filter(Boolean).map((item) => ({
              _id: String(item._id),
              status: item.status,
              archivedAt: item.archivedAt,
              customerVisible: item.customerVisible,
              orderAcceptanceEnabled: item.orderAcceptanceEnabled,
            })),
          };
        });
        const customerVisible =
          categoryPath.every((item) => item.customerVisible !== false) ||
          promotionalPlacements.some(
            (placement) =>
              placement.categoryPath.length > 0 &&
              placement.categoryPath.every(
                (item) =>
                  item.status === CATALOG_STATUS.ACTIVE &&
                  !item.archivedAt &&
                  item.customerVisible !== false,
              ),
          );
        offerings.push({
          productId: String(product._id),
          variantId: variant.id,
          productName: product.name,
          variantName: variant.name,
          dietaryClassification: product.dietaryClassification,
          pricePaise: variant.pricePaise,
          displayOrder: selected.displayOrder,
          customerVisible,
          promotionalPlacements,
          primaryCategoryPath: categoryPath.map((item) => ({
            _id: String(item._id),
            status: item.status,
            archivedAt: item.archivedAt,
            customerVisible: item.customerVisible,
            orderAcceptanceEnabled: item.orderAcceptanceEnabled,
          })),
          product: {
            _id: String(product._id),
            type: product.type,
            orderingPolicy: product.orderingPolicy,
            allowedDeliverySlots: product.allowedDeliverySlots,
            status: product.status,
            archivedAt: product.archivedAt,
            orderAcceptanceEnabled: product.orderAcceptanceEnabled,
            catalogAvailability: product.catalogAvailability,
          },
          variant: {
            id: variant.id,
            status: variant.status,
            archivedAt: variant.archivedAt,
            orderAcceptanceEnabled: variant.orderAcceptanceEnabled,
          },
        });
      }
      offerings.sort(
        (a, b) =>
          a.displayOrder - b.displayOrder ||
          a.productId.localeCompare(b.productId) ||
          a.variantId.localeCompare(b.variantId),
      );
      return {
        resolved: true,
        published: true,
        eligible: offerings.length > 0,
        source: source.kind,
        customerMessage: source.customerMessage ?? null,
        deliveryDate,
        mealPeriod,
        version: source.__v,
        offerings,
      };
    },

    async listControls(query) {
      const filter = {};
      if (query.deliveryDate) filter.deliveryDate = query.deliveryDate;
      if (query.scope) filter.scope = query.scope;
      if (query.active !== undefined) filter.active = query.active;
      const page = query.page ?? 1;
      const limit = query.limit ?? 50;
      const [docs, totalItems] = await Promise.all([
        OrderingControl.find(filter)
          .sort({ deliveryDate: 1, scope: 1, controlKey: 1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .select('+internalReason')
          .lean(),
        OrderingControl.countDocuments(filter),
      ]);
      return {
        data: docs.map(controlProjection),
        pagination: { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) },
      };
    },

    async getControl(id) {
      const item = await OrderingControl.findById(id).select('+internalReason').lean();
      if (!item) throw notFound();
      return controlProjection(item);
    },

    async setGlobalControls({ input, expectedVersion, request }) {
      const closures = [];
      for (const [key, value] of Object.entries(input)) {
        if (key === 'reason' || key === 'customerMessage') continue;
        if (typeof value === 'boolean' && value === false) closures.push(key);
        if (key === 'mealPeriodAcceptance')
          for (const [period, open] of Object.entries(value))
            if (open === false) closures.push(`meal:${period}`);
      }
      const reason = closures.length ? assertReason(input.reason) : undefined;
      const specs = [];
      if (input.kitchenOperating !== undefined)
        specs.push({ scope: 'kitchen', open: input.kitchenOperating });
      if (input.newOrderAcceptance !== undefined)
        specs.push({ scope: 'new_orders', open: input.newOrderAcceptance });
      for (const [mealPeriod, open] of Object.entries(input.mealPeriodAcceptance ?? {}))
        specs.push({ scope: 'meal_period', mealPeriod, open });
      return transaction(async (session) => {
        const changed = [];
        for (const spec of specs) {
          const controlKey = controlKeyFor(spec.scope, spec);
          let item = await OrderingControl.findOne({ controlKey })
            .select('+internalReason')
            .session(session);
          const previous = item ? (item.open ? 'open' : 'closed') : 'default_open';
          if (!item)
            [item] = await OrderingControl.create(
              [
                {
                  controlKey,
                  ...spec,
                  active: true,
                  ...(reason ? { internalReason: reason } : {}),
                  ...(input.customerMessage ? { customerMessage: input.customerMessage } : {}),
                  createdBy: actorId(request),
                  updatedBy: actorId(request),
                },
              ],
              { session },
            );
          else {
            item.open = spec.open;
            item.active = true;
            item.internalReason = reason;
            if (Object.hasOwn(input, 'customerMessage'))
              item.customerMessage = input.customerMessage;
            item.updatedBy = actorId(request);
            await item.save({ session });
          }
          await audit(session, {
            request,
            targetType: 'ordering_control',
            targetId: item._id,
            eventName: 'admin.scheduling.global_control_changed',
            scope: controlKey,
            previousState: previous,
            newState: spec.open ? 'open' : 'closed',
            reason,
          });
          changed.push(controlProjection(item));
        }
        return changed;
      }, expectedVersion);
    },

    async createRestriction({ input, request }) {
      const now = new Date();
      assertBusinessDate(input.deliveryDate, 'deliveryDate');
      if (input.deliveryDate < getBusinessDateTime(now).businessDate) {
        throw fail(
          'Operational controls cannot target past delivery dates.',
          409,
          'CONTROL_DATE_IN_PAST',
        );
      }
      if (
        input.scope === 'weekend_exception' &&
        ![0, 6].includes(getBusinessWeekday(input.deliveryDate))
      )
        throw fail(
          'Weekend exceptions must target Saturday or Sunday.',
          400,
          'WEEKEND_DATE_REQUIRED',
        );
      const internalReason =
        input.scope !== 'weekend_exception' && input.open !== true
          ? assertReason(input.reason)
          : undefined;
      const spec = { ...input };
      delete spec.reason;
      delete spec.scope;
      delete spec.open;
      const target = {
        scope: input.scope,
        ...spec,
        open: input.open ?? false,
        active: true,
        ...(internalReason ? { internalReason } : {}),
        customerMessage: input.customerMessage,
        createdBy: actorId(request),
        updatedBy: actorId(request),
      };
      target.controlKey = controlKeyFor(target.scope, target);
      return transaction(async (session) => {
        await validateControlTarget(target, session);
        const [item] = await OrderingControl.create([target], { session });
        await audit(session, {
          request,
          targetType:
            target.scope === 'weekend_exception' ? 'weekend_exception' : 'ordering_control',
          targetId: item._id,
          eventName:
            target.scope === 'weekend_exception'
              ? 'admin.scheduling.weekend_exception_created'
              : 'admin.scheduling.restriction_created',
          scope: target.controlKey,
          newState:
            target.scope === 'weekend_exception' ? 'enabled' : target.open ? 'open' : 'closed',
          reason: internalReason,
        });
        return controlProjection(item);
      }).catch((error) => {
        if (error?.code === 11000)
          throw fail(
            'An equivalent scheduling control already exists.',
            409,
            'DUPLICATE_SCHEDULING_CONTROL',
          );
        throw error;
      });
    },

    async updateControl({ id, expectedVersion, input, request, weekend = false }) {
      const now = new Date();
      const internalReason =
        input.open === false || input.active === false ? assertReason(input.reason) : undefined;
      return transaction(async (session) => {
        const item = await OrderingControl.findById(id).select('+internalReason').session(session);
        if (
          !item ||
          (weekend && item.scope !== 'weekend_exception') ||
          (!weekend && item.scope === 'weekend_exception')
        )
          throw notFound();
        assertVersion(item, expectedVersion);
        if (item.deliveryDate && item.deliveryDate < getBusinessDateTime(now).businessDate) {
          throw fail(
            'Operational controls cannot target past delivery dates.',
            409,
            'CONTROL_DATE_IN_PAST',
          );
        }
        const previous =
          item.scope === 'weekend_exception'
            ? item.active
              ? 'enabled'
              : 'revoked'
            : item.open
              ? 'open'
              : 'closed';
        if (input.open !== undefined) item.open = input.open;
        if (input.active !== undefined) item.active = input.active;
        if (internalReason) item.internalReason = internalReason;
        else if (input.open === true || input.active === true) item.internalReason = undefined;
        if (Object.hasOwn(input, 'customerMessage')) item.customerMessage = input.customerMessage;
        item.updatedBy = actorId(request);
        await item.save({ session });
        const next =
          item.scope === 'weekend_exception'
            ? item.active
              ? 'enabled'
              : 'revoked'
            : item.open
              ? 'open'
              : 'closed';
        await audit(session, {
          request,
          targetType: item.scope === 'weekend_exception' ? 'weekend_exception' : 'ordering_control',
          targetId: item._id,
          eventName:
            item.scope === 'weekend_exception'
              ? 'admin.scheduling.weekend_exception_changed'
              : 'admin.scheduling.restriction_changed',
          scope: item.controlKey,
          previousState: previous,
          newState: next,
          reason: internalReason,
        });
        return controlProjection(item);
      });
    },

    async resolveOperationalSnapshot({ deliveryDate, session } = {}) {
      assertBusinessDate(deliveryDate, 'deliveryDate');
      const fenceBeforeQuery = SchedulingFence.findById('scheduling');
      if (session) fenceBeforeQuery.session(session);
      const initialFence = await fenceBeforeQuery.lean();
      const query = OrderingControl.find({
        $or: [{ scope: { $in: ['kitchen', 'new_orders', 'meal_period'] } }, { deliveryDate }],
      }).select('scope deliveryDate mealPeriod slot targetId open active customerMessage');
      if (session) query.session(session);
      const docs = await query.lean();
      const state = {
        resolved: true,
        kitchenOperating: true,
        newOrderAcceptance: true,
        mealPeriodAcceptance: { breakfast: true, lunch: true, dinner: true },
        deliveryDateClosures: [],
        deliverySlotClosures: [],
        scopedRestrictions: [],
      };
      const exceptions = [];
      const customerMessages = [];
      const publicMessageScopes = new Set([
        'kitchen',
        'new_orders',
        'meal_period',
        'delivery_date',
        'meals_date',
        'meal_date',
        'regular_date',
        'delivery_slot',
      ]);
      for (const item of docs) {
        if (typeof item.active !== 'boolean' || typeof item.open !== 'boolean') {
          state.resolved = false;
          continue;
        }
        if (
          ![
            'kitchen',
            'new_orders',
            'meal_period',
            'delivery_date',
            'meals_date',
            'meal_date',
            'regular_date',
            'delivery_slot',
            'date_category',
            'date_product',
            'date_variant',
            'weekend_exception',
          ].includes(item.scope)
        ) {
          state.resolved = false;
          continue;
        }
        if (!validPersistedControl(item)) {
          state.resolved = false;
          continue;
        }
        if (!item.active) continue;
        if (item.open === false && item.customerMessage && publicMessageScopes.has(item.scope))
          customerMessages.push(item.customerMessage);
        if (item.scope === 'kitchen') state.kitchenOperating = item.open;
        else if (item.scope === 'new_orders') state.newOrderAcceptance = item.open;
        else if (item.scope === 'meal_period') {
          if (!MEAL_PERIODS.includes(item.mealPeriod) || item.deliveryDate !== undefined) {
            state.resolved = false;
          } else state.mealPeriodAcceptance[item.mealPeriod] = item.open;
        } else if (item.scope === 'weekend_exception') {
          if (
            !MEAL_PERIODS.includes(item.mealPeriod) ||
            !isBusinessDate(item.deliveryDate) ||
            ![0, 6].includes(getBusinessWeekday(item.deliveryDate)) ||
            item.open !== true
          )
            state.resolved = false;
          else
            exceptions.push({
              deliveryDate: item.deliveryDate,
              mealPeriod: item.mealPeriod,
              enabled: true,
            });
        } else if (item.deliveryDate === deliveryDate) {
          if (item.scope === 'delivery_date' && !item.open)
            state.deliveryDateClosures.push(deliveryDate);
          else if (item.scope === 'delivery_slot' && !item.open)
            state.deliverySlotClosures.push({ deliveryDate, slot: item.slot });
          else if (item.active) {
            const restriction = controlToRestriction(item);
            if (restriction) state.scopedRestrictions.push(restriction);
          }
        }
      }
      const fenceQuery = SchedulingFence.findById('scheduling');
      if (session) fenceQuery.session(session);
      const fence = await fenceQuery.lean();
      const initialVersion = initialFence?.version ?? 0;
      const finalVersion = fence?.version ?? 0;
      if (
        !Number.isSafeInteger(initialVersion) ||
        !Number.isSafeInteger(finalVersion) ||
        initialVersion !== finalVersion
      )
        return {
          operational: { ...state, resolved: false },
          weekendMealExceptions: [],
          coordinationVersion: null,
          customerMessages: [],
        };
      return {
        operational: state,
        weekendMealExceptions: exceptions,
        coordinationVersion: finalVersion,
        customerMessages: [...new Set(customerMessages)].slice(0, 10),
      };
    },

    async getSchedulingCoordinationVersion() {
      const fence = await SchedulingFence.findById('scheduling').lean();
      if (fence && !Number.isSafeInteger(fence.version)) return null;
      return fence?.version ?? 0;
    },

    async evaluateProductsForDelivery({
      selections,
      deliveryDate,
      now = new Date(),
      evaluationMode = 'daily',
    }) {
      assertBusinessDate(deliveryDate, 'deliveryDate');
      if (!Array.isArray(selections) || selections.length > 5000) {
        throw fail(
          'Availability batch exceeds the supported limit.',
          400,
          'AVAILABILITY_LIMIT_EXCEEDED',
        );
      }
      const productIds = [...new Set(selections.map((item) => String(item.productId)))];
      const products = await Product.find({ _id: { $in: productIds } }).lean();
      const productById = new Map(products.map((item) => [String(item._id), item]));
      const categoryIds = [
        ...new Set(
          products.flatMap((item) => [
            String(item.categoryId),
            ...(item.promotionalCategoryIds ?? []).map(String),
          ]),
        ),
      ];
      const firstCategories = await Category.find({ _id: { $in: categoryIds } })
        .select('_id parentId status archivedAt customerVisible orderAcceptanceEnabled')
        .lean();
      const parentIds = [
        ...new Set(
          firstCategories
            .map((item) => item.parentId)
            .filter(Boolean)
            .map(String),
        ),
      ];
      const parentCategories = parentIds.length
        ? await Category.find({ _id: { $in: parentIds } })
            .select('_id parentId status archivedAt customerVisible orderAcceptanceEnabled')
            .lean()
        : [];
      const categories = new Map(
        [...firstCategories, ...parentCategories].map((item) => [String(item._id), item]),
      );
      const { operational, weekendMealExceptions } = await this.resolveOperationalSnapshot({
        deliveryDate,
      });
      const effectiveMenus = new Map();
      for (const period of MEAL_PERIODS) {
        effectiveMenus.set(
          period,
          await this.getEffectiveMenu({ deliveryDate, mealPeriod: period }),
        );
      }
      return selections.map((selection) => {
        const product = productById.get(String(selection.productId));
        const variant = product?.variants?.find((item) => item.id === selection.variantId);
        if (!product || !variant) return null;
        const pathFor = (id) => {
          const path = [];
          let category = categories.get(String(id));
          while (category && path.length < 2) {
            path.unshift(category);
            category = category.parentId ? categories.get(String(category.parentId)) : null;
          }
          return path;
        };
        const primaryCategoryPath = pathFor(product.categoryId);
        const promotionalPlacements = (product.promotionalCategoryIds ?? []).map((id) => ({
          categoryPath: pathFor(id),
        }));
        const mealPeriod = product.orderingPolicy === 'regular' ? null : product.orderingPolicy;
        let menu;
        if (mealPeriod) {
          const effectiveMenu = effectiveMenus.get(mealPeriod);
          const eligible = effectiveMenu.offerings.some(
            (item) => item.productId === String(product._id) && item.variantId === variant.id,
          );
          menu = {
            resolved: effectiveMenu.resolved === true,
            published: effectiveMenu.published === true,
            eligible,
            deliveryDate,
            mealPeriod,
            productId: String(product._id),
            variantId: variant.id,
          };
        }
        return evaluateOrderingEligibility({
          now,
          deliveryDate,
          product,
          variant,
          primaryCategoryPath,
          promotionalPlacements,
          operational,
          weekendMealExceptions,
          menu,
          selectedSlot: selection.slot,
          evaluationMode,
        });
      });
    },

    async evaluateProductForDelivery({
      productId,
      variantId,
      deliveryDate,
      mealPeriod,
      selectedSlot,
      now = new Date(),
    }) {
      assertBusinessDate(deliveryDate, 'deliveryDate');
      const product = await Product.findById(productId).select('_id').lean();
      if (!product) throw notFound();
      const [result] = await this.evaluateProductsForDelivery({
        selections: [{ productId, variantId, ...(selectedSlot ? { slot: selectedSlot } : {}) }],
        deliveryDate,
        now,
      });
      if (!result) throw notFound();
      return result;
    },

    async evaluateHomepageStatus({ now = new Date() } = {}) {
      const deliveryDate = getNextBusinessDate(now);
      const operationalSnapshot = await this.resolveOperationalSnapshot({ deliveryDate });
      const { operational, weekendMealExceptions } = operationalSnapshot;
      const mealAvailability = { resolved: true };
      const mealVisibility = {};
      for (const period of MEAL_PERIODS) {
        const menuResult = await this.getEffectiveMenu({ deliveryDate, mealPeriod: period });
        if (!menuResult.resolved) mealAvailability.resolved = false;
        const weekendDate = [0, 6].includes(getBusinessWeekday(deliveryDate));
        const weekendEnabled = weekendMealExceptions.some(
          (exception) =>
            exception.deliveryDate === deliveryDate &&
            exception.mealPeriod === period &&
            exception.enabled,
        );
        mealVisibility[period] =
          menuResult.offerings.some((item) => item.customerVisible) &&
          (!weekendDate || weekendEnabled);
        let eligible = false;
        for (const item of menuResult.offerings) {
          const result = evaluateOrderingEligibility({
            now,
            deliveryDate,
            product: item.product,
            variant: item.variant,
            primaryCategoryPath: item.primaryCategoryPath,
            operational,
            weekendMealExceptions,
            promotionalPlacements: item.promotionalPlacements,
            menu: {
              resolved: true,
              published: menuResult.published,
              eligible: true,
              deliveryDate,
              mealPeriod: period,
              productId: item.productId,
              variantId: item.variantId,
            },
          });
          if (result.eligible) {
            eligible = true;
            break;
          }
        }
        mealAvailability[period] = eligible;
      }
      const status = evaluateHomepageAvailability({
        now,
        operational,
        weekendMealExceptions,
        mealAvailability,
      });
      return {
        ...status,
        mealPeriodEligibility: mealAvailability,
        mealPeriodVisibility: mealVisibility,
        publicMessages: operationalSnapshot.customerMessages ?? [],
      };
    },
  };
}

async function validateControlTarget(control, session) {
  if (control.scope === 'date_category') {
    if (!objectIdPattern.test(control.targetId))
      throw fail('Invalid category target.', 400, 'INVALID_CONTROL_TARGET');
    if (!(await Category.exists({ _id: control.targetId }).session(session))) throw notFound();
  }
  if (control.scope === 'date_product') {
    if (!objectIdPattern.test(control.targetId))
      throw fail('Invalid product target.', 400, 'INVALID_CONTROL_TARGET');
    if (!(await Product.exists({ _id: control.targetId }).session(session))) throw notFound();
  }
  if (control.scope === 'date_variant') {
    const product = await Product.findOne({ 'variants.id': control.targetId })
      .session(session)
      .lean();
    if (!product) throw notFound();
  }
}
