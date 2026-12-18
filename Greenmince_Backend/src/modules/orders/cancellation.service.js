import { createHash, randomBytes, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import AuditLog from '../../models/AuditLog.js';
import CapacityAuthority from '../../models/CapacityAuthority.js';
import CapacityAllocation from '../../models/CapacityAllocation.js';
import {
  Cancellation,
  CancellationConfirmation,
  CancellationEvent,
  FinancialAdjustment,
  RefundObligation,
} from '../../models/Cancellation.js';
import Fulfillment from '../../models/Fulfillment.js';
import Order from '../../models/Order.js';
import Payment from '../../models/Payment.js';
import { AppError } from '../../utils/AppError.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import { businessDateTimeToUtc, addBusinessDays } from '../../utils/scheduling/businessTime.js';
import { checkedAdd, checkedMultiply, checkedSubtract } from './orderCalculations.js';
import { createCapacityAllocationService } from './capacityAllocation.service.js';
import { deriveParentOrderStatus } from './orderPersistence.service.js';
import { authorizeLifecycleWrite } from './lifecyclePersistence.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const TOKEN = /^[A-Za-z0-9_-]{40,64}$/u;
const CUSTOMER_REASON = 'customer_requested';
const ADMIN_REASON = 'business_unable_to_fulfil';
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const fail = (message, status, code, details) => new AppError(message, status, code, details);
const hash = (value) => createHash('sha256').update(value).digest('hex');

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, stable(value[key])]),
  );
}

const digest = (value) => hash(JSON.stringify(stable(value)));
const sourceKey = ({ fulfillmentId, productId, variantId, deliveryDate }) =>
  `${fulfillmentId}:${String(productId)}:${variantId}:${deliveryDate}`;

function requiredActor(actorId, actorRole) {
  if (!mongoose.isValidObjectId(actorId) || !['customer', 'admin'].includes(actorRole))
    throw fail('Cancellation actor is unauthorized.', 401, 'CANCELLATION_AUTH_REQUIRED');
  return new mongoose.Types.ObjectId(actorId);
}

function normalizeRequest(input, actorRole) {
  if (!UUID.test(input?.orderId ?? '') || !Array.isArray(input?.selections))
    throw fail('Cancellation request is invalid.', 400, 'CANCELLATION_REQUEST_INVALID');
  if (!Number.isSafeInteger(input.expectedOrderVersion) || input.expectedOrderVersion < 0)
    throw fail('Expected order version is invalid.', 400, 'CANCELLATION_VERSION_INVALID');
  if (input.selections.length < 1 || input.selections.length > 100)
    throw fail(
      'Cancellation selection count is outside the supported bound.',
      400,
      'CANCELLATION_REQUEST_INVALID',
    );
  const seen = new Set();
  const selections = input.selections.map((selection) => {
    if (
      !UUID.test(selection?.lineId ?? '') ||
      !Number.isSafeInteger(selection.quantity) ||
      selection.quantity < 1
    )
      throw fail(
        'Cancellation line identity or quantity is invalid.',
        400,
        'CANCELLATION_REQUEST_INVALID',
      );
    if (seen.has(selection.lineId))
      throw fail(
        'Cancellation line identities must be unique.',
        400,
        'CANCELLATION_REQUEST_INVALID',
      );
    seen.add(selection.lineId);
    const deliveryDates = selection.deliveryDates;
    if (
      deliveryDates !== undefined &&
      (actorRole !== 'admin' ||
        !Array.isArray(deliveryDates) ||
        deliveryDates.length < 1 ||
        deliveryDates.length > 5 ||
        deliveryDates.some((date) => typeof date !== 'string') ||
        new Set(deliveryDates).size !== deliveryDates.length)
    )
      throw fail(
        'Date-specific cancellation is reserved for authorized exceptions.',
        400,
        'CANCELLATION_REQUEST_INVALID',
      );
    return {
      lineId: selection.lineId,
      quantity: selection.quantity,
      ...(deliveryDates ? { deliveryDates: [...deliveryDates].sort() } : {}),
    };
  });
  if (actorRole === 'admin') {
    if (
      input.reasonCode !== ADMIN_REASON ||
      typeof input.note !== 'string' ||
      input.note.trim().length < 5
    )
      throw fail(
        'Exceptional cancellation requires an approved reason and explanatory note.',
        400,
        'CANCELLATION_REASON_REQUIRED',
      );
  } else if (
    (input.reasonCode !== undefined && input.reasonCode !== CUSTOMER_REASON) ||
    input.note !== undefined
  ) {
    throw fail(
      'Customer cancellation cannot set administrator reasons.',
      400,
      'CANCELLATION_REQUEST_INVALID',
    );
  }
  return {
    orderId: input.orderId,
    expectedOrderVersion: input.expectedOrderVersion,
    selections,
    actorRole,
    reasonCode: actorRole === 'admin' ? input.reasonCode : CUSTOMER_REASON,
    ...(actorRole === 'admin' ? { note: input.note.trim() } : {}),
  };
}

function priorCancellationState(order, cancellations) {
  const byLine = new Map();
  const sourceCancelled = new Map();
  let merchandise = 0;
  let deliveryFee = 0;
  let payable = 0;
  let codReduction = 0;
  let refund = 0;
  const byFulfillment = new Map();
  for (const cancellation of cancellations) {
    const changes = cancellation.changes;
    for (const change of changes.lineChanges ?? []) {
      const lineState = byLine.get(change.lineId) ?? { quantity: 0, dates: new Map() };
      lineState.quantity += change.quantity;
      for (const date of change.weeklyDates ?? [])
        lineState.dates.set(
          date.deliveryDate,
          (lineState.dates.get(date.deliveryDate) ?? 0) + date.quantity,
        );
      byLine.set(change.lineId, lineState);
    }
    for (const source of changes.sourceDemand ?? []) {
      const key = `${source.lineId}:${source.componentId ?? ''}:${sourceKey(source)}`;
      sourceCancelled.set(key, checkedAdd(sourceCancelled.get(key) ?? 0, source.quantity));
    }
    for (const fulfillment of changes.fulfillmentChanges ?? []) {
      const state = byFulfillment.get(fulfillment.fulfillmentId) ?? {
        merchandise: 0,
        deliveryFee: 0,
        cod: 0,
      };
      state.merchandise = checkedAdd(state.merchandise, fulfillment.merchandiseReductionPaise);
      state.deliveryFee = checkedAdd(state.deliveryFee, fulfillment.deliveryFeeReductionPaise);
      state.cod = checkedAdd(state.cod, fulfillment.codObligationReductionPaise ?? 0);
      byFulfillment.set(fulfillment.fulfillmentId, state);
    }
    merchandise = checkedAdd(merchandise, changes.financial.merchandiseReductionPaise);
    deliveryFee = checkedAdd(deliveryFee, changes.financial.deliveryFeeReductionPaise);
    payable = checkedAdd(payable, changes.financial.payableReductionPaise);
    codReduction = checkedAdd(codReduction, changes.financial.codObligationReductionPaise);
    refund = checkedAdd(refund, changes.financial.refundObligationPaise);
  }
  const lines = new Map(order.termsSnapshot.lines.map((line) => [line.lineId, line]));
  for (const [lineId, state] of byLine) {
    const line = lines.get(lineId);
    if (!line)
      throw fail(
        'Cancellation history does not match the accepted order.',
        409,
        'CANCELLATION_HISTORY_CONFLICT',
      );
    if (line.type === 'weekly') {
      for (const selection of line.selections)
        if ((state.dates.get(selection.deliveryDate) ?? 0) > line.quantity)
          throw fail(
            'Weekly cancellation history exceeds the accepted quantity.',
            409,
            'CANCELLATION_HISTORY_CONFLICT',
          );
    } else if (state.quantity > line.quantity) {
      throw fail(
        'Cancellation history exceeds the accepted quantity.',
        409,
        'CANCELLATION_HISTORY_CONFLICT',
      );
    }
  }
  return {
    byLine,
    sourceCancelled,
    byFulfillment,
    merchandise,
    deliveryFee,
    payable,
    codReduction,
    refund,
  };
}

