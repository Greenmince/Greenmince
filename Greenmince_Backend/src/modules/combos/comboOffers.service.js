import mongoose from 'mongoose';
import ComboOffer from '../../models/ComboOffer.js';
import VariantCapacityLimit from '../../models/VariantCapacityLimit.js';
import Product from '../../models/Product.js';
import Category from '../../models/Category.js';
import AuditLog from '../../models/AuditLog.js';
import CatalogHierarchyFence from '../../models/CatalogHierarchyFence.js';
import SchedulingFence from '../../models/SchedulingFence.js';
import { COMBO_LIMITS } from '../../constants/catalog.constants.js';
import { SCHEDULING_SLOTS } from '../../constants/scheduling.constants.js';
import {
  getNextBusinessDate,
  getDeliverySlotBoundaries,
} from '../../utils/scheduling/businessTime.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import {
  ensureSchedulingFence,
  writeSchedulingFence,
} from '../../utils/scheduling/schedulingCoordination.js';
import { createCatalogPublicService } from '../catalog/catalogPublic.service.js';
import { createSchedulingAdminService } from '../scheduling/schedulingAdmin.service.js';
import { AppError } from '../../utils/AppError.js';

const fail = (message, status, code) => new AppError(message, status, code);
const projection = (d) => ({
  id: d.comboId,
  slug: d.slug,
  name: d.name,
  description: d.description,
  pricePaise: d.pricePaise,
  components: d.components.map((c) => ({
    productId: String(c.productId),
    variantId: c.variantId,
    quantity: c.quantity,
  })),
  presentationStyle: d.presentationStyle,
  displayOrder: d.displayOrder,
  status: d.status,
  available: d.available,
  archivedAt: d.archivedAt ?? null,
  version: d.__v,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
});
const publicProjection = (d) => ({
  id: d.comboId,
  slug: d.slug,
  name: d.name,
  description: d.description,
  pricePaise: d.pricePaise,
  presentationStyle: d.presentationStyle,
  displayOrder: d.displayOrder,
});
const fixed = { breakfast: 'morning', lunch: 'noon', dinner: 'evening' };
const capacityLookupBatchSize = 90;

