import mongoose from 'mongoose';
import VariantCapacityLimit from '../../models/VariantCapacityLimit.js';
import Product from '../../models/Product.js';
import AuditLog from '../../models/AuditLog.js';
import SchedulingFence from '../../models/SchedulingFence.js';
import CatalogHierarchyFence from '../../models/CatalogHierarchyFence.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import {
  ensureSchedulingFence,
  writeSchedulingFence,
} from '../../utils/scheduling/schedulingCoordination.js';
import { isWithinPlanningHorizon, addBusinessDays } from '../../utils/scheduling/businessTime.js';
import { AppError } from '../../utils/AppError.js';

const fail = (message, status, code) => new AppError(message, status, code);
const projection = (doc) => ({
  id: doc.limitId,
  productId: String(doc.productId),
  variantId: doc.variantId,
  deliveryDate: doc.deliveryDate,
  maxQuantity: doc.maxQuantity,
  state: doc.state,
  version: doc.__v,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

export function createCapacityLimitsService({ clock = () => new Date() } = {}) {
  async function assertDate(date) {
    if (!isWithinPlanningHorizon(date, clock()))
      throw fail(
        'Capacity date is outside the planning horizon.',
        400,
        'DELIVERY_DATE_OUT_OF_RANGE',
      );
  }
  async function assertReference(productId, variantId, session) {
    const product = await Product.findOne({ _id: productId, archivedAt: null })
      .session(session)
      .lean();
    if (!product || !product.variants.some((v) => v.id === variantId && !v.archivedAt))
      throw fail(
        'Capacity limit must reference an existing unarchived product variant.',
        409,
        'INVALID_VARIANT_REFERENCE',
      );
  }
  async function auditedMutation(work) {
    await ensureSchedulingFence();
    return withCatalogTransaction(async (session) => {
      const fence = await SchedulingFence.findById('scheduling').session(session).lean();
      await writeSchedulingFence(session, fence?.version ?? 0);
      await CatalogHierarchyFence.updateOne(
        { _id: 'category-hierarchy' },
        { $inc: { version: 1 } },
        { upsert: true, session, runValidators: true },
      );
      return work(session);
    });
  }
  async function appendAudit(session, doc, request, event, previousState) {
    const now = clock();
    await AuditLog.create(
      [
        {
          actorId: request.auth.user._id,
          eventName: event,
          targetType: 'variant_capacity_limit',
          targetId: doc.limitId,
          result: 'success',
          requestId: request.id,
          occurredAt: now,
          purgeAt: new Date(now.getTime() + 365 * 86400000),
          metadata: {
            context: 'admin',
            affectedScope: `${doc.productId}:${doc.variantId}:${doc.deliveryDate}`,
            ...(previousState ? { previousState, newState: doc.state } : { newState: doc.state }),
          },
        },
      ],
      { session },
    );
  }
  return {
    list: async (q) => {
      const filter = {};
      for (const key of ['productId', 'variantId', 'deliveryDate', 'state'])
        if (q[key] !== undefined) filter[key] = q[key];
      if (q.fromDate || q.toDate)
        filter.deliveryDate = {
          ...(q.fromDate ? { $gte: q.fromDate } : {}),
          ...(q.toDate ? { $lte: q.toDate } : {}),
        };
      if (q.fromDate && q.toDate && q.toDate > addBusinessDays(q.fromDate, 31))
        throw fail('Capacity date range is too wide.', 400, 'DATE_RANGE_TOO_WIDE');
      const [docs, total] = await Promise.all([
        VariantCapacityLimit.find(filter)
          .sort({ deliveryDate: 1, productId: 1, variantId: 1 })
          .skip((q.page - 1) * q.limit)
          .limit(q.limit)
          .lean(),
        VariantCapacityLimit.countDocuments(filter),
      ]);
      return {
        data: docs.map(projection),
        pagination: {
          page: q.page,
          limit: q.limit,
          totalItems: total,
          totalPages: Math.ceil(total / q.limit),
        },
      };
    },
    get: async (id) => {
      const doc = await VariantCapacityLimit.findOne({ limitId: id }).lean();
      if (!doc) throw fail('Capacity limit not found.', 404, 'RESOURCE_NOT_FOUND');
      return projection(doc);
    },
    create: async (input, request) => {
      await assertDate(input.deliveryDate);
      try {
        return await auditedMutation(async (session) => {
          await assertReference(
            new mongoose.Types.ObjectId(input.productId),
            input.variantId,
            session,
          );
          const doc = new VariantCapacityLimit({
            ...input,
            productId: new mongoose.Types.ObjectId(input.productId),
            createdBy: request.auth.user._id,
            updatedBy: request.auth.user._id,
          });
          await doc.save({ session });
          await appendAudit(session, doc, request, 'admin.capacity_limit.created');
          return projection(doc);
        });
      } catch (error) {
        if (error?.code === 11000)
          throw fail(
            'A limit already exists for this variant and delivery date.',
            409,
            'DUPLICATE_CAPACITY_LIMIT',
          );
        throw error;
      }
    },
    update: async (id, version, input, request) => {
      try {
        return await auditedMutation(async (session) => {
          const doc = await VariantCapacityLimit.findOne({ limitId: id }).session(session);
          if (!doc) throw fail('Capacity limit not found.', 404, 'RESOURCE_NOT_FOUND');
          if (doc.__v !== version)
            throw fail('Capacity limit changed; reload and retry.', 409, 'VERSION_CONFLICT');
          const previousState = doc.state;
          Object.assign(doc, input);
          doc.updatedBy = request.auth.user._id;
          await doc.save({ session });
          await appendAudit(session, doc, request, 'admin.capacity_limit.updated', previousState);
          return projection(doc);
        });
      } catch (error) {
        if (error?.name === 'VersionError')
          throw fail('Capacity limit changed; reload and retry.', 409, 'VERSION_CONFLICT');
        throw error;
      }
    },
  };
}