function lineRemaining(line, state) {
  if (!state) return line.quantity;
  if (line.type !== 'weekly') return line.quantity - state.quantity;
  return Math.min(
    ...line.selections.map(
      (selection) => line.quantity - (state.dates.get(selection.deliveryDate) ?? 0),
    ),
  );
}

function weeklyFullyCancelledQuantity(line, state) {
  if (!state) return 0;
  return Math.min(
    ...line.selections.map((selection) => state.dates.get(selection.deliveryDate) ?? 0),
  );
}

function cancellationDeadline(line, deliveryDate, slot) {
  if (line.type === 'weekly') {
    const breakfast = line.mealPeriod === 'breakfast';
    const cutoffDate = breakfast ? addBusinessDays(line.deliveryWeek, -1) : line.deliveryWeek;
    return businessDateTimeToUtc(cutoffDate, breakfast ? '21:00:00' : '00:00:00');
  }
  if (slot === 'morning')
    return businessDateTimeToUtc(addBusinessDays(deliveryDate, -1), '21:00:00');
  return businessDateTimeToUtc(deliveryDate, '00:00:00');
}

function issue(issues, code, message, lineId, fulfillmentId) {
  issues.push({
    code,
    message,
    ...(lineId ? { lineId } : {}),
    ...(fulfillmentId ? { fulfillmentId } : {}),
  });
}

function acceptedSourceRows(fulfillment, lineId, componentId) {
  const rows = [];
  for (const item of fulfillment.items) {
    for (const source of item.sources) {
      if (
        source.lineId === lineId &&
        (componentId === undefined
          ? source.componentId === undefined
          : source.componentId === componentId)
      )
        rows.push({ item, source });
    }
  }
  return rows;
}

function appendSourceDemand(target, fulfillment, lineId, componentId, expected, units) {
  const rows = acceptedSourceRows(fulfillment, lineId, componentId);
  const original = rows.reduce((sum, row) => checkedAdd(sum, row.source.units), 0);
  if (!Number.isSafeInteger(original) || original !== expected)
    throw fail(
      'Accepted fulfillment source attribution is inconsistent.',
      409,
      'CANCELLATION_SOURCE_CONFLICT',
    );
  let left = units;
  for (const { item, source } of rows) {
    const already = target.sourceDemand
      .filter(
        (candidate) =>
          candidate.lineId === lineId &&
          candidate.componentId === componentId &&
          candidate.fulfillmentId === fulfillment.fulfillmentId &&
          candidate.productId === String(item.productId) &&
          candidate.variantId === item.variantId,
      )
      .reduce((sum, candidate) => checkedAdd(sum, candidate.quantity), 0);
    const historical =
      target.prior.sourceCancelled.get(
        `${lineId}:${componentId ?? ''}:${sourceKey({ fulfillmentId: fulfillment.fulfillmentId, productId: item.productId, variantId: item.variantId, deliveryDate: fulfillment.deliveryDate })}`,
      ) ?? 0;
    const sourceRemaining = source.units - already - historical;
    const amount = Math.min(left, sourceRemaining);
    if (amount <= 0) continue;
    const existing = target.sourceDemand.find(
      (candidate) =>
        candidate.lineId === lineId &&
        candidate.componentId === componentId &&
        candidate.fulfillmentId === fulfillment.fulfillmentId &&
        String(candidate.productId) === String(item.productId) &&
        candidate.variantId === item.variantId &&
        candidate.deliveryDate === fulfillment.deliveryDate,
    );
    if (existing) existing.quantity += amount;
    else
      target.sourceDemand.push({
        lineId,
        ...(componentId ? { componentId } : {}),
        fulfillmentId: fulfillment.fulfillmentId,
        productId: String(item.productId),
        variantId: item.variantId,
        deliveryDate: fulfillment.deliveryDate,
        quantity: amount,
      });
    left -= amount;
    if (left === 0) break;
  }
  if (left !== 0)
    throw fail(
      'Cancellation exceeds the accepted source quantity.',
      409,
      'CANCELLATION_SOURCE_CONFLICT',
    );
}

