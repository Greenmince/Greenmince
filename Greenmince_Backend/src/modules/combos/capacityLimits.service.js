import mongoose from 'mongoose';
import VariantCapacityLimit from '../../models/VariantCapacityLimit.js';
import CapacityAuthority from '../../models/CapacityAuthority.js';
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
import { createCapacityAllocationService } from '../orders/capacityAllocation.service.js';

const fail = (message, status, code) => new AppError(message, status, code);
const projection = (doc, authority) => {
  const demand = (authority?.reservedQuantity ?? 0) + (authority?.consumedQuantity ?? 0);
  const overallocated = Boolean(authority?.limitEnabled && demand > authority.maxQuantity);
  return {
    id: doc.limitId,
    productId: String(doc.productId),
    variantId: doc.variantId,
    deliveryDate: doc.deliveryDate,
    maxQuantity: doc.maxQuantity,
    state: doc.state,
    reservedQuantity: authority?.reservedQuantity ?? 0,
    consumedQuantity: authority?.consumedQuantity ?? 0,
    committedQuantity: authority?.committedQuantity ?? 0,
    demandQuantity: demand,
    remainingCapacity: authority?.limitEnabled ? Math.max(0, authority.maxQuantity - demand) : null,
    overallocated,
    overallocatedQuantity: overallocated ? demand - authority.maxQuantity : 0,
    capacityAuthorityVersion: authority?.__v ?? 0,
    version: doc.__v,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
};

export function createCapacityLimitsService({
  clock = () => new Date(),
  capacityService = createCapacityAllocationService({ clock }),
  beforeCapacityMutationFence = async () => {},
} = {}) {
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
      await beforeCapacityMutationFence({ session });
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
  async function appendAudit(session, doc, request, event, previousState, capacityAudit) {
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
            ...(capacityAudit ?? {}),
          },
        },
      ],
      { session },
    );
  }
  async function authoritySummary(doc, session) {
    return CapacityAuthority.findOne({
      productId: doc.productId,
      variantId: doc.variantId,
      deliveryDate: doc.deliveryDate,
    })
      .session(session ?? null)
      .lean();
  }
  function assertOverallocationConfirmation({
    authority,
    maxQuantity,
    input,
    requireConfirmation = true,
  }) {
    const demand = (authority?.reservedQuantity ?? 0) + (authority?.consumedQuantity ?? 0);
    if (input.confirmOverallocated && (authority?.__v ?? 0) !== input.capacityAuthorityVersion)
      throw fail(
        'Capacity demand changed; review the current demand and confirm again.',
        409,
        'CAPACITY_AUTHORITY_VERSION_CONFLICT',
      );
    if (maxQuantity >= demand) return { demand, overallocatedQuantity: 0 };
    if (requireConfirmation && !input.confirmOverallocated)
      throw fail(
        `Configured maximum is below ${demand} protected units; refresh administrator demand and explicitly confirm.`,
        409,
        'CAPACITY_OVERALLOCATION_CONFIRMATION_REQUIRED',
      );
    return { demand, overallocatedQuantity: demand - maxQuantity };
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
      const authorities = docs.length
        ? await CapacityAuthority.find({
            $or: docs.map(({ productId, variantId, deliveryDate }) => ({
              productId,
              variantId,
              deliveryDate,
            })),
          }).lean()
        : [];
      const authorityByIdentity = new Map(
        authorities.map((row) => [`${row.productId}:${row.variantId}:${row.deliveryDate}`, row]),
      );
      return {
        data: docs.map((doc) =>
          projection(
            doc,
            authorityByIdentity.get(`${doc.productId}:${doc.variantId}:${doc.deliveryDate}`),
          ),
        ),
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
      return projection(doc, await authoritySummary(doc));
    },
    demand: async (identity) => {
      const filter = {
        productId: new mongoose.Types.ObjectId(identity.productId),
        variantId: identity.variantId,
        deliveryDate: identity.deliveryDate,
      };
      const [authority, limit] = await Promise.all([
        CapacityAuthority.findOne(filter).lean(),
        VariantCapacityLimit.findOne(filter).lean(),
      ]);
      const demand = (authority?.reservedQuantity ?? 0) + (authority?.consumedQuantity ?? 0);
      const enabled = limit?.state === 'enabled';
      const maxQuantity = limit?.maxQuantity ?? null;
      const overallocated = Boolean(enabled && demand > maxQuantity);
      return {
        productId: String(filter.productId),
        variantId: identity.variantId,
        deliveryDate: identity.deliveryDate,
        limit: limit
          ? { maxQuantity: limit.maxQuantity, state: limit.state, limitId: limit.limitId }
          : null,
        reservedQuantity: authority?.reservedQuantity ?? 0,
        consumedQuantity: authority?.consumedQuantity ?? 0,
        committedQuantity: authority?.committedQuantity ?? 0,
        demandQuantity: demand,
        remainingCapacity: enabled ? Math.max(0, maxQuantity - demand) : null,
        overallocated,
        overallocatedQuantity: overallocated ? demand - maxQuantity : 0,
        capacityAuthorityVersion: authority?.__v ?? 0,
      };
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
          const authority = await CapacityAuthority.findOne({
            productId: new mongoose.Types.ObjectId(input.productId),
            variantId: input.variantId,
            deliveryDate: input.deliveryDate,
          }).session(session);
          const capacityAudit = assertOverallocationConfirmation({
            authority,
            maxQuantity: input.maxQuantity,
            input,
          });
          const { confirmOverallocated, capacityAuthorityVersion, ...configurationInput } = input;
          const doc = new VariantCapacityLimit({
            ...configurationInput,
            productId: new mongoose.Types.ObjectId(input.productId),
            createdBy: request.auth.user._id,
            updatedBy: request.auth.user._id,
          });
          await doc.save({ session });
          const updatedAuthority = await capacityService.syncLimitInTransaction({
            session,
            productId: doc.productId,
            variantId: doc.variantId,
            deliveryDate: doc.deliveryDate,
            limit: doc,
          });
          const capacityAuditEntry = {
            capacityReserved: updatedAuthority.reservedQuantity,
            capacityConsumed: updatedAuthority.consumedQuantity,
            capacityCommitted: updatedAuthority.committedQuantity,
            capacityOverallocated: capacityAudit.overallocatedQuantity,
            capacityAuthorityVersion: capacityAuthorityVersion ?? 0,
            overallocatedConfirmation: Boolean(confirmOverallocated),
          };
          await appendAudit(
            session,
            doc,
            request,
            'admin.capacity_limit.created',
            undefined,
            capacityAuditEntry,
          );
          return projection(doc, updatedAuthority);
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
          const nextMaxQuantity = input.maxQuantity ?? doc.maxQuantity;
          const authority = await CapacityAuthority.findOne({
            productId: doc.productId,
            variantId: doc.variantId,
            deliveryDate: doc.deliveryDate,
          }).session(session);
          const capacityAudit = assertOverallocationConfirmation({
            authority,
            maxQuantity: nextMaxQuantity,
            input,
            requireConfirmation:
              input.maxQuantity !== undefined && input.maxQuantity < doc.maxQuantity,
          });
          const { confirmOverallocated, capacityAuthorityVersion, ...configurationInput } = input;
          Object.assign(doc, configurationInput);
          doc.updatedBy = request.auth.user._id;
          await doc.save({ session });
          const updatedAuthority = await capacityService.syncLimitInTransaction({
            session,
            productId: doc.productId,
            variantId: doc.variantId,
            deliveryDate: doc.deliveryDate,
            limit: doc,
          });
          const capacityAuditEntry = {
            capacityReserved: updatedAuthority.reservedQuantity,
            capacityConsumed: updatedAuthority.consumedQuantity,
            capacityCommitted: updatedAuthority.committedQuantity,
            capacityOverallocated: capacityAudit.overallocatedQuantity,
            capacityAuthorityVersion: capacityAuthorityVersion ?? authority?.__v ?? 0,
            overallocatedConfirmation: Boolean(confirmOverallocated),
          };
          await appendAudit(
            session,
            doc,
            request,
            'admin.capacity_limit.updated',
            previousState,
            capacityAuditEntry,
          );
          return projection(doc, updatedAuthority);
        });
      } catch (error) {
        if (error?.name === 'VersionError')
          throw fail('Capacity limit changed; reload and retry.', 409, 'VERSION_CONFLICT');
        throw error;
      }
    },
  };
}