export function createComboOffersService({
  catalogService = createCatalogPublicService(),
  schedulingService = createSchedulingAdminService(),
  clock = () => new Date(),
} = {}) {
  async function validateComponents(components, session, { activation = false } = {}) {
    const ids = [...new Set(components.map((c) => String(c.productId)))].map(
      (id) => new mongoose.Types.ObjectId(id),
    );
    const products = await Product.find({ _id: { $in: ids }, archivedAt: null })
      .session(session)
      .lean();
    const byId = new Map(products.map((p) => [String(p._id), p]));
    const directIds = products.flatMap((p) => [p.categoryId, ...(p.promotionalCategoryIds ?? [])]);
    const categories = await Category.find({ _id: { $in: directIds } })
      .session(session)
      .select('_id parentId status archivedAt customerVisible')
      .lean();
    const parents = await Category.find({
      _id: { $in: categories.map((c) => c.parentId).filter(Boolean) },
    })
      .session(session)
      .select('_id parentId status archivedAt customerVisible')
      .lean();
    const categoryMap = new Map([...categories, ...parents].map((c) => [String(c._id), c]));
    const common = new Set(SCHEDULING_SLOTS);
    for (const c of components) {
      const p = byId.get(String(c.productId));
      if (!p)
        throw fail('Combo component product is unavailable.', 409, 'INVALID_PRODUCT_REFERENCE');
      const v = p.variants.find((item) => item.id === c.variantId);
      if (!v)
        throw fail(
          'Combo component variant does not belong to its product.',
          409,
          'INVALID_VARIANT_REFERENCE',
        );
      const fixedSlot = fixed[p.orderingPolicy];
      const configured = p.allowedDeliverySlots ?? SCHEDULING_SLOTS;
      const slots = fixedSlot ? (configured.includes(fixedSlot) ? [fixedSlot] : []) : configured;
      for (const slot of [...common]) if (!slots.includes(slot)) common.delete(slot);
      if (activation) {
        if (p.status !== 'active' || p.archivedAt || v.status !== 'active' || v.archivedAt)
          throw fail(
            'Combo activation requires active products and variants.',
            409,
            'ACTIVATION_NOT_READY',
          );
        const pathVisible = (categoryId) => {
          let category = categoryMap.get(String(categoryId));
          let visible = true;
          let depth = 0;
          while (category && depth < 2) {
            if (
              category.status !== 'active' ||
              category.archivedAt ||
              category.customerVisible === false
            )
              visible = false;
            category = category.parentId ? categoryMap.get(String(category.parentId)) : null;
            depth += 1;
          }
          return visible;
        };
        if (!pathVisible(p.categoryId) && !(p.promotionalCategoryIds ?? []).some(pathVisible))
          throw fail(
            'Combo activation requires a customer-visible category placement.',
            409,
            'ACTIVATION_NOT_READY',
          );
      }
    }
    if (activation && components.length < 2)
      throw fail('Active combos require at least two components.', 409, 'ACTIVATION_NOT_READY');
    if (activation && !common.size)
      throw fail(
        'Combo components have no structurally common delivery slot.',
        409,
        'STRUCTURAL_SLOTS_INCOMPATIBLE',
      );
    return [...common];
  }
  async function mutate({ id, expectedVersion, input, request, create = false }) {
    await ensureSchedulingFence();
    try {
      return await withCatalogTransaction(async (session) => {
        const fence = await SchedulingFence.findById('scheduling').session(session).lean();
        await writeSchedulingFence(session, fence?.version ?? 0);
        await CatalogHierarchyFence.updateOne(
          { _id: 'category-hierarchy' },
          { $inc: { version: 1 } },
          { upsert: true, session, runValidators: true },
        );
        let doc;
        if (create)
          doc = new ComboOffer({
            ...input,
            createdBy: request.auth.user._id,
            updatedBy: request.auth.user._id,
          });
        else {
          doc = await ComboOffer.findOne({ comboId: id }).session(session);
          if (!doc) throw fail('Combo offer not found.', 404, 'RESOURCE_NOT_FOUND');
          if (doc.__v !== expectedVersion)
            throw fail('Combo offer changed; reload and retry.', 409, 'VERSION_CONFLICT');
          const transitions = {
            draft: ['draft', 'active', 'archived'],
            active: ['active', 'archived'],
            archived: ['archived'],
          };
          if (input.status && !transitions[doc.status]?.includes(input.status))
            throw fail(
              'Combo lifecycle transition is not allowed.',
              409,
              'INVALID_LIFECYCLE_TRANSITION',
            );
          if (input.slug && input.slug !== doc.slug)
            throw fail('Combo slug is immutable.', 409, 'IMMUTABLE_FIELD');
          Object.assign(doc, input);
          doc.updatedBy = request.auth.user._id;
        }
        const nextStatus = input.status ?? doc.status;
        if (input.components || create || nextStatus === 'active')
          await validateComponents(doc.components, session, {
            activation: nextStatus === 'active',
          });
        if (
          nextStatus === 'active' &&
          doc.components.reduce((n, c) => n + c.quantity, 0) > COMBO_LIMITS.totalQuantity
        )
          throw fail(
            'Aggregate component quantity exceeds the supported limit.',
            400,
            'INVALID_COMPONENT_QUANTITY',
          );
        if (nextStatus === 'archived') {
          doc.available = false;
          doc.archivedAt = doc.archivedAt ?? clock();
        }
        await doc.save({ session });
        const now = clock();
        await AuditLog.create(
          [
            {
              actorId: request.auth.user._id,
              eventName: create ? 'admin.combo_offer.created' : 'admin.combo_offer.updated',
              targetType: 'combo_offer',
              targetId: doc.comboId,
              result: 'success',
              requestId: request.id,
              occurredAt: now,
              purgeAt: new Date(now.getTime() + 365 * 86400000),
              metadata: { context: 'admin', newState: doc.status },
            },
          ],
          { session },
        );
        return projection(doc);
      });
    } catch (error) {
      if (error?.code === 11000)
        throw fail('Combo slug or identity already exists.', 409, 'DUPLICATE_RESOURCE');
      throw error;
    }
  }
  async function evaluateMany(docs, now, requestedDate, requestedSlot) {
    const deliveryDate = getNextBusinessDate(now);
    if (requestedDate && requestedDate !== deliveryDate)
      throw fail('Combos support next-day ordering only.', 400, 'DELIVERY_DATE_NOT_NEXT_DAY');
    const ids = [...new Set(docs.flatMap((d) => d.components.map((c) => String(c.productId))))];
    const products = (
      await Promise.all(
        Array.from({ length: Math.ceil(ids.length / 90) }, (_, i) =>
          catalogService.getPublicProductsByIds(ids.slice(i * 90, (i + 1) * 90), {
            deliveryDate: null,
            capacityDate: deliveryDate,
          }),
        ),
      )
    ).flat();
    const byId = new Map(products.map((p) => [p.id, p]));
    const selections = [];
    const positions = [];
    for (const doc of docs)
      for (let i = 0; i < doc.components.length; i += 1) {
        const c = doc.components[i];
        const p = byId.get(String(c.productId));
        const v = p?.variants.find((item) => item.id === c.variantId);
        if (!p || !v) {
          positions.push({ doc, component: c, product: null, variant: null, slots: [] });
          continue;
        }
        const slots = (p.allowedDeliverySlots ?? SCHEDULING_SLOTS).filter(
          (slot) => !fixed[p.orderingPolicy] || fixed[p.orderingPolicy] === slot,
        );
        positions.push({ doc, component: c, product: p, variant: v, slots });
        for (const slot of slots) selections.push({ productId: p.id, variantId: v.id, slot });
      }
    const capacityReferences = [
      ...new Map(
        positions
          .filter((position) => position.product && position.variant)
          .map((position) => {
            const productId = new mongoose.Types.ObjectId(position.product.id);
            const key = `${productId}:${position.variant.id}`;
            return [key, { productId, variantId: position.variant.id }];
          }),
      ).values(),
    ];
    const limits = capacityReferences.length
      ? (
          await Promise.all(
            Array.from(
              { length: Math.ceil(capacityReferences.length / capacityLookupBatchSize) },
              (_, index) =>
                VariantCapacityLimit.find({
                  deliveryDate,
                  state: 'enabled',
                  $or: capacityReferences.slice(
                    index * capacityLookupBatchSize,
                    (index + 1) * capacityLookupBatchSize,
                  ),
                })
                  .select('productId variantId maxQuantity')
                  .lean(),
            ),
          )
        ).flat()
      : [];
    const capacityByReference = new Map(
      limits.map((limit) => [`${limit.productId}:${limit.variantId}`, limit.maxQuantity]),
    );
    for (const position of positions) {
      if (!position.product || !position.variant) continue;
      const configuredMaximum = capacityByReference.get(
        `${position.product.id}:${position.variant.id}`,
      );
      position.capacityImpossible =
        configuredMaximum !== undefined && position.component.quantity > configuredMaximum;
    }
    const results = selections.length
      ? await schedulingService.evaluateProductsForDelivery({ selections, deliveryDate, now })
      : [];
    let cursor = 0;
    const componentResults = positions.map((position) => {
      if (!position.product) return { ...position, checks: [] };
      return {
        ...position,
        checks: position.slots.map((slot) => ({ slot, result: results[cursor++] })),
      };
    });
    const byCombo = new Map();
    for (const item of componentResults) {
      const list = byCombo.get(item.doc.comboId) ?? [];
      list.push(item);
      byCombo.set(item.doc.comboId, list);
    }
    const evaluated = [];
    for (const doc of docs) {
      const parts = byCombo.get(doc.comboId) ?? [];
      if (
        parts.length !== doc.components.length ||
        parts.some(
          (p) =>
            !p.product ||
            !p.variant ||
            p.checks.some((x) => x.result?.reasonCodes?.includes('MEAL_MENU_UNAVAILABLE')),
        )
      ) {
        evaluated.push(null);
        continue;
      }
      const structural = SCHEDULING_SLOTS.filter((slot) =>
        parts.every((part) => part.slots.includes(slot)),
      );
      const eligible = structural.filter((slot) =>
        parts.every(
          (part) =>
            !part.capacityImpossible &&
            part.checks.find((x) => x.slot === slot)?.result?.eligible === true,
        ),
      );
      const reasons = [
        ...new Set(
          parts.flatMap((part) => [
            ...(part.capacityImpossible ? ['CONFIGURED_LIMIT_BELOW_COMPONENT_QUANTITY'] : []),
            ...part.checks.flatMap((x) =>
              x.result?.eligible ? [] : (x.result?.reasonCodes ?? []),
            ),
          ]),
        ),
      ];
      if (!doc.available) reasons.push('COMBO_UNAVAILABLE');
      if (!structural.length) reasons.push('STRUCTURAL_SLOTS_INCOMPATIBLE');
      if (requestedSlot && !eligible.includes(requestedSlot))
        reasons.push('REQUESTED_SLOT_NOT_ELIGIBLE');
      const components = parts.map((part) => ({
        product: {
          id: part.product.id,
          slug: part.product.slug,
          name: part.product.name,
          shortDescription: part.product.shortDescription,
          dietaryClassification: part.product.dietaryClassification,
          images: part.product.images,
          category: part.product.category,
        },
        variant: part.variant,
        quantity: part.component.quantity,
        eligibleSlots: part.checks.filter((x) => x.result?.eligible).map((x) => x.slot),
      }));
      evaluated.push({
        combo: publicProjection(doc),
        components,
        deliveryDate,
        requestedSlot: requestedSlot ?? null,
        deliveryWindows: Object.fromEntries(
          eligible.map((slot) => [slot, getDeliverySlotBoundaries(deliveryDate, slot)]),
        ),
        structuralCommonSlots: structural,
        eligibleSlots: eligible,
        eligible:
          doc.status === 'active' &&
          doc.available &&
          eligible.length > 0 &&
          (!requestedSlot || eligible.includes(requestedSlot)),
        reasonCodes: [...new Set(reasons)],
        advisory: true,
        capacityReserved: false,
      });
    }
    return evaluated;
  }
  async function evaluateConsistently(
    ids,
    now,
    requestedDate,
    requestedSlot,
    { publicOnly = false } = {},
  ) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const [beforeScheduling, beforeCatalog] = await Promise.all([
        schedulingService.getSchedulingCoordinationVersion(),
        CatalogHierarchyFence.findById('category-hierarchy').lean(),
      ]);
      if (beforeScheduling === null)
        throw fail('Combo availability could not be resolved.', 503, 'ELIGIBILITY_UNRESOLVED');
      const docs = await ComboOffer.find({
        comboId: { $in: ids },
        ...(publicOnly ? { status: 'active', archivedAt: null } : {}),
      })
        .sort({ displayOrder: 1, _id: 1 })
        .lean();
      const results = await evaluateMany(docs, now, requestedDate, requestedSlot);
      const [afterScheduling, afterCatalog, current] = await Promise.all([
        schedulingService.getSchedulingCoordinationVersion(),
        CatalogHierarchyFence.findById('category-hierarchy').lean(),
        ComboOffer.find({ comboId: { $in: ids } })
          .select('comboId __v status archivedAt')
          .lean(),
      ]);
      const versions = new Map(current.map((doc) => [doc.comboId, doc.__v]));
      if (
        beforeScheduling === afterScheduling &&
        (beforeCatalog?.version ?? 0) === (afterCatalog?.version ?? 0) &&
        docs.every((doc) => versions.get(doc.comboId) === doc.__v)
      )
        return results;
    }
    throw fail('Combo availability changed; refresh and try again.', 503, 'ELIGIBILITY_UNRESOLVED');
  }
  async function publicDetail(id, query = {}) {
    const now = clock();
    const results = await evaluateConsistently([id], now, query.deliveryDate, query.slot, {
      publicOnly: true,
    });
    const result = results[0];
    if (!result) throw fail('Combo offer not found.', 404, 'RESOURCE_NOT_FOUND');
    return result;
  }
  return {
    listAdmin: async (q) => {
      const filter = q.status ? { status: q.status } : {};
      const [docs, total] = await Promise.all([
        ComboOffer.find(filter)
          .sort({ updatedAt: -1 })
          .skip((q.page - 1) * q.limit)
          .limit(q.limit)
          .lean(),
        ComboOffer.countDocuments(filter),
      ]);
      return {
        data: docs.map(projection),
        pagination: { page: q.page, limit: q.limit, totalItems: total },
      };
    },
    create: (input, request) => mutate({ input, request, create: true }),
    getAdmin: async (id) => {
      const doc = await ComboOffer.findOne({ comboId: id }).lean();
      if (!doc) throw fail('Combo offer not found.', 404, 'RESOURCE_NOT_FOUND');
      return projection(doc);
    },
    update: (id, expectedVersion, input, request) =>
      mutate({ id, expectedVersion, input, request }),
    preview: async (id) => {
      const doc = await ComboOffer.findOne({ comboId: id }).lean();
      if (!doc) throw fail('Combo offer not found.', 404, 'RESOURCE_NOT_FOUND');
      const now = clock();
      const current = (await evaluateConsistently([id], now))[0];
      const structure = await validateComponents(doc.components, null).catch((error) => ({
        error: error.code ?? 'ACTIVATION_NOT_READY',
      }));
      return {
        ...(current ?? {
          combo: projection(doc),
          components: [],
          eligible: false,
          reasonCodes: ['COMPONENT_UNAVAILABLE'],
        }),
        structuralActivationReady: !structure.error && doc.components.length >= 2,
        structuralCommonSlots: structure.error ? [] : structure,
        activationReasonCodes: structure.error ? [structure.error] : [],
      };
    },
    publicList: async (query = {}) => {
      const now = clock();
      const pageStart = (query.page - 1) * query.limit;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const [beforeScheduling, beforeCatalog] = await Promise.all([
          schedulingService.getSchedulingCoordinationVersion(),
          CatalogHierarchyFence.findById('category-hierarchy').lean(),
        ]);
        if (beforeScheduling === null)
          throw fail('Combo availability could not be resolved.', 503, 'ELIGIBILITY_UNRESOLVED');

        let after = null;
        let totalItems = 0;
        const data = [];
        while (true) {
          const cursor = after
            ? {
                $or: [
                  { displayOrder: { $gt: after.displayOrder } },
                  { displayOrder: after.displayOrder, _id: { $gt: after._id } },
                ],
              }
            : {};
          const candidates = await ComboOffer.find({
            status: 'active',
            archivedAt: null,
            ...cursor,
          })
            .sort({ displayOrder: 1, _id: 1 })
            .limit(50)
            .lean();
          if (!candidates.length) break;

          after = candidates[candidates.length - 1];
          const evaluated = await evaluateConsistently(
            candidates.map((doc) => doc.comboId),
            now,
            query.deliveryDate,
            query.slot,
            { publicOnly: true },
          );
          // Null means the combo contains a hidden, archived, or otherwise nonpublic component.
          // Keep public but temporarily unavailable offers visible for browse-only discovery.
          for (const offer of evaluated) {
            if (!offer) continue;
            if (totalItems >= pageStart && data.length < query.limit) data.push(offer);
            totalItems += 1;
          }
        }

        const [afterScheduling, afterCatalog] = await Promise.all([
          schedulingService.getSchedulingCoordinationVersion(),
          CatalogHierarchyFence.findById('category-hierarchy').lean(),
        ]);
        if (
          beforeScheduling === afterScheduling &&
          (beforeCatalog?.version ?? 0) === (afterCatalog?.version ?? 0)
        )
          return {
            data,
            pagination: {
              page: query.page,
              limit: query.limit,
              totalItems,
              totalPages: Math.ceil(totalItems / query.limit),
            },
          };
      }
      throw fail(
        'Combo availability changed; refresh and try again.',
        503,
        'ELIGIBILITY_UNRESOLVED',
      );
    },
    detail: publicDetail,
    availability: publicDetail,
  };
}