async function computePlan({
  session,
  order,
  fulfillments,
  payment,
  cancellations,
  adjustmentModel,
  request,
  now,
  actorRole,
  refundObligations = [],
}) {
  const issues = [];
  if (order.paymentMethod !== 'online')
    issue(
      issues,
      'LEGACY_PAYMENT_MODE_READ_ONLY',
      'Historical COD purchases are available for read-only recovery; financial mutations are unavailable.',
    );
  if (
    !payment ||
    !Number.isSafeInteger(order.termsSnapshot?.financial?.totalPaise) ||
    !Number.isSafeInteger(order.termsSnapshot?.financial?.merchandiseSubtotalPaise) ||
    !Number.isSafeInteger(order.termsSnapshot?.financial?.deliveryTotalPaise)
  )
    throw fail(
      'Accepted payment and financial terms cannot be reconciled safely.',
      409,
      'CANCELLATION_FINANCIAL_UNAVAILABLE',
    );
  const prior = priorCancellationState(order, cancellations);
  const lineMap = new Map(order.termsSnapshot.lines.map((line) => [line.lineId, line]));
  const fulfillmentMap = new Map(
    fulfillments.map((fulfillment) => [fulfillment.fulfillmentId, fulfillment]),
  );
  const plan = {
    lineChanges: [],
    sourceDemand: [],
    fulfillmentChanges: [],
    capacityRelease: [],
    financial: {
      merchandiseReductionPaise: 0,
      deliveryFeeReductionPaise: 0,
      taxAdjustmentPaise: 0,
      payableReductionPaise: 0,
      codObligationReductionPaise: 0,
      refundObligationPaise: 0,
      remainingPayablePaise: 0,
    },
    prior,
    issues,
    deadlines: [],
    session,
  };

  if (!['confirmed', 'in_progress', 'partially_completed'].includes(order.status))
    issue(issues, 'PURCHASE_NOT_ACCEPTED', 'Only an accepted purchase can be cancelled.');
  if (order.paymentMethod === 'online' && order.paymentState !== 'captured')
    issue(
      issues,
      'PAYMENT_NOT_SETTLED',
      'Online purchase payment must be verified before cancellation.',
    );
  if (
    order.termsSnapshot.financial.deliveryFeeStatus !== 'verified' ||
    order.termsSnapshot.financial.totalPaise === null
  )
    issue(
      issues,
      'FINANCIAL_SNAPSHOT_UNAVAILABLE',
      'Accepted financial terms cannot be reconciled safely.',
    );
  if (
    !payment ||
    payment.orderId !== order.orderId ||
    payment.amountPaise !== order.termsSnapshot.financial.totalPaise
  )
    issue(
      issues,
      'PAYMENT_SNAPSHOT_CONFLICT',
      'Payment and accepted purchase totals do not reconcile.',
    );
  if (
    order.paymentMethod === 'online' &&
    (payment?.status !== 'captured' ||
      payment.verifiedAmountPaise !== payment.amountPaise ||
      payment.verifiedCurrency !== 'INR')
  )
    issue(
      issues,
      'PAYMENT_VERIFICATION_UNAVAILABLE',
      'Verified captured payment evidence is required for cancellation refund calculation.',
    );

  const requestFulfillments = new Map();
  for (const selection of request.selections) {
    const line = lineMap.get(selection.lineId);
    if (!line) {
      issue(
        issues,
        'PURCHASE_LINE_NOT_FOUND',
        'Requested line is not part of this purchase.',
        selection.lineId,
      );
      continue;
    }
    const lineState = prior.byLine.get(line.lineId);
    const remaining = lineRemaining(line, lineState);
    if (line.type !== 'weekly' || !selection.deliveryDates) {
      if (selection.quantity > remaining) {
        issue(
          issues,
          'CANCELLATION_QUANTITY_EXCEEDED',
          'Requested quantity exceeds the remaining purchased quantity.',
          line.lineId,
        );
        continue;
      }
    } else if (
      selection.deliveryDates.some(
        (date) => selection.quantity > line.quantity - (lineState?.dates.get(date) ?? 0),
      )
    ) {
      issue(
        issues,
        'CANCELLATION_QUANTITY_EXCEEDED',
        'Requested date quantity exceeds the remaining weekly quantity for that date.',
        line.lineId,
      );
      continue;
    }
    if (selection.deliveryDates && line.type !== 'weekly') {
      issue(
        issues,
        'CANCELLATION_SCOPE_INVALID',
        'Only a weekly package can use date-specific cancellation.',
        line.lineId,
      );
      continue;
    }
    const weeklyDates =
      line.type === 'weekly'
        ? (selection.deliveryDates ?? line.selections.map((row) => row.deliveryDate)).map(
            (deliveryDate) => ({ deliveryDate, quantity: selection.quantity }),
          )
        : [];
    if (line.type === 'weekly') {
      const validDates = new Set(line.selections.map((row) => row.deliveryDate));
      if (weeklyDates.some((row) => !validDates.has(row.deliveryDate))) {
        issue(
          issues,
          'WEEKLY_DATE_INVALID',
          'Cancellation date is outside the original five-day package.',
          line.lineId,
        );
        continue;
      }
      if (actorRole === 'customer' && selection.deliveryDates)
        issue(
          issues,
          'WEEKLY_PACKAGE_INDIVISIBLE',
          'Customer cancellation applies to complete remaining package quantities.',
          line.lineId,
        );
      for (const date of weeklyDates) {
        const already = lineState?.dates.get(date.deliveryDate) ?? 0;
        if (already + date.quantity > line.quantity)
          issue(
            issues,
            'CANCELLATION_QUANTITY_EXCEEDED',
            'Requested date quantity exceeds the original weekly package quantity.',
            line.lineId,
          );
      }
    }
    const affectedDates =
      line.type === 'weekly'
        ? weeklyDates.map((row) =>
            line.selections.find((item) => item.deliveryDate === row.deliveryDate),
          )
        : [{ deliveryDate: line.deliveryDate, slot: line.slot, quantity: selection.quantity }];
    let lineMerchandise = 0;
    for (let index = 0; index < affectedDates.length; index += 1) {
      const acceptedSelection = affectedDates[index];
      if (!acceptedSelection) continue;
      const deliveryDate =
        line.type === 'weekly' ? acceptedSelection.deliveryDate : line.deliveryDate;
      const slot = line.type === 'weekly' ? acceptedSelection.slot : line.slot;
      const quantity = line.type === 'weekly' ? weeklyDates[index].quantity : selection.quantity;
      const sourceCountBefore = plan.sourceDemand.length;
      const deadline = cancellationDeadline(line, deliveryDate, slot);
      plan.deadlines.push(deadline);
      if (actorRole === 'customer' && now >= deadline)
        issue(
          issues,
          'CANCELLATION_CUTOFF_PASSED',
          'The approved cancellation cutoff has passed.',
          line.lineId,
        );
      const fulfillment = fulfillments.find(
        (item) => item.deliveryDate === deliveryDate && item.slot === slot,
      );
      if (!fulfillment) {
        issue(
          issues,
          'FULFILLMENT_NOT_FOUND',
          'Original physical fulfillment is unavailable.',
          line.lineId,
        );
        continue;
      }
      const allowedForOrdinary =
        fulfillment.status === 'scheduled' && !fulfillment.productionCommittedAt;
      const allowedForException = ['scheduled', 'preparing', 'prepared', 'packed'].includes(
        fulfillment.status,
      );
      if (actorRole === 'customer' && !allowedForOrdinary)
        issue(
          issues,
          fulfillment.productionCommittedAt
            ? 'PRODUCTION_COMMITTED'
            : 'FULFILLMENT_NOT_CANCELLABLE',
          'Production commitment or fulfillment progress prevents ordinary cancellation.',
          line.lineId,
          fulfillment.fulfillmentId,
        );
      if (actorRole === 'admin' && !allowedForException)
        issue(
          issues,
          'FULFILLMENT_EXCEPTION_UNSUPPORTED',
          'Dispatched, delivered, failed or terminal fulfillments require a separate exception workflow.',
          line.lineId,
          fulfillment.fulfillmentId,
        );
      const fulfillmentChange = requestFulfillments.get(fulfillment.fulfillmentId) ?? {
        fulfillmentId: fulfillment.fulfillmentId,
        previousStatus: fulfillment.status,
        resultingStatus: fulfillment.status,
        merchandiseReductionPaise: 0,
        deliveryFeeReductionPaise: 0,
        sourceDemand: [],
        committedCapacityPreserved: 0,
      };
      if (line.type === 'daily') {
        appendSourceDemand(plan, fulfillment, line.lineId, undefined, line.quantity, quantity);
        lineMerchandise = checkedAdd(
          lineMerchandise,
          checkedMultiply(line.unitPricePaise, quantity),
        );
      } else if (line.type === 'combo') {
        for (const component of line.components) {
          const componentUnits = checkedMultiply(component.quantityPerOffer, quantity);
          appendSourceDemand(
            plan,
            fulfillment,
            line.lineId,
            component.componentId,
            checkedMultiply(component.quantityPerOffer, line.quantity),
            componentUnits,
          );
        }
        lineMerchandise = checkedAdd(
          lineMerchandise,
          checkedMultiply(line.unitPricePaise, quantity),
        );
      } else {
        appendSourceDemand(
          plan,
          fulfillment,
          line.lineId,
          undefined,
          checkedMultiply(acceptedSelection.unitsPerOffer, line.quantity),
          checkedMultiply(acceptedSelection.unitsPerOffer, quantity),
        );
        const daily = line.weeklyDailyAllocations.find((row) => row.deliveryDate === deliveryDate);
        if (!daily)
          issue(
            issues,
            'WEEKLY_FINANCIAL_ALLOCATION_INVALID',
            'Original weekly financial allocation is missing.',
            line.lineId,
          );
        else
          lineMerchandise = checkedAdd(
            lineMerchandise,
            checkedMultiply(daily.unitMerchandisePaise, quantity),
          );
      }
      fulfillmentChange.merchandiseReductionPaise = checkedAdd(
        fulfillmentChange.merchandiseReductionPaise,
        line.type === 'weekly'
          ? checkedMultiply(
              line.weeklyDailyAllocations.find((row) => row.deliveryDate === deliveryDate)
                ?.unitMerchandisePaise ?? 0,
              quantity,
            )
          : lineMerchandise,
      );
      fulfillmentChange.sourceDemand.push(...plan.sourceDemand.slice(sourceCountBefore));
      requestFulfillments.set(fulfillment.fulfillmentId, fulfillmentChange);
    }
    const lineChange = {
      lineId: line.lineId,
      type: line.type,
      quantity:
        line.type === 'weekly'
          ? selection.deliveryDates
            ? 0
            : selection.quantity
          : selection.quantity,
      weeklyDates,
      merchandiseReductionPaise: lineMerchandise,
    };
    plan.lineChanges.push(lineChange);
  }

  const orderLines = order.termsSnapshot.lines;
  for (const fulfillment of fulfillments) {
    const requested = requestFulfillments.get(fulfillment.fulfillmentId);
    const priorCancelled = prior.sourceCancelled;
    let activeBefore = 0;
    let activeAfter = 0;
    for (const item of fulfillment.items) {
      for (const source of item.sources) {
        const key = `${source.lineId}:${source.componentId ?? ''}:${sourceKey({ fulfillmentId: fulfillment.fulfillmentId, productId: item.productId, variantId: item.variantId, deliveryDate: fulfillment.deliveryDate })}`;
        const before = source.units - (priorCancelled.get(key) ?? 0);
        const current = (requested?.sourceDemand ?? [])
          .filter(
            (row) =>
              row.lineId === source.lineId &&
              row.componentId === source.componentId &&
              String(row.productId) === String(item.productId) &&
              row.variantId === item.variantId,
          )
          .reduce((sum, row) => checkedAdd(sum, row.quantity), 0);
        if (before < 0 || current > before) {
          issue(
            issues,
            'CANCELLATION_SOURCE_CONFLICT',
            'Cancellation quantities exceed the remaining accepted fulfillment source.',
            undefined,
            fulfillment.fulfillmentId,
          );
          continue;
        }
        activeBefore = checkedAdd(activeBefore, before);
        activeAfter = checkedAdd(activeAfter, before - current);
      }
    }
    if (requested) {
      if (activeBefore > 0 && activeAfter === 0) {
        if (['out_for_delivery', 'delivery_failed', 'delivered'].includes(fulfillment.status))
          issue(
            issues,
            'DELIVERY_FEE_EXCEPTION_UNSUPPORTED',
            'Delivery fee treatment after dispatch or delivery requires a separate exception workflow.',
            undefined,
            fulfillment.fulfillmentId,
          );
        const original = order.termsSnapshot.financial.fulfillmentAllocations.find(
          (row) => row.fulfillmentId === fulfillment.fulfillmentId,
        );
        if (!original || !Number.isSafeInteger(original.deliveryFeePaise))
          issue(
            issues,
            'DELIVERY_FEE_UNKNOWN',
            'Original delivery fee cannot be reconciled.',
            undefined,
            fulfillment.fulfillmentId,
          );
        else requested.deliveryFeeReductionPaise = original.deliveryFeePaise;
        requested.resultingStatus = 'cancelled';
      }
      plan.fulfillmentChanges.push(requested);
    }
  }

  const aggregatedDemand = new Map();
  for (const row of plan.sourceDemand) {
    const key = sourceKey(row);
    const aggregate = aggregatedDemand.get(key);
    if (aggregate) aggregate.quantity = checkedAdd(aggregate.quantity, row.quantity);
    else aggregatedDemand.set(key, { ...row });
  }
  for (const row of aggregatedDemand.values()) {
    const allocation = await CapacityAllocation.findOne({
      orderId: order.orderId,
      productId: row.productId,
      variantId: row.variantId,
      deliveryDate: row.deliveryDate,
    }).session(plan.session);
    const authority =
      allocation &&
      (await CapacityAuthority.findById(allocation.authorityId).session(plan.session).lean());
    if (!allocation || !authority) {
      issue(
        issues,
        'CAPACITY_ATTRIBUTION_UNAVAILABLE',
        'Exact original capacity allocation is unavailable.',
        row.lineId,
        row.fulfillmentId,
      );
      continue;
    }
    const totals = await CapacityAllocation.aggregate([
      { $match: { authorityId: allocation.authorityId } },
      {
        $group: {
          _id: '$authorityId',
          reserved: { $sum: '$reservedQuantity' },
          consumed: { $sum: '$consumedQuantity' },
          committed: { $sum: '$committedQuantity' },
        },
      },
    ]).session(plan.session);
    const total = totals[0] ?? { reserved: 0, consumed: 0, committed: 0 };
    if (
      total.reserved !== authority.reservedQuantity ||
      total.consumed !== authority.consumedQuantity ||
      total.committed !== authority.committedQuantity
    ) {
      issue(
        issues,
        'CAPACITY_COUNTER_DRIFT',
        'Capacity counters do not reconcile with durable allocations.',
        row.lineId,
        row.fulfillmentId,
      );
      continue;
    }
    const source = allocation.fulfillmentSources.find(
      (item) => item.fulfillmentId === row.fulfillmentId,
    );
    if (!source || row.quantity > source.consumedQuantity) {
      issue(
        issues,
        'CAPACITY_SOURCE_CONFLICT',
        'Cancellation exceeds exact consumed fulfillment capacity.',
        row.lineId,
        row.fulfillmentId,
      );
      continue;
    }
    const fulfillment = fulfillmentMap.get(row.fulfillmentId);
    if (
      (fulfillment?.productionCommittedAt &&
        source.committedQuantity !== source.consumedQuantity) ||
      (!fulfillment?.productionCommittedAt && source.committedQuantity > 0)
    ) {
      issue(
        issues,
        'CAPACITY_COMMITMENT_CONFLICT',
        'Fulfillment commitment metadata does not reconcile with source capacity.',
        row.lineId,
        row.fulfillmentId,
      );
      continue;
    }
    if (
      actorRole === 'customer' &&
      row.quantity > source.consumedQuantity - source.committedQuantity
    )
      issue(
        issues,
        'PRODUCTION_COMMITTED',
        'Committed production capacity cannot be cancelled ordinarily.',
        row.lineId,
        row.fulfillmentId,
      );
    const releasable = Math.min(row.quantity, source.consumedQuantity - source.committedQuantity);
    const committed = row.quantity - releasable;
    if (releasable > 0)
      plan.capacityRelease.push({
        ...row,
        quantity: releasable,
        allocationId: allocation.allocationId,
        authorityId: String(allocation.authorityId),
      });
    if (committed > 0 && actorRole === 'admin') {
      const current = plan.fulfillmentChanges.find(
        (change) => change.fulfillmentId === row.fulfillmentId,
      );
      if (current)
        current.committedCapacityPreserved = checkedAdd(
          current.committedCapacityPreserved,
          committed,
        );
    }
  }

  for (const line of plan.lineChanges) {
    plan.financial.merchandiseReductionPaise = checkedAdd(
      plan.financial.merchandiseReductionPaise,
      line.merchandiseReductionPaise,
    );
  }
  for (const change of plan.fulfillmentChanges)
    plan.financial.deliveryFeeReductionPaise = checkedAdd(
      plan.financial.deliveryFeeReductionPaise,
      change.deliveryFeeReductionPaise,
    );
  plan.financial.payableReductionPaise = checkedAdd(
    plan.financial.merchandiseReductionPaise,
    plan.financial.deliveryFeeReductionPaise,
  );
  plan.financial.refundObligationPaise = plan.financial.payableReductionPaise;
  // A sibling may already have been financially closed without a cancellation.
  const deliveryAdjustments = await adjustmentModel
    .find({ orderId: order.orderId, deliveryEventId: { $exists: true } })
    .select('payableReductionPaise merchandiseReductionPaise deliveryFeeReductionPaise')
    .session(session)
    .lean();
  let cumulativePayableReduction = checkedAdd(prior.payable, plan.financial.payableReductionPaise);
  let cumulativeMerchandise = checkedAdd(
    prior.merchandise,
    plan.financial.merchandiseReductionPaise,
  );
  let cumulativeDeliveryFee = checkedAdd(
    prior.deliveryFee,
    plan.financial.deliveryFeeReductionPaise,
  );
  for (const adjustment of deliveryAdjustments) {
    cumulativePayableReduction = checkedAdd(
      cumulativePayableReduction,
      adjustment.payableReductionPaise,
    );
    cumulativeMerchandise = checkedAdd(cumulativeMerchandise, adjustment.merchandiseReductionPaise);
    cumulativeDeliveryFee = checkedAdd(cumulativeDeliveryFee, adjustment.deliveryFeeReductionPaise);
  }
  if (cumulativePayableReduction > order.termsSnapshot.financial.totalPaise)
    issue(
      issues,
      'FINANCIAL_ADJUSTMENT_CEILING',
      'Cumulative cancellation exceeds the accepted payable amount.',
    );
  plan.financial.remainingPayablePaise =
    cumulativePayableReduction <= order.termsSnapshot.financial.totalPaise
      ? checkedSubtract(order.termsSnapshot.financial.totalPaise, cumulativePayableReduction)
      : 0;
  if (
    cumulativeMerchandise > order.termsSnapshot.financial.merchandiseSubtotalPaise ||
    cumulativeDeliveryFee > order.termsSnapshot.financial.deliveryTotalPaise
  )
    issue(
      issues,
      'FINANCIAL_ADJUSTMENT_CEILING',
      'Cancellation adjustments exceed the accepted financial snapshot.',
    );
  if (
    order.paymentMethod === 'online' &&
    checkedAdd(
      refundObligations.reduce((sum, obligation) => checkedAdd(sum, obligation.amountPaise), 0),
      plan.financial.refundObligationPaise,
    ) > payment?.verifiedAmountPaise
  )
    issue(
      issues,
      'REFUND_CEILING_EXCEEDED',
      'Refund obligations exceed the verified captured amount.',
    );

  plan.fulfillmentChanges.sort((a, b) => a.fulfillmentId.localeCompare(b.fulfillmentId));
  plan.capacityRelease.sort((a, b) => sourceKey(a).localeCompare(sourceKey(b)));
  plan.sourceDemand.sort(
    (a, b) => sourceKey(a).localeCompare(sourceKey(b)) || a.lineId.localeCompare(b.lineId),
  );
  plan.financial.taxAdjustmentPaise = 0; // Selling prices are tax-inclusive; no statutory tax split is approved.
  const remainingByLine = new Map(prior.byLine);
  for (const change of plan.lineChanges) {
    const state = remainingByLine.get(change.lineId) ?? { quantity: 0, dates: new Map() };
    state.quantity += change.quantity;
    for (const date of change.weeklyDates)
      state.dates.set(date.deliveryDate, (state.dates.get(date.deliveryDate) ?? 0) + date.quantity);
    remainingByLine.set(change.lineId, state);
  }
  return {
    ...plan,
    issues,
    eligible: issues.length === 0,
    remainingQuantities: orderLines.map((line) => {
      const state = remainingByLine.get(line.lineId);
      const fullyCancelled = weeklyFullyCancelledQuantity(line, state);
      return {
        lineId: line.lineId,
        type: line.type,
        remainingQuantity:
          line.type === 'weekly' ? line.quantity - fullyCancelled : lineRemaining(line, state),
        ...(line.type === 'weekly'
          ? {
              availableCompletePackageQuantity: lineRemaining(line, state),
              remainingByDate: line.selections.map((selection) => ({
                deliveryDate: selection.deliveryDate,
                quantity: line.quantity - (state?.dates.get(selection.deliveryDate) ?? 0),
              })),
            }
          : {}),
      };
    }),
  };
}

