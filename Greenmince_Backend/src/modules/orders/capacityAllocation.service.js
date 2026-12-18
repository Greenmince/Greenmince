import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import CapacityAuthority from '../../models/CapacityAuthority.js';
import { CapacityAllocation, CapacityAllocationEvent } from '../../models/CapacityAllocation.js';
import VariantCapacityLimit from '../../models/VariantCapacityLimit.js';
import { AppError } from '../../utils/AppError.js';
import { isBusinessDate } from '../../utils/scheduling/businessTime.js';

const fail = (message, status, code) => new AppError(message, status, code);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const identityFilter = ({ productId, variantId, deliveryDate }) => ({
  productId: new mongoose.Types.ObjectId(productId),
  variantId,
  deliveryDate,
});
const keyOf = (item) => `${String(item.productId)}:${item.variantId}:${item.deliveryDate}`;
const safeQuantity = (value) => Number.isSafeInteger(value) && value > 0;
const operationDigest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function normalizeDemand(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 5000)
    throw fail(
      'Capacity demand is empty or exceeds the supported bound.',
      400,
      'INVALID_CAPACITY_DEMAND',
    );
  const demand = new Map();
  for (const item of input) {
    if (
      !mongoose.isValidObjectId(item.productId) ||
      typeof item.variantId !== 'string' ||
      !UUID.test(item.variantId) ||
      !isBusinessDate(item.deliveryDate) ||
      !safeQuantity(item.quantity)
    )
      throw fail(
        'Capacity demand identity or quantity is invalid.',
        400,
        'INVALID_CAPACITY_DEMAND',
      );
    const normalized = {
      productId: String(item.productId),
      variantId: item.variantId,
      deliveryDate: item.deliveryDate,
      quantity: item.quantity,
    };
    const key = keyOf(normalized);
    const prior = demand.get(key);
    const quantity = (prior?.quantity ?? 0) + normalized.quantity;
    if (!Number.isSafeInteger(quantity))
      throw fail(
        'Aggregated capacity demand exceeds the supported range.',
        400,
        'CAPACITY_DEMAND_OVERFLOW',
      );
    demand.set(key, { ...normalized, quantity });
  }
  return [...demand.values()].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

function normalizeFulfillmentSources(input, demand) {
  if (input === undefined) return new Map();
  if (!Array.isArray(input) || input.length < 1 || input.length > 5000)
    throw fail('Fulfillment capacity sources are invalid.', 400, 'INVALID_CAPACITY_SOURCES');
  const sources = new Map();
  for (const source of input) {
    if (
      !mongoose.isValidObjectId(source.productId) ||
      typeof source.variantId !== 'string' ||
      !UUID.test(source.variantId) ||
      !isBusinessDate(source.deliveryDate) ||
      !UUID.test(source.fulfillmentId) ||
      !safeQuantity(source.quantity)
    )
      throw fail(
        'Fulfillment capacity source identity or quantity is invalid.',
        400,
        'INVALID_CAPACITY_SOURCES',
      );
    const key = keyOf(source);
    const sourceKey = `${key}:${source.fulfillmentId}`;
    const prior = sources.get(sourceKey);
    const quantity = (prior?.quantity ?? 0) + source.quantity;
    if (!Number.isSafeInteger(quantity))
      throw fail(
        'Fulfillment capacity source exceeds the supported range.',
        400,
        'CAPACITY_DEMAND_OVERFLOW',
      );
    sources.set(sourceKey, {
      productId: String(source.productId),
      variantId: source.variantId,
      deliveryDate: source.deliveryDate,
      fulfillmentId: source.fulfillmentId,
      quantity,
    });
  }
  for (const item of demand) {
    const total = [...sources.values()]
      .filter((source) => keyOf(source) === keyOf(item))
      .reduce((sum, source) => sum + source.quantity, 0);
    if (total !== item.quantity)
      throw fail(
        'Fulfillment sources do not reconcile with capacity demand.',
        400,
        'CAPACITY_SOURCE_MISMATCH',
      );
  }
  if ([...sources.values()].some((source) => !demand.some((item) => keyOf(item) === keyOf(source))))
    throw fail(
      'Fulfillment source does not belong to capacity demand.',
      400,
      'CAPACITY_SOURCE_MISMATCH',
    );
  return sources;
}

