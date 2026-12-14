import mongoose from 'mongoose';
import SpecialDay from '../../models/SpecialDay.js';
import SchedulingFence from '../../models/SchedulingFence.js';
import CatalogHierarchyFence from '../../models/CatalogHierarchyFence.js';
import Product from '../../models/Product.js';
import AuditLog from '../../models/AuditLog.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import {
  ensureSchedulingFence,
  writeSchedulingFence,
} from '../../utils/scheduling/schedulingCoordination.js';
import {
  getNextBusinessDate,
  getBusinessDateTime,
  addBusinessDays,
} from '../../utils/scheduling/businessTime.js';
import { AppError } from '../../utils/AppError.js';

const fail = (m, s, c) => new AppError(m, s, c);
const safe = (d) => ({
  id: d.specialDayId,
  slug: d.slug,
  name: d.name,
  description: d.description,
  banner: d.banner ?? null,
  presentationStyle: d.presentationStyle,
  visibilityStartAt: d.visibilityStartAt,
  visibilityEndAt: d.visibilityEndAt,
  deliveryDates: d.deliveryDates,
  offerings: d.offerings.map((x) => ({
    productId: String(x.productId),
    variantIds: x.variantIds,
    displayOrder: x.displayOrder,
  })),
  status: d.status,
  available: d.available,
  version: d.__v,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
});
export function createSpecialDaysService({
  catalogService,
  schedulingService,
  clock = () => new Date(),
} = {}) {
  async function validateReferences(offerings, session, publish = false) {
    const ids = offerings.map((o) => new mongoose.Types.ObjectId(o.productId));
    const products = await Product.find({ _id: { $in: ids }, archivedAt: null })
      .session(session)
      .lean();
    const byId = new Map(products.map((p) => [String(p._id), p]));
    for (const o of offerings) {
      const p = byId.get(String(o.productId));
      if (!p)
        throw fail('Offering references an unavailable product.', 409, 'INVALID_PRODUCT_REFERENCE');
      for (const id of o.variantIds) {
        const v = p.variants.find((x) => x.id === id);
        if (!v || (publish && (p.status !== 'active' || v.status !== 'active' || v.archivedAt)))
          throw fail(
            'Offering references an unavailable variant.',
            409,
            'INVALID_VARIANT_REFERENCE',
          );
      }
    }
  }
  async function mutate({ id, version, input, request, create = false }) {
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
        if (create) {
          doc = new SpecialDay({
            ...input,
            visibilityStartAt: new Date(input.visibilityStartAt),
            visibilityEndAt: new Date(input.visibilityEndAt),
            createdBy: request.auth.user._id,
            updatedBy: request.auth.user._id,
          });
        } else {
          doc = await SpecialDay.findOne({ specialDayId: id }).session(session);
          if (!doc) throw fail('Special Day not found.', 404, 'RESOURCE_NOT_FOUND');
          if (doc.__v !== version)
            throw fail('Special Day changed; reload and retry.', 409, 'VERSION_CONFLICT');
          const allowed = {
            draft: ['draft', 'published', 'archived'],
            published: ['published', 'archived'],
            archived: ['archived'],
          };
          if (input.status && !allowed[doc.status]?.includes(input.status))
            throw fail(
              'Special Day lifecycle transition is not allowed.',
              409,
              'INVALID_LIFECYCLE_TRANSITION',
            );
          if (doc.status === 'archived' && input.status !== 'archived')
            throw fail(
              'Archived events cannot be reactivated.',
              409,
              'INVALID_LIFECYCLE_TRANSITION',
            );
          if (input.slug && input.slug !== doc.slug)
            throw fail('Special Day slugs are immutable.', 409, 'IMMUTABLE_FIELD');
          Object.assign(doc, input);
          if (input.visibilityStartAt) doc.visibilityStartAt = new Date(input.visibilityStartAt);
          if (input.visibilityEndAt) doc.visibilityEndAt = new Date(input.visibilityEndAt);
          doc.updatedBy = request.auth.user._id;
        }
        const nextStatus = input.status ?? doc.status;
        const today = getBusinessDateTime(clock()).businessDate;
        const horizon = addBusinessDays(today, 90);
        if (doc.deliveryDates.some((date) => date < today || date > horizon))
          throw fail('Delivery dates exceed the planning horizon.', 400, 'INVALID_DELIVERY_DATES');
        if (doc.visibilityEndAt.getTime() - doc.visibilityStartAt.getTime() > 366 * 86400000)
          throw fail(
            'Visibility period exceeds the supported limit.',
            400,
            'INVALID_VISIBILITY_PERIOD',
          );
        if (nextStatus === 'published') {
          if (!doc.offerings.length)
            throw fail(
              'At least one eligible offering is required before publication.',
              409,
              'PUBLICATION_NOT_READY',
            );
          await validateReferences(doc.offerings, session, true);
        } else if (input.offerings) await validateReferences(doc.offerings, session, false);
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
              eventName: create ? 'admin.special_day.created' : 'admin.special_day.updated',
              targetType: 'special_day',
              targetId: doc.specialDayId,
              result: 'success',
              requestId: request.id,
              occurredAt: now,
              purgeAt: new Date(now.getTime() + 365 * 86400000),
              metadata: { context: 'admin', newState: doc.status },
            },
          ],
          { session },
        );
        return safe(doc);
      });
    } catch (e) {
      if (e?.code === 11000)
        throw fail('Special Day slug or identity already exists.', 409, 'DUPLICATE_RESOURCE');
      throw e;
    }
  }
  async function evaluate(doc, publicMode = true, now = clock()) {
    const visible =
      doc.status === 'published' &&
      !doc.archivedAt &&
      doc.visibilityStartAt <= now &&
      now < doc.visibilityEndAt;
    const next = getNextBusinessDate(now);
    const nextDay = doc.deliveryDates.includes(next);
    const isOrderable = visible && doc.available && nextDay;
    const shouldEvaluate = nextDay;
    const ids = [...new Set(doc.offerings.map((o) => String(o.productId)))];
    const products = shouldEvaluate
      ? (
          await Promise.all(
            Array.from({ length: Math.ceil(ids.length / 90) }, (_, index) =>
              catalogService.getPublicProductsByIds(ids.slice(index * 90, (index + 1) * 90), {
                deliveryDate: next,
                now,
              }),
            ),
          )
        ).flat()
      : [];
    const byId = new Map(products.map((p) => [p.id, p]));
    const rows = doc.offerings.flatMap((o) =>
      o.variantIds.map((variantId) => ({
        productId: String(o.productId),
        variantId,
        slot:
          { breakfast: 'morning', lunch: 'noon', dinner: 'evening' }[
            byId.get(String(o.productId))?.orderingPolicy
          ] ?? 'morning',
      })),
    );
    const checks =
      shouldEvaluate && rows.length
        ? await schedulingService.evaluateProductsForDelivery({
            selections: rows,
            deliveryDate: next,
            now,
          })
        : [];
    const offerings = [];
    let checkIndex = 0;
    for (const o of doc.offerings) {
      const p = byId.get(String(o.productId));
      for (const id of o.variantIds) {
        const result = checks[checkIndex++];
        if (!p) continue;
        if (p.type === 'meal' && result?.reasonCodes?.includes('MEAL_MENU_UNAVAILABLE')) continue;
        const v = p.variants.find((x) => x.id === id);
        if (!v) continue;
        const offeringEligible = result?.eligible === true;
        const eligible = isOrderable && offeringEligible;
        offerings.push({
          product: p,
          variant: v,
          eligible: offeringEligible,
          orderable: eligible,
          reasonCodes: eligible
            ? []
            : shouldEvaluate
              ? (result?.reasonCodes ?? ['INVALID_SELECTED_MEAL'])
              : [nextDay ? 'EVENT_NOT_AVAILABLE' : 'ADVANCE_BOOKING_NOT_SUPPORTED'],
        });
      }
    }
    const reasons = [];
    if (!visible) reasons.push('EVENT_NOT_AVAILABLE');
    if (visible && !doc.available) reasons.push('EVENT_NOT_AVAILABLE');
    if (visible && !nextDay) reasons.push('ADVANCE_BOOKING_NOT_SUPPORTED');
    if (visible && nextDay && !offerings.some((x) => x.eligible))
      reasons.push('NO_ELIGIBLE_OFFERINGS');
    return {
      event: {
        ...safe(doc),
        ...(publicMode ? { offerings: undefined } : {}),
        eligibleDeliveryDate: nextDay ? next : null,
        orderable: reasons.length === 0 && offerings.some((x) => x.eligible),
        reasonCodes: reasons,
      },
      offerings,
      advisory: true,
      capacityReserved: false,
    };
  }
  async function evaluateConsistently(doc, publicMode = true, now = clock()) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const [beforeSchedule, beforeCatalog] = await Promise.all([
        schedulingService.getSchedulingCoordinationVersion(),
        CatalogHierarchyFence.findById('category-hierarchy').lean(),
      ]);
      if (beforeSchedule === null)
        throw fail('Availability could not be resolved.', 503, 'ELIGIBILITY_UNRESOLVED');
      const current = await SpecialDay.findOne({ specialDayId: doc.specialDayId }).lean();
      if (!current || (publicMode && current.status !== 'published'))
        throw fail('Special Day not found.', 404, 'RESOURCE_NOT_FOUND');
      const result = await evaluate(current, publicMode, now);
      const [afterSchedule, afterCatalog, afterEvent] = await Promise.all([
        schedulingService.getSchedulingCoordinationVersion(),
        CatalogHierarchyFence.findById('category-hierarchy').lean(),
        SpecialDay.findOne({ specialDayId: doc.specialDayId }).select('__v').lean(),
      ]);
      if (
        beforeSchedule === afterSchedule &&
        (beforeCatalog?.version ?? 0) === (afterCatalog?.version ?? 0) &&
        current.__v === afterEvent?.__v
      )
        return result;
      doc = current;
    }
    throw fail('Availability changed; refresh and try again.', 503, 'ELIGIBILITY_UNRESOLVED');
  }
  return {
    listAdmin: async (q) => {
      const filter = q.status ? { status: q.status } : {};
      const [items, total] = await Promise.all([
        SpecialDay.find(filter)
          .sort({ updatedAt: -1 })
          .skip((q.page - 1) * q.limit)
          .limit(q.limit)
          .lean(),
        SpecialDay.countDocuments(filter),
      ]);
      return {
        data: items.map(safe),
        pagination: { page: q.page, limit: q.limit, totalItems: total },
      };
    },
    create: (body, request) => mutate({ input: body, request, create: true }),
    getAdmin: async (id) => {
      const d = await SpecialDay.findOne({ specialDayId: id }).lean();
      if (!d) throw fail('Special Day not found.', 404, 'RESOURCE_NOT_FOUND');
      return safe(d);
    },
    update: (id, version, body, request) => mutate({ id, version, input: body, request }),
    preview: async (id) => {
      const d = await SpecialDay.findOne({ specialDayId: id }).lean();
      if (!d) throw fail('Special Day not found.', 404, 'RESOURCE_NOT_FOUND');
      const products = await Product.find({
        _id: { $in: d.offerings.map((o) => o.productId) },
        archivedAt: null,
      }).lean();
      const byId = new Map(products.map((p) => [String(p._id), p]));
      const invalid = d.offerings.filter((o) => {
        const product = byId.get(String(o.productId));
        return (
          !product ||
          product.status !== 'active' ||
          o.variantIds.some((id) => {
            const variant = product.variants.find((item) => item.id === id);
            return !variant || variant.status !== 'active' || variant.archivedAt;
          })
        );
      });
      return {
        ...(await evaluateConsistently(d, false)),
        publicationReadiness: {
          ready: d.offerings.length > 0 && invalid.length === 0,
          offeringCount: d.offerings.length,
          invalidReferenceCount: invalid.length,
          reasonCodes:
            d.offerings.length === 0
              ? ['NO_CONFIGURED_OFFERINGS']
              : invalid.length
                ? ['INVALID_PRODUCT_REFERENCE']
                : [],
        },
        preview: true,
      };
    },
    listPublic: async () => {
      const now = clock();
      const ds = await SpecialDay.find({
        status: 'published',
        archivedAt: null,
        visibilityStartAt: { $lte: now },
        visibilityEndAt: { $gt: now },
      })
        .sort({ visibilityStartAt: 1 })
        .limit(50)
        .lean();
      return Promise.all(ds.map((d) => evaluateConsistently(d, true, now)));
    },
    detail: async (id) => {
      const now = clock();
      const d = await SpecialDay.findOne({
        specialDayId: id,
        status: 'published',
        archivedAt: null,
        visibilityStartAt: { $lte: now },
        visibilityEndAt: { $gt: now },
      }).lean();
      if (!d) throw fail('Special Day not found.', 404, 'RESOURCE_NOT_FOUND');
      return evaluateConsistently(d, true, now);
    },
  };
}