function customerOutcome(cancellation, adjustment, refundObligation, order) {
  const { codObligationReductionPaise: _codObligationReductionPaise, ...onlineFinancialChanges } =
    cancellation.changes.financial;
  return {
    cancellationId: cancellation.cancellationId,
    orderId: cancellation.orderId,
    orderStatus: order.status,
    kind: cancellation.kind,
    occurredAt: cancellation.occurredAt,
    lineChanges: cancellation.changes.lineChanges,
    fulfillmentChanges: cancellation.changes.fulfillmentChanges.map(
      ({
        fulfillmentId,
        previousStatus,
        resultingStatus,
        codObligationReductionPaise,
        remainingCodObligationPaise,
      }) => ({
        fulfillmentId,
        previousStatus,
        resultingStatus,
        ...(order.paymentMethod === 'cod' && codObligationReductionPaise !== undefined
          ? { codObligationReductionPaise, remainingCodObligationPaise }
          : {}),
      }),
    ),
    financial: {
      originalPayablePaise: order.termsSnapshot.financial.totalPaise,
      ...onlineFinancialChanges,
      refund: refundObligation
        ? {
            status: refundObligation.status,
            amountPaise: refundObligation.amountPaise,
            currency: refundObligation.currency,
          }
        : null,
    },
    idempotent: false,
    ...(adjustment ? { adjustmentId: adjustment.adjustmentId } : {}),
  };
}