function moveSourceQuantity(sources, from, to, quantity, fulfillmentId) {
  let remaining = quantity;
  const selected = sources
    .filter((source) => !fulfillmentId || source.fulfillmentId === fulfillmentId)
    .sort((left, right) => left.fulfillmentId.localeCompare(right.fulfillmentId));
  for (const source of selected) {
    const moved = Math.min(remaining, source[from]);
    source[from] -= moved;
    source[to] += moved;
    remaining -= moved;
    if (remaining === 0) break;
  }
  return remaining === 0;
}

function releaseUncommittedSourceQuantity(sources, quantity, fulfillmentId) {
  let remaining = quantity;
  for (const source of [...sources]
    .sort((left, right) => left.fulfillmentId.localeCompare(right.fulfillmentId))
    .filter((item) => !fulfillmentId || item.fulfillmentId === fulfillmentId)) {
    const released = Math.min(remaining, source.consumedQuantity - source.committedQuantity);
    source.consumedQuantity -= released;
    source.releasedQuantity += released;
    remaining -= released;
    if (!remaining) return true;
  }
  return false;
}

function requireSession(session) {
  if (!session?.inTransaction())
    throw new TypeError('Capacity operations require an active MongoDB transaction.');
}

export function createCapacityAllocationService({
  authorityModel = CapacityAuthority,
  allocationModel = CapacityAllocation,
  eventModel = CapacityAllocationEvent,
  limitModel = VariantCapacityLimit,
  clock = () => new Date(),
} = {}) {
  async function prepareAuthorities(inputDemand) {
    const demand = normalizeDemand(inputDemand);
    for (const item of demand) {
      const filter = identityFilter(item);
      if (await authorityModel.exists(filter)) continue;
      const limit = await limitModel.findOne(filter).lean();
      try {
        await new authorityModel({
          ...filter,
          limitConfigured: Boolean(limit),
          limitEnabled: limit?.state === 'enabled',
          maxQuantity: limit?.maxQuantity ?? null,
        }).save();
      } catch (error) {
        if (error?.code !== 11000) throw error;
        // A concurrent first allocator or cap writer inserted the same authority.
        if (!(await authorityModel.exists(filter))) throw error;
      }
    }
    return demand;
  }

  async function syncLimitInTransaction({ session, productId, variantId, deliveryDate, limit }) {
    requireSession(session);
    const filter = identityFilter({ productId, variantId, deliveryDate });
    let authority = await authorityModel.findOne(filter).session(session);
    if (!authority) {
      authority = new authorityModel({
        ...filter,
        limitConfigured: true,
        limitEnabled: limit.state === 'enabled',
        maxQuantity: limit.maxQuantity,
      });
    } else {
      authority.limitConfigured = true;
      authority.limitEnabled = limit.state === 'enabled';
      authority.maxQuantity = limit.maxQuantity;
    }
    await authority.save({ session });
    return authority;
  }

  async function authorityFor(session, item) {
    const authority = await authorityModel.findOne(identityFilter(item)).session(session);
    if (!authority)
      throw fail('Capacity authority was not prepared.', 409, 'CAPACITY_AUTHORITY_UNAVAILABLE');
    return authority;
  }

  async function checkCapacity(authority, requested) {
    if (!authority.limitConfigured || !authority.limitEnabled) return;
    const occupied = authority.reservedQuantity + authority.consumedQuantity;
    if (!Number.isSafeInteger(occupied + requested) || occupied + requested > authority.maxQuantity)
      throw fail('Requested production capacity is unavailable.', 409, 'CAPACITY_UNAVAILABLE');
  }

  async function allocateInTransaction({
    session,
    orderId,
    operationId,
    inputDemand,
    kind,
    reservationStartedAt,
    reservationExpiresAt,
    fulfillmentSources: inputFulfillmentSources,
  }) {
    requireSession(session);
    if (!UUID.test(orderId) || !UUID.test(operationId))
      throw fail('Capacity operation identity is invalid.', 400, 'INVALID_CAPACITY_OPERATION');
    const demand = normalizeDemand(inputDemand);
    const fulfillmentSources = normalizeFulfillmentSources(inputFulfillmentSources, demand);
    if (
      kind === 'reserved' &&
      (!(reservationStartedAt instanceof Date) ||
        !Number.isFinite(reservationStartedAt.getTime()) ||
        !(reservationExpiresAt instanceof Date) ||
        reservationExpiresAt.getTime() - reservationStartedAt.getTime() !== 10 * 60 * 1000)
    )
      throw fail(
        'Online reservations require one fixed ten-minute deadline.',
        400,
        'INVALID_RESERVATION_EXPIRY',
      );
    const existingEvents = await eventModel.find({ operationId }).session(session).lean();
    const digest = operationDigest({
      kind,
      orderId,
      demand,
      reservationStartedAt: reservationStartedAt?.getTime() ?? null,
      reservationExpiresAt: reservationExpiresAt?.getTime() ?? null,
      fulfillmentSources: inputFulfillmentSources ?? null,
    });
    if (existingEvents.length) {
      const expectedType = kind === 'reserved' ? 'reserved' : 'consumed';
      const existingAllocations = await allocationModel.find({ orderId }).session(session).lean();
      const exactReplay =
        existingEvents.length === demand.length &&
        demand.every((item) => {
          const allocation = existingAllocations.find(
            (row) =>
              String(row.productId) === item.productId &&
              row.variantId === item.variantId &&
              row.deliveryDate === item.deliveryDate,
          );
          const event = existingEvents.find(
            (row) => String(row.authorityId) === String(allocation?.authorityId),
          );
          return (
            allocation &&
            event &&
            event.orderId === orderId &&
            event.eventType === expectedType &&
            event.operationDigest === digest &&
            event.quantity === item.quantity &&
            allocation.demandQuantity === item.quantity &&
            (kind !== 'reserved' ||
              (allocation.reservationStartedAt?.getTime() === reservationStartedAt.getTime() &&
                allocation.reservationExpiresAt?.getTime() === reservationExpiresAt.getTime()))
          );
        });
      if (!exactReplay)
        throw fail(
          'Capacity operation identity was reused with different demand.',
          409,
          'CAPACITY_OPERATION_CONFLICT',
        );
      return { idempotent: true, allocations: existingAllocations };
    }

    const allocations = [];
    const events = [];
    for (const item of demand) {
      const authority = await authorityFor(session, item);
      await checkCapacity(authority, item.quantity);
      const existing = await allocationModel
        .findOne({ orderId, authorityId: authority._id })
        .session(session);
      if (existing)
        throw fail(
          'An allocation already exists for this purchase and capacity identity.',
          409,
          'CAPACITY_ALLOCATION_CONFLICT',
        );
      const allocation = new allocationModel({
        orderId,
        authorityId: authority._id,
        ...identityFilter(item),
        demandQuantity: item.quantity,
        reservationStartedAt: kind === 'reserved' ? reservationStartedAt : null,
        reservationExpiresAt: kind === 'reserved' ? reservationExpiresAt : null,
        reservedQuantity: kind === 'reserved' ? item.quantity : 0,
        consumedQuantity: kind === 'consumed' ? item.quantity : 0,
        fulfillmentSources: [...fulfillmentSources.values()]
          .filter((source) => keyOf(source) === keyOf(item))
          .sort((left, right) => left.fulfillmentId.localeCompare(right.fulfillmentId))
          .map((source) => ({
            fulfillmentId: source.fulfillmentId,
            quantity: source.quantity,
            reservedQuantity: kind === 'reserved' ? source.quantity : 0,
            consumedQuantity: kind === 'consumed' ? source.quantity : 0,
            releasedQuantity: 0,
            committedQuantity: 0,
          })),
      });
      if (kind === 'reserved') authority.reservedQuantity += item.quantity;
      else authority.consumedQuantity += item.quantity;
      if (
        !Number.isSafeInteger(authority.reservedQuantity) ||
        !Number.isSafeInteger(authority.consumedQuantity)
      )
        throw fail(
          'Capacity counter exceeds its supported integer range.',
          409,
          'CAPACITY_COUNTER_OVERFLOW',
        );
      await authority.save({ session });
      await allocation.save({ session });
      allocations.push(allocation);
      events.push({
        operationId,
        orderId,
        authorityId: authority._id,
        allocationId: allocation.allocationId,
        eventType: kind,
        operationDigest: digest,
        quantity: item.quantity,
        occurredAt: clock(),
      });
    }
    await eventModel.create(events, { session, ordered: true });
    return { idempotent: false, allocations };
  }

  async function transitionInTransaction({
    session,
    orderId,
    operationId,
    eventType,
    quantityByAuthority,
    decisionAt,
    paymentOutcome,
    capture,
    expectedAmountPaise,
    fulfillmentId,
  }) {
    requireSession(session);
    if (!UUID.test(orderId) || !UUID.test(operationId))
      throw fail('Capacity operation identity is invalid.', 400, 'INVALID_CAPACITY_OPERATION');
    if (
      ![
        'reservation_converted',
        'reservation_released',
        'reservation_expired',
        'consumption_released',
        'committed',
      ].includes(eventType)
    )
      throw new TypeError('Unsupported capacity transition.');
    const digest = operationDigest({
      eventType,
      orderId,
      quantityByAuthority: quantityByAuthority
        ? Object.fromEntries(
            Object.entries(quantityByAuthority).sort(([left], [right]) =>
              left.localeCompare(right),
            ),
          )
        : null,
      decisionAt: decisionAt instanceof Date ? decisionAt.getTime() : (decisionAt ?? null),
      paymentOutcome: paymentOutcome ?? null,
      capture: capture
        ? {
            verified: capture.verified ?? null,
            amountPaise: capture.amountPaise ?? null,
            currency: capture.currency ?? null,
            capturedAt:
              capture.capturedAt instanceof Date
                ? capture.capturedAt.getTime()
                : (capture.capturedAt ?? null),
          }
        : null,
      expectedAmountPaise: expectedAmountPaise ?? null,
      fulfillmentId: fulfillmentId ?? null,
    });
    const existingEvents = await eventModel.find({ operationId }).session(session).lean();
    if (existingEvents.length) {
      if (
        existingEvents.some(
          (event) =>
            event.orderId !== orderId ||
            event.eventType !== eventType ||
            event.operationDigest !== digest,
        )
      )
        throw fail(
          'Capacity operation identity was reused for another transition.',
          409,
          'CAPACITY_OPERATION_CONFLICT',
        );
      return { idempotent: true, events: existingEvents };
    }
    const allocations = await allocationModel
      .find({ orderId })
      .sort({ productId: 1, variantId: 1, deliveryDate: 1 })
      .session(session);
    if (!allocations.length)
      throw fail('Capacity allocation was not found.', 404, 'CAPACITY_ALLOCATION_NOT_FOUND');
    const authorityIds = [
      ...new Set(allocations.map((allocation) => String(allocation.authorityId))),
    ];
    const authorities = await authorityModel
      .find({ _id: { $in: authorityIds } })
      .session(session)
      .lean();
    const allocationTotals = await allocationModel
      .aggregate([
        {
          $match: {
            authorityId: { $in: authorityIds.map((id) => new mongoose.Types.ObjectId(id)) },
          },
        },
        {
          $group: {
            _id: '$authorityId',
            reservedQuantity: { $sum: '$reservedQuantity' },
            consumedQuantity: { $sum: '$consumedQuantity' },
            committedQuantity: { $sum: '$committedQuantity' },
          },
        },
      ])
      .session(session);
    const authorityById = new Map(
      authorities.map((authority) => [String(authority._id), authority]),
    );
    const totalsByAuthority = new Map(allocationTotals.map((row) => [String(row._id), row]));
    if (
      authorityIds.some((id) => {
        const authority = authorityById.get(id);
        const totals = totalsByAuthority.get(id) ?? {
          reservedQuantity: 0,
          consumedQuantity: 0,
          committedQuantity: 0,
        };
        return (
          !authority ||
          authority.reservedQuantity !== totals.reservedQuantity ||
          authority.consumedQuantity !== totals.consumedQuantity ||
          authority.committedQuantity !== totals.committedQuantity
        );
      })
    )
      throw fail(
        'Capacity counters do not match durable allocations.',
        409,
        'CAPACITY_COUNTER_DRIFT',
      );
    if (eventType === 'reservation_converted') {
      if (
        capture?.verified !== true ||
        !(capture.capturedAt instanceof Date) ||
        !Number.isFinite(capture.capturedAt.getTime()) ||
        capture.currency !== 'INR' ||
        !Number.isSafeInteger(capture.amountPaise) ||
        !Number.isSafeInteger(expectedAmountPaise) ||
        capture.amountPaise !== expectedAmountPaise
      )
        throw fail(
          'Captured payment is not verified against the purchase amount and currency.',
          409,
          'PAYMENT_CAPTURE_MISMATCH',
        );
      if (
        allocations.some(
          (allocation) =>
            allocation.reservedQuantity !== allocation.demandQuantity ||
            !allocation.reservationExpiresAt ||
            capture.capturedAt < allocation.reservationStartedAt ||
            capture.capturedAt >= allocation.reservationExpiresAt,
        )
      )
        throw fail(
          'Captured payment is late or its capacity reservation is no longer eligible.',
          409,
          'PAYMENT_RESERVATION_EXPIRED',
        );
    }
    if (eventType === 'reservation_expired' || eventType === 'reservation_released') {
      if (!['definitive_no_capture', 'verified_late_capture'].includes(paymentOutcome))
        throw fail(
          'Unresolved payment outcomes must keep reserved capacity protected.',
          409,
          'PAYMENT_OUTCOME_UNRESOLVED',
        );
      if (!(decisionAt instanceof Date) || !Number.isFinite(decisionAt.getTime()))
        throw fail(
          'A backend decision timestamp is required to resolve a reservation.',
          400,
          'DECISION_TIME_REQUIRED',
        );
      if (
        eventType === 'reservation_expired' &&
        allocations.some(
          (allocation) =>
            !allocation.reservationExpiresAt || decisionAt < allocation.reservationExpiresAt,
        )
      )
        throw fail('Reservation deadline has not elapsed.', 409, 'RESERVATION_NOT_EXPIRED');
      if (
        allocations.some((allocation) => {
          const sources = allocation.fulfillmentSources ?? [];
          return (
            allocation.reservedQuantity !== allocation.demandQuantity ||
            allocation.consumedQuantity !== 0 ||
            allocation.releasedQuantity !== 0 ||
            allocation.committedQuantity !== 0 ||
            sources.length === 0 ||
            sources.reduce((sum, source) => sum + source.quantity, 0) !==
              allocation.demandQuantity ||
            sources.some(
              (source) =>
                source.reservedQuantity !== source.quantity ||
                source.consumedQuantity !== 0 ||
                source.releasedQuantity !== 0 ||
                source.committedQuantity !== 0,
            )
          );
        })
      )
        throw fail(
          'Purchase reservation sources are incomplete or already transitioned.',
          409,
          'CAPACITY_SOURCE_DRIFT',
        );
      if (
        paymentOutcome === 'verified_late_capture' &&
        (!(
          capture?.verified === true &&
          capture.capturedAt instanceof Date &&
          capture.currency === 'INR' &&
          Number.isSafeInteger(capture.amountPaise) &&
          Number.isSafeInteger(expectedAmountPaise) &&
          capture.amountPaise === expectedAmountPaise
        ) ||
          allocations.some(
            (allocation) =>
              !allocation.reservationExpiresAt ||
              capture.capturedAt <= allocation.reservationExpiresAt,
          ))
      )
        throw fail(
          'Late capture evidence does not match the expired reservation.',
          409,
          'PAYMENT_CAPTURE_MISMATCH',
        );
    }
    const events = [];
    for (const allocation of allocations) {
      const authority = await authorityModel.findById(allocation.authorityId).session(session);
      if (!authority)
        throw fail('Capacity authority is missing.', 409, 'CAPACITY_AUTHORITY_UNAVAILABLE');
      const requested = quantityByAuthority
        ? quantityByAuthority[String(allocation.authorityId)]
        : undefined;
      if (quantityByAuthority && requested === undefined) continue;
      if (
        quantityByAuthority &&
        (!Number.isSafeInteger(requested) || requested < 0 || requested > allocation.demandQuantity)
      )
        throw fail('Capacity transition quantity is invalid.', 400, 'INVALID_CAPACITY_TRANSITION');
      if (requested === 0) continue;
      let quantity = requested;
      if (
        eventType === 'reservation_converted' ||
        eventType === 'reservation_released' ||
        eventType === 'reservation_expired'
      ) {
        quantity ??= allocation.reservedQuantity;
        if (quantity > allocation.reservedQuantity)
          throw fail(
            'Reservation transition exceeds its remaining allocation.',
            409,
            'CAPACITY_RESERVATION_CONFLICT',
          );
        allocation.reservedQuantity -= quantity;
        if (eventType === 'reservation_converted') {
          if (
            allocation.fulfillmentSources.length &&
            !moveSourceQuantity(
              allocation.fulfillmentSources,
              'reservedQuantity',
              'consumedQuantity',
              quantity,
            )
          )
            throw fail(
              'Fulfillment reservation sources do not reconcile.',
              409,
              'CAPACITY_SOURCE_DRIFT',
            );
          authority.reservedQuantity -= quantity;
          authority.consumedQuantity += quantity;
          allocation.consumedQuantity += quantity;
        } else {
          if (
            allocation.fulfillmentSources.length &&
            !moveSourceQuantity(
              allocation.fulfillmentSources,
              'reservedQuantity',
              'releasedQuantity',
              quantity,
            )
          )
            throw fail(
              'Fulfillment reservation sources do not reconcile.',
              409,
              'CAPACITY_SOURCE_DRIFT',
            );
          authority.reservedQuantity -= quantity;
          allocation.releasedQuantity += quantity;
        }
      } else if (eventType === 'consumption_released') {
        const source = fulfillmentId
          ? allocation.fulfillmentSources.find((item) => item.fulfillmentId === fulfillmentId)
          : null;
        if (fulfillmentId && !source) continue;
        quantity ??= source
          ? source.consumedQuantity - source.committedQuantity
          : allocation.consumedQuantity - allocation.committedQuantity;
        if (quantity > allocation.consumedQuantity - allocation.committedQuantity)
          throw fail(
            'Committed capacity cannot be released through ordinary operations.',
            409,
            'CAPACITY_COMMITTED',
          );
        if (source && quantity > source.consumedQuantity - source.committedQuantity)
          throw fail(
            'Requested cancellation exceeds this fulfillment’s uncommitted demand.',
            409,
            'CAPACITY_COMMITTED',
          );
        authority.consumedQuantity -= quantity;
        if (
          allocation.fulfillmentSources.length &&
          !releaseUncommittedSourceQuantity(allocation.fulfillmentSources, quantity, fulfillmentId)
        )
          throw fail(
            'Fulfillment consumption sources do not reconcile.',
            409,
            'CAPACITY_SOURCE_DRIFT',
          );
        allocation.consumedQuantity -= quantity;
        allocation.releasedQuantity += quantity;
      } else {
        const source = fulfillmentId
          ? allocation.fulfillmentSources.find((item) => item.fulfillmentId === fulfillmentId)
          : null;
        if (fulfillmentId && !source) continue;
        quantity ??= source
          ? source.consumedQuantity - source.committedQuantity
          : allocation.consumedQuantity - allocation.committedQuantity;
        if (fulfillmentId && quantity === 0)
          throw fail(
            'Fulfillment has no accepted consumed demand to commit.',
            409,
            'CAPACITY_COMMITMENT_CONFLICT',
          );
        if (quantity > allocation.consumedQuantity - allocation.committedQuantity)
          throw fail(
            'Production commitment exceeds accepted uncommitted demand.',
            409,
            'CAPACITY_COMMITMENT_CONFLICT',
          );
        if (source && quantity > source.consumedQuantity - source.committedQuantity)
          throw fail(
            'Fulfillment has no eligible consumed demand to commit.',
            409,
            'CAPACITY_COMMITMENT_CONFLICT',
          );
        if (source) source.committedQuantity += quantity;
        else if (allocation.fulfillmentSources.length) {
          let remaining = quantity;
          for (const item of [...allocation.fulfillmentSources].sort((a, b) =>
            a.fulfillmentId.localeCompare(b.fulfillmentId),
          )) {
            const committed = Math.min(remaining, item.consumedQuantity - item.committedQuantity);
            item.committedQuantity += committed;
            remaining -= committed;
            if (!remaining) break;
          }
          if (remaining)
            throw fail(
              'Fulfillment capacity source commitment does not reconcile.',
              409,
              'CAPACITY_SOURCE_DRIFT',
            );
        }
        authority.committedQuantity += quantity;
        allocation.committedQuantity += quantity;
      }
      if (
        !Number.isSafeInteger(authority.reservedQuantity) ||
        authority.reservedQuantity < 0 ||
        !Number.isSafeInteger(authority.consumedQuantity) ||
        authority.consumedQuantity < 0 ||
        !Number.isSafeInteger(authority.committedQuantity) ||
        authority.committedQuantity < 0
      )
        throw fail(
          'Capacity accounting would create an invalid counter.',
          409,
          'CAPACITY_COUNTER_INVALID',
        );
      if (quantity === 0 && !quantityByAuthority) continue;
      if (!safeQuantity(quantity))
        throw fail(
          'No eligible capacity remains for this transition.',
          409,
          'CAPACITY_TRANSITION_EMPTY',
        );
      await authority.save({ session });
      await allocation.save({ session });
      events.push({
        operationId,
        orderId,
        authorityId: authority._id,
        allocationId: allocation.allocationId,
        eventType,
        ...(['committed', 'consumption_released'].includes(eventType) && fulfillmentId
          ? { fulfillmentId }
          : {}),
        operationDigest: digest,
        quantity,
        occurredAt: clock(),
      });
    }
    if (!events.length)
      throw fail(
        'No eligible capacity remains for this transition.',
        409,
        'CAPACITY_TRANSITION_EMPTY',
      );
    await eventModel.create(events, { session, ordered: true });
    return { idempotent: false, events };
  }

  async function reconcileInTransaction({ session, identity }) {
    requireSession(session);
    const normalized = { ...identity, productId: String(identity.productId) };
    const authority = await authorityFor(session, normalized);
    const allocations = await allocationModel
      .find({ authorityId: authority._id })
      .session(session)
      .lean();
    const totals = allocations.reduce(
      (result, allocation) => ({
        reservedQuantity: result.reservedQuantity + allocation.reservedQuantity,
        consumedQuantity: result.consumedQuantity + allocation.consumedQuantity,
        committedQuantity: result.committedQuantity + allocation.committedQuantity,
      }),
      { reservedQuantity: 0, consumedQuantity: 0, committedQuantity: 0 },
    );
    const drift = {
      reservedQuantity: totals.reservedQuantity !== authority.reservedQuantity,
      consumedQuantity: totals.consumedQuantity !== authority.consumedQuantity,
      committedQuantity: totals.committedQuantity !== authority.committedQuantity,
    };
    return {
      identity: {
        productId: normalized.productId,
        variantId: normalized.variantId,
        deliveryDate: normalized.deliveryDate,
      },
      counters: {
        reservedQuantity: authority.reservedQuantity,
        consumedQuantity: authority.consumedQuantity,
        committedQuantity: authority.committedQuantity,
      },
      allocationTotals: totals,
      consistent: !Object.values(drift).some(Boolean),
      drift,
    };
  }

  return {
    prepareAuthorities,
    syncLimitInTransaction,
    reservationWindow: (startedAt = clock()) => {
      if (!(startedAt instanceof Date) || !Number.isFinite(startedAt.getTime()))
        throw new TypeError('A valid backend reservation start time is required.');
      return {
        reservationStartedAt: new Date(startedAt),
        reservationExpiresAt: new Date(startedAt.getTime() + 10 * 60 * 1000),
      };
    },
    reserveInTransaction: (args) => allocateInTransaction({ ...args, kind: 'reserved' }),
    consumeInTransaction: (args) => allocateInTransaction({ ...args, kind: 'consumed' }),
    convertReservationInTransaction: (args) =>
      transitionInTransaction({ ...args, eventType: 'reservation_converted' }),
    releaseReservationInTransaction: (args) =>
      transitionInTransaction({ ...args, eventType: 'reservation_released' }),
    expireReservationInTransaction: (args) =>
      transitionInTransaction({ ...args, eventType: 'reservation_expired' }),
    releaseConsumedInTransaction: (args) =>
      transitionInTransaction({ ...args, eventType: 'consumption_released' }),
    commitProductionInTransaction: (args) =>
      transitionInTransaction({ ...args, eventType: 'committed' }),
    reconcileInTransaction,
    normalizeDemand,
  };
}