export function createCancellationService({
  transaction = withCatalogTransaction,
  clock = () => new Date(),
  failureInjector = async () => {},
  afterCancellationRead = async () => {},
  capacityService = createCapacityAllocationService(),
  models = {},
} = {}) {
  const M = {
    order: models.Order ?? Order,
    fulfillment: models.Fulfillment ?? Fulfillment,
    payment: models.Payment ?? Payment,
    cancellation: models.Cancellation ?? Cancellation,
    confirmation: models.CancellationConfirmation ?? CancellationConfirmation,
    adjustment: models.FinancialAdjustment ?? FinancialAdjustment,
    refund: models.RefundObligation ?? RefundObligation,
    event: models.CancellationEvent ?? CancellationEvent,
    allocation: models.CapacityAllocation ?? CapacityAllocation,
    authority: models.CapacityAuthority ?? CapacityAuthority,
    audit: models.AuditLog ?? AuditLog,
  };

  async function loadOrder(session, request, actorId, actorRole) {
    const filter = { orderId: request.orderId };
    if (actorRole === 'customer') filter.customerId = actorId;
    const order = await M.order.findOne(filter).session(session);
    if (!order) throw fail('Purchase not found.', 404, 'RESOURCE_NOT_FOUND');
    return order;
  }

  async function preview(input, actorId, actorRole) {
    const actor = requiredActor(actorId, actorRole);
    const request = normalizeRequest(input, actorRole);
    const now = clock();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
      throw new TypeError('Cancellation clock must return a valid date.');
    const token = randomBytes(32).toString('base64url');
    const confirmationId = randomUUID();
    const issued = await transaction(async (session) => {
      const order = await loadOrder(session, request, actor, actorRole);
      await afterCancellationRead({ orderId: order.orderId, orderVersion: order.__v });
      const fulfillments = await M.fulfillment
        .find({ orderId: order.orderId })
        .session(session)
        .lean();
      const payment = await M.payment.findOne({ orderId: order.orderId }).session(session).lean();
      const cancellations = await M.cancellation
        .find({ orderId: order.orderId })
        .session(session)
        .lean();
      const refundObligations = await M.refund
        .find({ orderId: order.orderId })
        .session(session)
        .lean();
      if (order.__v !== request.expectedOrderVersion)
        throw fail(
          'Purchase changed before cancellation preview.',
          409,
          'CANCELLATION_VERSION_CONFLICT',
        );
      const plan = await computePlan({
        adjustmentModel: M.adjustment,
        session,
        order,
        fulfillments,
        payment,
        cancellations,
        request,
        now,
        actorRole,
        refundObligations,
      });
      if (!plan.eligible)
        return {
          eligible: false,
          issues: plan.issues,
          remainingQuantities: plan.remainingQuantities,
        };
      const fulfillmentVersions = fulfillments
        .filter((item) =>
          plan.fulfillmentChanges.some((change) => change.fulfillmentId === item.fulfillmentId),
        )
        .map((item) => ({ fulfillmentId: item.fulfillmentId, version: item.__v }))
        .sort((a, b) => a.fulfillmentId.localeCompare(b.fulfillmentId));
      const requestDigest = digest(request);
      const previewData = {
        orderId: order.orderId,
        kind: actorRole === 'admin' ? 'exceptional' : 'ordinary',
        requested: request.selections,
        lineChanges: plan.lineChanges,
        sourceDemand: plan.sourceDemand,
        fulfillmentChanges: plan.fulfillmentChanges,
        capacityRelease: plan.capacityRelease,
        financial: plan.financial,
        remainingQuantities: plan.remainingQuantities,
        deadlines: plan.deadlines.map((date) => date.toISOString()),
      };
      const resultDigest = digest(previewData);
      const earliestDeadline =
        actorRole === 'customer' && plan.deadlines.length
          ? new Date(Math.min(...plan.deadlines.map((date) => date.getTime())))
          : null;
      const expiresAt = new Date(
        Math.min(
          now.getTime() + CONFIRMATION_TTL_MS,
          earliestDeadline?.getTime() ?? Number.MAX_SAFE_INTEGER,
        ),
      );
      if (expiresAt <= now)
        return {
          eligible: false,
          issues: [
            { code: 'CANCELLATION_CUTOFF_PASSED', message: 'The cancellation cutoff has passed.' },
          ],
          remainingQuantities: plan.remainingQuantities,
        };
      const confirmation = new M.confirmation({
        confirmationId,
        tokenDigest: hash(token),
        customerId: order.customerId,
        actorId: actor,
        actorRole,
        orderId: order.orderId,
        kind: previewData.kind,
        orderVersion: order.__v,
        fulfillmentVersions,
        requestDigest,
        resultDigest,
        preview: { ...previewData, request },
        issuedAt: now,
        expiresAt,
        state: 'issued',
      });
      await confirmation.save({ session });
      const publicPreview = {
        orderId: previewData.orderId,
        kind: previewData.kind,
        requested: previewData.requested,
        lineChanges: previewData.lineChanges,
        fulfillmentChanges: previewData.fulfillmentChanges.map(
          ({
            fulfillmentId,
            previousStatus,
            resultingStatus,
            merchandiseReductionPaise,
            deliveryFeeReductionPaise,
          }) => ({
            fulfillmentId,
            previousStatus,
            resultingStatus,
            merchandiseReductionPaise,
            deliveryFeeReductionPaise,
          }),
        ),
        capacityRelease: plan.capacityRelease.map(({ fulfillmentId, deliveryDate, quantity }) => ({
          fulfillmentId,
          deliveryDate,
          quantity,
        })),
        financial: (() => {
          const { codObligationReductionPaise: _codObligationReductionPaise, ...online } =
            previewData.financial;
          return online;
        })(),
        remainingQuantities: previewData.remainingQuantities,
        deadlines: previewData.deadlines,
      };
      return {
        eligible: true,
        preview: {
          ...publicPreview,
          confirmation: { confirmationId, token, expiresAt },
        },
      };
    });
    return issued.eligible ? issued.preview : issued;
  }

  async function resultForCancellation(cancellation, idempotent = true) {
    const [order, adjustment, refundObligation] = await Promise.all([
      M.order.findOne({ orderId: cancellation.orderId }).lean(),
      M.adjustment.findOne({ cancellationId: cancellation.cancellationId }).lean(),
      M.refund.findOne({ cancellationId: cancellation.cancellationId }).lean(),
    ]);
    if (!order)
      throw fail(
        'Cancellation outcome requires reconciliation.',
        503,
        'CANCELLATION_OUTCOME_UNRESOLVED',
      );
    return { ...customerOutcome(cancellation, adjustment, refundObligation, order), idempotent };
  }

  async function confirm(input, actorId, actorRole, operationId) {
    const actor = requiredActor(actorId, actorRole);
    if (
      !UUID.test(input?.confirmationId ?? '') ||
      !TOKEN.test(input?.confirmationToken ?? '') ||
      typeof operationId !== 'string' ||
      operationId.length < 16 ||
      operationId.length > 100
    )
      throw fail(
        'Cancellation confirmation identity is invalid.',
        400,
        'CANCELLATION_CONFIRMATION_INVALID',
      );
    const durableOperationId = uuidFromDigest(
      digest({ actorRole, actorId: String(actor), operationKey: operationId }),
    );
    const tokenDigest = hash(input.confirmationToken);
    const requestDigest = digest({
      confirmationId: input.confirmationId,
      actorRole,
      actorId: String(actor),
    });
    try {
      return await transaction(async (session) => {
        const now = clock();
        if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
          throw new TypeError('Cancellation clock must return a valid date.');
        const priorByOperation = await M.cancellation
          .findOne({ operationId: durableOperationId })
          .session(session)
          .lean();
        if (priorByOperation) {
          if (priorByOperation.requestDigest !== requestDigest)
            throw fail(
              'Cancellation operation identity was reused with different content.',
              409,
              'CANCELLATION_IDEMPOTENCY_CONFLICT',
            );
          return resultForCancellation(priorByOperation, true);
        }
        const confirmation = await M.confirmation
          .findOne({ confirmationId: input.confirmationId })
          .session(session);
        if (
          !confirmation ||
          confirmation.tokenDigest !== tokenDigest ||
          String(confirmation.actorId) !== String(actor) ||
          confirmation.actorRole !== actorRole
        )
          throw fail(
            'Cancellation confirmation is invalid.',
            409,
            'CANCELLATION_CONFIRMATION_INVALID',
          );
        const priorByConfirmation = await M.cancellation
          .findOne({ confirmationId: confirmation.confirmationId })
          .session(session)
          .lean();
        if (priorByConfirmation) {
          if (priorByConfirmation.requestDigest !== requestDigest)
            throw fail(
              'Cancellation confirmation has already been used.',
              409,
              'CANCELLATION_CONFIRMATION_CONSUMED',
            );
          return resultForCancellation(priorByConfirmation, true);
        }
        if (confirmation.state !== 'issued' || now >= confirmation.expiresAt)
          throw fail(
            'Cancellation confirmation has expired or was consumed.',
            409,
            'CANCELLATION_CONFIRMATION_EXPIRED',
          );
        const request = normalizeRequest(confirmation.preview.request, actorRole);
        if (confirmation.requestDigest !== digest(request))
          throw fail(
            'Cancellation confirmation request is inconsistent.',
            409,
            'CANCELLATION_CONFIRMATION_INVALID',
          );
        const order = await loadOrder(session, request, actor, actorRole);
        await afterCancellationRead({ orderId: order.orderId, orderVersion: order.__v });
        if (order.__v !== confirmation.orderVersion || order.__v !== request.expectedOrderVersion)
          throw fail(
            'Purchase changed after cancellation preview.',
            409,
            'CANCELLATION_VERSION_CONFLICT',
          );
        const fulfillments = await M.fulfillment.find({ orderId: order.orderId }).session(session);
        const fulfillmentById = new Map(fulfillments.map((item) => [item.fulfillmentId, item]));
        for (const version of confirmation.fulfillmentVersions) {
          const fulfillment = fulfillmentById.get(version.fulfillmentId);
          if (!fulfillment || fulfillment.__v !== version.version)
            throw fail(
              'Fulfillment changed after cancellation preview.',
              409,
              'CANCELLATION_VERSION_CONFLICT',
            );
        }
        const payment = await M.payment.findOne({ orderId: order.orderId }).session(session).lean();
        const cancellations = await M.cancellation
          .find({ orderId: order.orderId })
          .session(session)
          .lean();
        const refundObligations = await M.refund
          .find({ orderId: order.orderId })
          .session(session)
          .lean();
        const plainFulfillments = fulfillments.map((item) => item.toObject({ depopulate: true }));
        const plan = await computePlan({
          adjustmentModel: M.adjustment,
          session,
          order: order.toObject({ depopulate: true }),
          fulfillments: plainFulfillments,
          payment,
          cancellations,
          request,
          now,
          actorRole,
          refundObligations,
        });
        if (!plan.eligible)
          throw fail('Cancellation is no longer eligible.', 409, 'CANCELLATION_NOT_ELIGIBLE', {
            issues: plan.issues,
          });
        const previewData = {
          orderId: order.orderId,
          kind: actorRole === 'admin' ? 'exceptional' : 'ordinary',
          requested: request.selections,
          lineChanges: plan.lineChanges,
          sourceDemand: plan.sourceDemand,
          fulfillmentChanges: plan.fulfillmentChanges,
          capacityRelease: plan.capacityRelease,
          financial: plan.financial,
          remainingQuantities: plan.remainingQuantities,
          deadlines: plan.deadlines.map((date) => date.toISOString()),
        };
        if (digest(previewData) !== confirmation.resultDigest)
          throw fail('Cancellation terms changed after preview.', 409, 'CANCELLATION_STALE');

        const cancellationId = randomUUID();
        const capacityOperationIds = [];
        const releasesByFulfillment = new Map();
        for (const release of plan.capacityRelease) {
          const sources = releasesByFulfillment.get(release.fulfillmentId) ?? [];
          sources.push(release);
          releasesByFulfillment.set(release.fulfillmentId, sources);
        }
        for (const [fulfillmentId, rows] of [...releasesByFulfillment].sort(([a], [b]) =>
          a.localeCompare(b),
        )) {
          const quantityByAuthority = {};
          for (const row of rows)
            quantityByAuthority[row.authorityId] = checkedAdd(
              quantityByAuthority[row.authorityId] ?? 0,
              row.quantity,
            );
          const capacityOperationId = uuidFromDigest(
            digest({ operationId: durableOperationId, fulfillmentId }),
          );
          await capacityService.releaseConsumedInTransaction({
            session,
            orderId: order.orderId,
            operationId: capacityOperationId,
            fulfillmentId,
            quantityByAuthority,
          });
          capacityOperationIds.push(capacityOperationId);
          await failureInjector('after_capacity_release');
        }

        const cancellationChanges = {
          lineChanges: plan.lineChanges,
          sourceDemand: plan.sourceDemand,
          fulfillmentChanges: plan.fulfillmentChanges,
          capacityRelease: plan.capacityRelease,
          capacityOperationIds,
          financial: plan.financial,
          remainingQuantities: plan.remainingQuantities,
        };
        const cancellation = new M.cancellation({
          cancellationId,
          operationId: durableOperationId,
          confirmationId: confirmation.confirmationId,
          orderId: order.orderId,
          customerId: order.customerId,
          actorId: actor,
          actorRole,
          kind: confirmation.kind,
          reasonCode: request.reasonCode,
          ...(request.note ? { note: request.note } : {}),
          requestDigest,
          previousOrderVersion: order.__v,
          resultingOrderVersion: order.__v + 1,
          changes: cancellationChanges,
          capacityOutcome: plan.fulfillmentChanges.some(
            (item) => item.committedCapacityPreserved > 0,
          )
            ? 'committed_demand_preserved'
            : 'released',
          occurredAt: now,
        });
        await cancellation.save({ session });
        await failureInjector('after_cancellation_record');

        const adjustment = new M.adjustment({
          cancellationId,
          operationId: durableOperationId,
          orderId: order.orderId,
          paymentId: payment.paymentId,
          currency: 'INR',
          merchandiseReductionPaise: plan.financial.merchandiseReductionPaise,
          deliveryFeeReductionPaise: plan.financial.deliveryFeeReductionPaise,
          taxAdjustmentPaise: plan.financial.taxAdjustmentPaise,
          payableReductionPaise: plan.financial.payableReductionPaise,
          codObligationReductionPaise: plan.financial.codObligationReductionPaise,
          refundObligationPaise: plan.financial.refundObligationPaise,
          remainingPayablePaise: plan.financial.remainingPayablePaise,
          allocations: plan.fulfillmentChanges.map((change) => ({
            fulfillmentId: change.fulfillmentId,
            merchandiseReductionPaise: change.merchandiseReductionPaise,
            deliveryFeeReductionPaise: change.deliveryFeeReductionPaise,
            codObligationReductionPaise: change.codObligationReductionPaise ?? 0,
            remainingCodObligationPaise: change.remainingCodObligationPaise ?? null,
          })),
          occurredAt: now,
        });
        authorizeLifecycleWrite(adjustment, {
          model: 'FinancialAdjustment',
          operation: 'financial_adjustment',
          session,
        });
        await adjustment.save({ session });
        await failureInjector('after_financial_adjustment');

        let refund = null;
        if (plan.financial.refundObligationPaise > 0) {
          refund = new M.refund({
            operationId: uuidFromDigest(
              digest({ operationId: durableOperationId, kind: 'refund_obligation' }),
            ),
            cancellationId,
            orderId: order.orderId,
            paymentId: payment.paymentId,
            source: 'online_capture',
            amountPaise: plan.financial.refundObligationPaise,
            currency: 'INR',
            status: 'pending_execution',
            createdAt: now,
          });
          authorizeLifecycleWrite(refund, {
            model: 'RefundObligation',
            operation: 'refund_obligation',
            session,
          });
          await refund.save({ session });
          await failureInjector('after_refund_obligation');
        }

        for (const change of plan.fulfillmentChanges) {
          if (change.resultingStatus === change.previousStatus) continue;
          const fulfillment = fulfillmentById.get(change.fulfillmentId);
          const update = M.fulfillment.updateOne(
            {
              _id: fulfillment._id,
              orderId: order.orderId,
              fulfillmentId: change.fulfillmentId,
              status: change.previousStatus,
              __v: fulfillment.__v,
            },
            {
              $set: { status: 'cancelled', updatedAt: now },
              $push: { timestamps: { status: 'cancelled', at: now } },
              $inc: { __v: 1 },
            },
            { session, runValidators: true, timestamps: false },
          );
          authorizeLifecycleWrite(update, {
            model: 'Fulfillment',
            operation: 'cancellation',
            session,
          });
          const result = await update;
          if (result.modifiedCount !== 1)
            throw fail(
              'Fulfillment changed during cancellation.',
              409,
              'CANCELLATION_VERSION_CONFLICT',
            );
          await failureInjector('after_fulfillment_update');
        }

        const children = await M.fulfillment
          .find({ orderId: order.orderId })
          .session(session)
          .lean();
        const previousOrderStatus = order.status;
        const parentStatus = deriveParentOrderStatus({ fulfillments: children });
        if (parentStatus !== order.status) {
          order.status = parentStatus;
          order.timestamps.push({ name: parentStatus, at: now });
        }
        order.cancellationRevision += 1;
        order.financialRevision += 1;
        order.updatedAt = now;
        authorizeLifecycleWrite(order, { model: 'Order', operation: 'cancellation', session });
        await order.save({ session });
        await failureInjector('after_parent_update');

        const event = new M.event({
          operationId: durableOperationId,
          cancellationId,
          orderId: order.orderId,
          actorId: actor,
          actorRole,
          eventType: 'cancellation_confirmed',
          reasonCode: request.reasonCode,
          occurredAt: now,
        });
        await event.save({ session });
        await M.audit.create(
          [
            {
              actorId: actor,
              eventName: 'order.cancellation.confirmed',
              targetType: 'order',
              targetId: order.orderId,
              result: 'success',
              reasonCode: request.reasonCode.toUpperCase(),
              requestId: durableOperationId,
              occurredAt: now,
              purgeAt: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000),
              metadata: {
                context: actorRole,
                previousState: previousOrderStatus,
                newState: parentStatus,
                affectedScope: plan.lineChanges
                  .map((change) => change.lineId)
                  .join(',')
                  .slice(0, 300),
                ...(request.note ? { internalReason: request.note.slice(0, 240) } : {}),
              },
            },
          ],
          { session },
        );
        await failureInjector('after_cancellation_event');

        const confirmationUpdate = M.confirmation.updateOne(
          {
            _id: confirmation._id,
            confirmationId: confirmation.confirmationId,
            tokenDigest,
            actorId: actor,
            state: 'issued',
            expiresAt: { $gt: now },
          },
          { $set: { state: 'consumed', consumedAt: now, cancellationId, updatedAt: now } },
          { session, runValidators: true, timestamps: false },
        );
        authorizeLifecycleWrite(confirmationUpdate, {
          model: 'CancellationConfirmation',
          operation: 'cancellation_confirmation_consume',
          session,
        });
        const confirmationResult = await confirmationUpdate;
        if (confirmationResult.modifiedCount !== 1)
          throw fail(
            'Cancellation confirmation was already consumed.',
            409,
            'CANCELLATION_CONFIRMATION_CONSUMED',
          );
        await failureInjector('after_confirmation_consumption');
        cancellation.resultingOrderVersion = order.__v;
        return customerOutcome(cancellation, adjustment, refund, order);
      });
    } catch (error) {
      if (!error?.hasErrorLabel?.('UnknownTransactionCommitResult')) throw error;
      const committed = await M.cancellation.findOne({ operationId: durableOperationId }).lean();
      if (!committed) throw error;
      return resultForCancellation(committed, true);
    }
  }

  async function summary(customerId, orderId) {
    const order = await M.order.findOne({ orderId, customerId }).lean();
    if (!order) throw fail('Purchase not found.', 404, 'RESOURCE_NOT_FOUND');
    const cancellations = await M.cancellation.find({ orderId }).sort({ occurredAt: 1 }).lean();
    const adjustments = await M.adjustment.find({ orderId }).sort({ occurredAt: 1 }).lean();
    const refunds = await M.refund.find({ orderId }).sort({ createdAt: 1 }).lean();
    const state = priorCancellationState(order, cancellations);
    return {
      originalPayablePaise: order.termsSnapshot.financial.totalPaise,
      cancelledMerchandisePaise: state.merchandise,
      deliveryFeeAdjustmentPaise: state.deliveryFee,
      adjustedPayablePaise: checkedSubtract(
        order.termsSnapshot.financial.totalPaise,
        adjustments.reduce((sum, item) => checkedAdd(sum, item.payableReductionPaise), 0),
      ),
      ...(order.paymentMethod === 'cod'
        ? {
            codOutstandingPaise: checkedSubtract(
              order.termsSnapshot.financial.totalPaise,
              state.codReduction,
            ),
          }
        : {}),
      lines: order.termsSnapshot.lines.map((line) => ({
        lineId: line.lineId,
        originalQuantity: line.quantity,
        cancelledQuantity:
          line.type === 'weekly'
            ? weeklyFullyCancelledQuantity(line, state.byLine.get(line.lineId))
            : (state.byLine.get(line.lineId)?.quantity ?? 0),
        remainingQuantity:
          line.type === 'weekly'
            ? line.quantity - weeklyFullyCancelledQuantity(line, state.byLine.get(line.lineId))
            : lineRemaining(line, state.byLine.get(line.lineId)),
        ...(line.type === 'weekly'
          ? {
              availableCompletePackageQuantity: lineRemaining(line, state.byLine.get(line.lineId)),
              remainingByDate: line.selections.map((selection) => ({
                deliveryDate: selection.deliveryDate,
                quantity:
                  line.quantity -
                  (state.byLine.get(line.lineId)?.dates.get(selection.deliveryDate) ?? 0),
              })),
            }
          : {}),
      })),
      cancellations: cancellations.map((item) => ({
        cancellationId: item.cancellationId,
        kind: item.kind,
        occurredAt: item.occurredAt,
        lineChanges: item.changes.lineChanges,
      })),
      financialAdjustments: adjustments.map((item) => ({
        adjustmentId: item.adjustmentId,
        payableReductionPaise: item.payableReductionPaise,
      })),
      refundObligations: refunds.map((item) => ({
        obligationId: item.obligationId,
        status: item.status,
        amountPaise: item.amountPaise,
        currency: item.currency,
      })),
    };
  }

  return { preview, confirm, summary };
}

function uuidFromDigest(value) {
  const bytes = Buffer.from(value.slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
