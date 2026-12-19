import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { AppError } from '../../utils/AppError.js';
import { getBusinessDateTime } from '../../utils/scheduling/businessTime.js';
import { ORDER_SLOTS } from '../../constants/order.constants.js';
import Fulfillment from '../../models/Fulfillment.js';
import Order from '../../models/Order.js';
import { Cancellation } from '../../models/Cancellation.js';
import { CapacityAllocation } from '../../models/CapacityAllocation.js';
import PurchaseSnapshotBucket from '../../models/PurchaseSnapshotBucket.js';
import { expandPurchaseSnapshots } from './purchaseSnapshots.js';
import { checkedAdd, checkedMultiply, checkedSubtract } from './orderCalculations.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';

const fail = (message, status, code) => new AppError(message, status, code);
const MAX_FULFILLMENTS = 2000;
const MAX_ITEMS = 100_000;
const MAX_GROUPS = 25_000;
const MAX_INGREDIENT_GROUPS = 25_000;
const MAX_INGREDIENT_CONTRIBUTIONS = 1_000_000;
const MAX_CANCELLATIONS_PER_BATCH = 10_000;
const MAX_ALLOCATIONS_PER_BATCH = 10_000;
const MAX_BUCKETS_PER_BATCH = 10_000;
const MAX_BATCH_BSON_BYTES = 64 * 1024 * 1024;
const BATCH_SIZE = 20;
const ACCEPTED_ORDER_STATES = new Set([
  'confirmed',
  'in_progress',
  'completed',
  'partially_completed',
  'cancelled',
  'closed_unfulfilled',
]);
const ACTIVE_FULFILLMENT_STATES = new Set(['scheduled', 'preparing', 'prepared', 'packed']);
const HISTORICAL_CLOSED_STATES = new Set(['cancelled', 'closed_unfulfilled']);
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const dayMs = 86_400_000;

function normalizeRange(input, now) {
  const today = getBusinessDateTime(now).businessDate;
  const from = input.from ?? today;
  const to = input.to ?? from;
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs + 1;
  if (days < 1 || days > 31)
    throw fail(
      'Delivery range cannot exceed 31 inclusive calendar days.',
      400,
      'DELIVERY_DATE_RANGE_INVALID',
    );
  return { from, to };
}

function cursorDecode(cursor, filters) {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      !value ||
      typeof value.after !== 'string' ||
      value.filterDigest !== digest(filters) ||
      Buffer.from(JSON.stringify(value)).toString('base64url') !== cursor
    )
      throw new Error('cursor');
    return value.after;
  } catch {
    throw fail(
      'Kitchen production cursor is invalid or belongs to different filters.',
      400,
      'INVALID_KITCHEN_CURSOR',
    );
  }
}

function cursorEncode(after, filters) {
  return Buffer.from(JSON.stringify({ after, filterDigest: digest(filters) })).toString(
    'base64url',
  );
}

function aggregateCancellationRows(rows) {
  const totals = new Map();
  for (const row of rows) {
    const key = `${row._id.orderId}|${row._id.lineId}|${row._id.deliveryDate ?? ''}`;
    if (!row._id.lineId || !Number.isSafeInteger(row.quantity) || row.quantity < 0)
      throw fail('Cancellation source demand is inconsistent.', 409, 'KITCHEN_DEMAND_INCONSISTENT');
    totals.set(key, row.quantity);
  }
  return totals;
}

function validateCancellationReferences(orderId, lines, cancellations) {
  for (const [key, quantity] of cancellations) {
    if (!key.startsWith(`${orderId}|`)) continue;
    const [, lineId, deliveryDate] = key.split('|');
    const line = lines.find((row) => row.lineId === lineId);
    if (!line)
      throw fail(
        'Cancellation references a missing accepted purchase line.',
        409,
        'KITCHEN_CANCELLATION_INCONSISTENT',
      );
    if (line.type === 'weekly') {
      if (
        !line.selections?.some((selection) => selection.deliveryDate === deliveryDate) ||
        quantity > line.quantity
      )
        throw fail(
          'Weekly cancellation date or quantity is inconsistent.',
          409,
          'KITCHEN_CANCELLATION_INCONSISTENT',
        );
    } else if (deliveryDate || quantity > line.quantity) {
      throw fail(
        'Cancellation quantity or date is inconsistent.',
        409,
        'KITCHEN_CANCELLATION_INCONSISTENT',
      );
    }
  }
}

async function loadCancellations(orderIds, session, model) {
  if (!orderIds.length) return new Map();
  const candidateCount = await model
    .countDocuments({ orderId: { $in: orderIds } })
    .limit(MAX_CANCELLATIONS_PER_BATCH + 1)
    .session(session)
    .maxTimeMS(10_000);
  if (candidateCount > MAX_CANCELLATIONS_PER_BATCH)
    throw fail(
      'Kitchen cancellation history bound exceeded; retry with narrower filters.',
      503,
      'KITCHEN_RESOURCE_LIMIT',
    );
  const pipeline = [
    { $match: { orderId: { $in: orderIds } } },
    { $unwind: '$changes.lineChanges' },
    {
      $project: {
        orderId: 1,
        lineId: '$changes.lineChanges.lineId',
        quantity: '$changes.lineChanges.quantity',
        weeklyDates: '$changes.lineChanges.weeklyDates',
      },
    },
    { $unwind: { path: '$weeklyDates', preserveNullAndEmptyArrays: true } },
    {
      $group: {
        _id: {
          orderId: '$orderId',
          lineId: '$lineId',
          deliveryDate: { $ifNull: ['$weeklyDates.deliveryDate', ''] },
        },
        quantity: { $sum: { $ifNull: ['$weeklyDates.quantity', '$quantity'] } },
      },
    },
    { $limit: MAX_CANCELLATIONS_PER_BATCH + 1 },
  ];
  const rows = await model.aggregate(pipeline).session(session).option({ maxTimeMS: 10_000 });
  if (rows.length > MAX_CANCELLATIONS_PER_BATCH)
    throw fail(
      'Kitchen cancellation source bound exceeded; retry with a narrower date range.',
      503,
      'KITCHEN_RESOURCE_LIMIT',
    );
  return aggregateCancellationRows(rows);
}

function groupKey(row) {
  return [row.deliveryDate, row.slot, row.productId, row.variantId, row.dietaryClassification].join(
    '|',
  );
}

function ingredientGroupKey(row) {
  return [row.deliveryDate, row.slot, row.ingredientId, row.baseUnit].join('|');
}

function compareSlot(left, right) {
  return ORDER_SLOTS.indexOf(left) - ORDER_SLOTS.indexOf(right);
}

function lineForSource(lines, source) {
  const line = lines.find((candidate) => candidate.lineId === source.lineId);
  if (!line || line.type !== source.offerType)
    throw fail(
      'Fulfillment source does not match its accepted purchase.',
      409,
      'KITCHEN_DEMAND_INCONSISTENT',
    );
  if (line.type === 'weekly') {
    const selection = line.selections?.find((item) => item.deliveryDate === source.deliveryDate);
    if (!selection || source.units !== checkedMultiply(line.quantity, selection.unitsPerOffer))
      throw fail(
        'Weekly fulfillment source does not reconcile.',
        409,
        'KITCHEN_DEMAND_INCONSISTENT',
      );
    return { line, unitsPerOffer: selection.unitsPerOffer, cancellationDate: source.deliveryDate };
  }
  if (line.type === 'combo') {
    const component = line.components?.find((item) => item.componentId === source.componentId);
    if (!component || source.units !== checkedMultiply(line.quantity, component.quantityPerOffer))
      throw fail(
        'Combo fulfillment source does not reconcile.',
        409,
        'KITCHEN_DEMAND_INCONSISTENT',
      );
    return { line, unitsPerOffer: component.quantityPerOffer, cancellationDate: '' };
  }
  if (line.type !== 'daily' || source.units !== line.quantity)
    throw fail('Daily fulfillment source does not reconcile.', 409, 'KITCHEN_DEMAND_INCONSISTENT');
  return { line, unitsPerOffer: 1, cancellationDate: '' };
}

function cancellationForSource(source, lines, cancellations, orderId, deliveryDate) {
  const { line, unitsPerOffer, cancellationDate } = lineForSource(lines, {
    ...source,
    deliveryDate,
  });
  const cancelledOffers = cancellations.get(`${orderId}|${line.lineId}|${cancellationDate}`) ?? 0;
  const removed = checkedMultiply(cancelledOffers, unitsPerOffer);
  if (removed > source.units)
    throw fail(
      'Cancellation exceeds immutable fulfillment source demand.',
      409,
      'KITCHEN_DEMAND_INCONSISTENT',
    );
  return removed;
}

function historicalProductForSource(item, source, orderLines, deliveryDate) {
  const sourceWithDate = { ...source, deliveryDate };
  const { line } = lineForSource(orderLines, sourceWithDate);
  const product =
    line.type === 'daily'
      ? line.product
      : line.type === 'weekly'
        ? line.selections.find((row) => row.deliveryDate === deliveryDate)?.product
        : line.components.find((row) => row.componentId === source.componentId)?.product;
  if (
    !product ||
    String(product.productId) !== String(item.productId) ||
    product.variantId !== item.variantId ||
    !['vegetarian', 'non_vegetarian', 'egg', 'unknown', 'vegan'].includes(
      product.dietaryClassification,
    )
  )
    throw fail(
      'Historical product snapshot cannot be bound to fulfillment demand.',
      409,
      'KITCHEN_SNAPSHOT_INCONSISTENT',
    );
  return product;
}

function ingredientComposition(product) {
  if (!Array.isArray(product.ingredients) || product.ingredients.length > 50)
    throw fail(
      'Historical ingredient composition is invalid.',
      409,
      'KITCHEN_SNAPSHOT_INCONSISTENT',
    );
  const seen = new Set();
  const ingredients = product.ingredients.map((ingredient) => {
    const ingredientId = String(ingredient.ingredientId);
    if (
      !/^[a-f\d]{24}$/iu.test(ingredientId) ||
      !['mg', 'uL', 'each'].includes(ingredient.baseUnit) ||
      !Number.isSafeInteger(ingredient.quantityBaseUnits) ||
      ingredient.quantityBaseUnits <= 0 ||
      typeof ingredient.name !== 'string' ||
      !ingredient.name.trim() ||
      seen.has(ingredientId)
    )
      throw fail(
        'Historical ingredient identity or composition is inconsistent.',
        409,
        'KITCHEN_INGREDIENT_INCONSISTENT',
      );
    seen.add(ingredientId);
    return {
      ingredientId: ingredientId.toLowerCase(),
      name: ingredient.name.trim(),
      baseUnit: ingredient.baseUnit,
      quantityBaseUnits: ingredient.quantityBaseUnits,
    };
  });
  return ingredients.sort((left, right) => left.ingredientId.localeCompare(right.ingredientId));
}

function compositionKey(ingredients) {
  return JSON.stringify(
    ingredients.map(({ ingredientId, baseUnit, quantityBaseUnits }) => [
      ingredientId,
      baseUnit,
      quantityBaseUnits,
    ]),
  );
}

function displayScale(baseUnit, quantity) {
  if (baseUnit === 'each') return { divisor: 1n, unit: 'each' };
  if (baseUnit === 'mg')
    return quantity >= 1_000_000
      ? { divisor: 1_000_000n, unit: 'kg' }
      : quantity >= 1_000
        ? { divisor: 1_000n, unit: 'g' }
        : { divisor: 1n, unit: 'mg' };
  return quantity >= 1_000_000
    ? { divisor: 1_000_000n, unit: 'L' }
    : quantity >= 1_000
      ? { divisor: 1_000n, unit: 'mL' }
      : { divisor: 1n, unit: 'uL' };
}

export function formatIngredientQuantity(quantityBaseUnits, baseUnit) {
  if (
    !Number.isSafeInteger(quantityBaseUnits) ||
    quantityBaseUnits < 0 ||
    !['mg', 'uL', 'each'].includes(baseUnit)
  )
    throw new TypeError('Ingredient display quantity is invalid.');
  const { divisor, unit } = displayScale(baseUnit, quantityBaseUnits);
  const value = BigInt(quantityBaseUnits);
  const whole = value / divisor;
  const remainder = value % divisor;
  const decimalPlaces = divisor === 1n ? 0 : divisor.toString().length - 1;
  const fraction = remainder
    ? `.${remainder.toString().padStart(decimalPlaces, '0').replace(/0+$/u, '')}`
    : '';
  return { quantity: `${whole}${fraction}`, unit };
}

function addIngredientGroup(groups, ingredient, input) {
  const key = [input.deliveryDate, input.slot, ingredient.ingredientId, ingredient.baseUnit].join(
    '|',
  );
  let group = groups.get(key);
  if (!group) {
    group = {
      deliveryDate: input.deliveryDate,
      slot: input.slot,
      ingredientId: ingredient.ingredientId,
      baseUnit: ingredient.baseUnit,
      historicalNames: new Set(),
      originalAcceptedBaseUnits: 0,
      remainingDeliveryObligationBaseUnits: 0,
      committedProductionBaseUnits: 0,
      remainingUncommittedProductionBaseUnits: 0,
      activeProductionBaseUnits: 0,
      completedHistoricalBaseUnits: 0,
      dispatchedBaseUnits: 0,
      deliveryExceptionBaseUnits: 0,
      historicalCommittedBaseUnits: 0,
      sourceQuantities: Object.fromEntries(
        ['daily', 'weekly', 'combo'].map((type) => [
          type,
          {
            originalAcceptedBaseUnits: 0,
            remainingDeliveryObligationBaseUnits: 0,
            activeProductionBaseUnits: 0,
            completedHistoricalBaseUnits: 0,
            dispatchedBaseUnits: 0,
            deliveryExceptionBaseUnits: 0,
          },
        ]),
      ),
    };
    groups.set(key, group);
  }
  group.historicalNames.add(ingredient.name);
  for (const [field, quantity] of Object.entries(input.quantities ?? {}))
    group[field] = checkedAdd(group[field], quantity);
  if (input.offerType)
    for (const [field, quantity] of Object.entries(input.sourceQuantities ?? {}))
      group.sourceQuantities[input.offerType][field] = checkedAdd(
        group.sourceQuantities[input.offerType][field],
        quantity,
      );
}

export function itemCommitmentMap(fulfillments, allocations) {
  const byFulfillment = new Map();
  const seen = new Set();
  const fulfillmentById = new Map(fulfillments.map((row) => [row.fulfillmentId, row]));
  for (const allocation of allocations) {
    const allocationTotals = {
      quantity: 0,
      reservedQuantity: 0,
      consumedQuantity: 0,
      releasedQuantity: 0,
      committedQuantity: 0,
    };
    const identity = `${allocation.orderId}|${allocation.productId}|${allocation.variantId}|${allocation.deliveryDate}`;
    if (seen.has(identity))
      throw fail('Duplicate capacity source identity.', 409, 'KITCHEN_CAPACITY_INCONSISTENT');
    seen.add(identity);
    for (const source of allocation.fulfillmentSources ?? []) {
      const fulfillment = fulfillmentById.get(source.fulfillmentId);
      if (!fulfillment) continue;
      if (
        allocation.orderId !== fulfillment.orderId ||
        allocation.deliveryDate !== fulfillment.deliveryDate
      )
        throw fail(
          'Capacity source references a different purchase or delivery date.',
          409,
          'KITCHEN_CAPACITY_INCONSISTENT',
        );
      for (const field of [
        'quantity',
        'reservedQuantity',
        'consumedQuantity',
        'releasedQuantity',
        'committedQuantity',
      ])
        if (!Number.isSafeInteger(source[field]) || source[field] < 0)
          throw fail(
            'Capacity source quantities are inconsistent.',
            409,
            'KITCHEN_CAPACITY_INCONSISTENT',
          );
      if (
        checkedAdd(
          checkedAdd(source.reservedQuantity, source.consumedQuantity),
          source.releasedQuantity,
        ) !== source.quantity ||
        source.committedQuantity > source.consumedQuantity
      )
        throw fail(
          'Capacity source quantities do not reconcile.',
          409,
          'KITCHEN_CAPACITY_INCONSISTENT',
        );
      for (const field of Object.keys(allocationTotals))
        allocationTotals[field] = checkedAdd(allocationTotals[field], source[field]);
      const sourceKey = `${source.fulfillmentId}|${allocation.productId}|${allocation.variantId}`;
      if (byFulfillment.has(sourceKey))
        throw fail('Duplicate fulfillment capacity source.', 409, 'KITCHEN_CAPACITY_INCONSISTENT');
      byFulfillment.set(sourceKey, source);
    }
    const allocationFieldNames = {
      quantity: 'demandQuantity',
      reservedQuantity: 'reservedQuantity',
      consumedQuantity: 'consumedQuantity',
      releasedQuantity: 'releasedQuantity',
      committedQuantity: 'committedQuantity',
    };
    if (
      Object.entries(allocationFieldNames).some(
        ([sourceField, allocationField]) =>
          !Number.isSafeInteger(allocation[allocationField]) ||
          allocation[allocationField] !== allocationTotals[sourceField],
      )
    )
      throw fail(
        'Capacity allocation totals disagree with fulfillment sources.',
        409,
        'KITCHEN_CAPACITY_INCONSISTENT',
      );
  }
  const result = new Map();
  for (const fulfillment of fulfillments) {
    const itemTotals = new Map();
    for (const item of fulfillment.items) {
      const key = `${item.productId}|${item.variantId}`;
      itemTotals.set(key, checkedAdd(itemTotals.get(key) ?? 0, item.quantity));
    }
    for (const [key, quantity] of itemTotals) {
      const source = byFulfillment.get(`${fulfillment.fulfillmentId}|${key}`);
      if (!source || source.quantity !== quantity)
        throw fail(
          'Fulfillment capacity attribution is missing or ambiguous.',
          409,
          'KITCHEN_CAPACITY_INCONSISTENT',
        );
      result.set(`${fulfillment.fulfillmentId}|${key}`, source.committedQuantity);
    }
    const committed = [...itemTotals.keys()].reduce(
      (sum, key) => checkedAdd(sum, result.get(`${fulfillment.fulfillmentId}|${key}`) ?? 0),
      0,
    );
    for (const key of byFulfillment.keys())
      if (
        key.startsWith(`${fulfillment.fulfillmentId}|`) &&
        !itemTotals.has(key.slice(fulfillment.fulfillmentId.length + 1))
      )
        throw fail(
          'Capacity source has no matching fulfillment item.',
          409,
          'KITCHEN_CAPACITY_INCONSISTENT',
        );
    if (Boolean(fulfillment.productionCommittedAt) !== committed > 0)
      throw fail(
        'Production commitment metadata disagrees with capacity source records.',
        409,
        'KITCHEN_CAPACITY_INCONSISTENT',
      );
  }
  return result;
}

function addGroup(groups, input) {
  const key = groupKey(input);
  let group = groups.get(key);
  if (!group) {
    group = {
      deliveryDate: input.deliveryDate,
      slot: input.slot,
      productId: input.productId,
      variantId: input.variantId,
      dietaryClassification: input.dietaryClassification,
      productLabels: new Set(),
      variantLabels: new Set(),
      originalAcceptedQuantity: 0,
      remainingDeliveryObligationQuantity: 0,
      committedProductionQuantity: 0,
      remainingUncommittedProductionQuantity: 0,
      activeProductionQuantity: 0,
      completedHistoricalQuantity: 0,
      dispatchedQuantity: 0,
      deliveryExceptionQuantity: 0,
      historicalCommittedQuantity: 0,
      sourceQuantities: { daily: 0, weekly: 0, combo: 0 },
    };
    groups.set(key, group);
  }
  group.productLabels.add(input.productName);
  group.variantLabels.add(input.variantName);
  for (const field of [
    'originalAcceptedQuantity',
    'remainingDeliveryObligationQuantity',
    'committedProductionQuantity',
    'remainingUncommittedProductionQuantity',
    'activeProductionQuantity',
    'completedHistoricalQuantity',
    'dispatchedQuantity',
    'deliveryExceptionQuantity',
    'historicalCommittedQuantity',
  ])
    group[field] = checkedAdd(group[field], input[field] ?? 0);
  if (input.offerType)
    group.sourceQuantities[input.offerType] = checkedAdd(
      group.sourceQuantities[input.offerType],
      input.originalQuantity,
    );
}

function sortGroups(groups) {
  return [...groups.values()]
    .map((group) => ({
      ...group,
      productLabels: [...group.productLabels].sort(),
      variantLabels: [...group.variantLabels].sort(),
    }))
    .sort(
      (left, right) =>
        left.deliveryDate.localeCompare(right.deliveryDate) ||
        compareSlot(left.slot, right.slot) ||
        left.productId.localeCompare(right.productId) ||
        left.variantId.localeCompare(right.variantId) ||
        left.dietaryClassification.localeCompare(right.dietaryClassification),
    );
}

function sortIngredientGroups(groups) {
  return [...groups.values()]
    .map((group) => {
      const names = [...group.historicalNames].sort();
      const displayQuantities = Object.fromEntries(
        [
          'originalAcceptedBaseUnits',
          'remainingDeliveryObligationBaseUnits',
          'committedProductionBaseUnits',
          'remainingUncommittedProductionBaseUnits',
          'activeProductionBaseUnits',
          'completedHistoricalBaseUnits',
          'dispatchedBaseUnits',
          'deliveryExceptionBaseUnits',
          'historicalCommittedBaseUnits',
        ].map((field) => [field, formatIngredientQuantity(group[field], group.baseUnit)]),
      );
      return {
        ...group,
        ingredientName: names[0],
        historicalNames: names,
        displayQuantities,
      };
    })
    .sort(
      (left, right) =>
        left.deliveryDate.localeCompare(right.deliveryDate) ||
        compareSlot(left.slot, right.slot) ||
        left.ingredientId.localeCompare(right.ingredientId) ||
        left.baseUnit.localeCompare(right.baseUnit),
    );
}

export function createAdminKitchenService({
  transaction = withCatalogTransaction,
  fulfillmentModel = Fulfillment,
  orderModel = Order,
  cancellationModel = Cancellation,
  allocationModel = CapacityAllocation,
  snapshotModel = PurchaseSnapshotBucket,
  clock = () => new Date(),
} = {}) {
  async function runReport(input, reportType) {
    const range = normalizeRange(input, clock());
    const filters = {
      from: range.from,
      to: range.to,
      slot: input.slot ?? null,
      dietaryClassification: input.dietaryClassification ?? null,
      productId: input.productId?.toLowerCase() ?? null,
      variantId: input.variantId ?? null,
      ingredientId: reportType === 'ingredients' ? (input.ingredientId ?? null) : null,
      reportType,
      limit: input.limit,
    };
    const after = cursorDecode(input.cursor, filters);
    const groups = await transaction(async (session) => {
      const count = await fulfillmentModel
        .countDocuments({
          deliveryDate: { $gte: range.from, $lte: range.to },
          ...(input.slot ? { slot: input.slot } : {}),
        })
        .session(session)
        .maxTimeMS(10_000);
      if (count > MAX_FULFILLMENTS)
        throw fail(
          'Kitchen candidate bound exceeded; retry with narrower filters.',
          503,
          'KITCHEN_RESOURCE_LIMIT',
        );
      const cursor = fulfillmentModel
        .find({
          deliveryDate: { $gte: range.from, $lte: range.to },
          ...(input.slot ? { slot: input.slot } : {}),
        })
        .sort({ deliveryDate: 1, slot: 1, fulfillmentId: 1 })
        .session(session)
        .maxTimeMS(10_000)
        .lean()
        .cursor({ batchSize: BATCH_SIZE });
      const allGroups = new Map();
      const allIngredientGroups = new Map();
      const ingredientUnits = new Map();
      let batch = [];
      let processedItems = 0;
      let processedIngredientContributions = 0;
      const processBatch = async (fulfillments) => {
        if (!fulfillments.length) return;
        const orderIds = [...new Set(fulfillments.map((row) => row.orderId))];
        const orders = await orderModel
          .find({ orderId: { $in: orderIds } })
          .select('orderId customerId status paymentMethod paymentState termsSnapshot')
          .limit(orderIds.length + 1)
          .session(session)
          .maxTimeMS(10_000)
          .lean();
        const ordersById = new Map(orders.map((row) => [row.orderId, row]));
        if (orders.length !== orderIds.length || orderIds.some((id) => !ordersById.has(id)))
          throw fail('Fulfillment parent purchase is missing.', 409, 'KITCHEN_PARENT_INCONSISTENT');
        const eligible = fulfillments.filter((row) => {
          const order = ordersById.get(row.orderId);
          return (
            order.paymentMethod === 'online' &&
            order.paymentState === 'captured' &&
            ACCEPTED_ORDER_STATES.has(order.status)
          );
        });
        if (!eligible.length) return;
        const eligibleOrderIds = [...new Set(eligible.map((row) => row.orderId))];
        const [cancellations, allocations, buckets] = await Promise.all([
          loadCancellations(eligibleOrderIds, session, cancellationModel),
          allocationModel
            .find({
              orderId: { $in: eligibleOrderIds },
              deliveryDate: { $gte: range.from, $lte: range.to },
            })
            .select(
              'orderId productId variantId deliveryDate demandQuantity reservedQuantity consumedQuantity releasedQuantity committedQuantity fulfillmentSources',
            )
            .limit(MAX_ALLOCATIONS_PER_BATCH + 1)
            .session(session)
            .maxTimeMS(10_000)
            .lean(),
          snapshotModel
            .find({ orderId: { $in: eligibleOrderIds } })
            .select('orderId customerId bucket products')
            .sort({ orderId: 1, bucket: 1 })
            .limit(MAX_BUCKETS_PER_BATCH + 1)
            .session(session)
            .maxTimeMS(10_000)
            .lean(),
        ]);
        if (
          allocations.length > MAX_ALLOCATIONS_PER_BATCH ||
          buckets.length > MAX_BUCKETS_PER_BATCH
        )
          throw fail(
            'Kitchen supporting-record bound exceeded; retry with narrower filters.',
            503,
            'KITCHEN_RESOURCE_LIMIT',
          );
        const batchBytes = [...orders, ...allocations, ...buckets].reduce(
          (total, row) => checkedAdd(total, mongoose.mongo.BSON.calculateObjectSize(row)),
          0,
        );
        if (batchBytes > MAX_BATCH_BSON_BYTES)
          throw fail(
            'Kitchen supporting-record byte bound exceeded; retry with narrower filters.',
            503,
            'KITCHEN_RESOURCE_LIMIT',
          );
        const commitmentByItem = itemCommitmentMap(eligible, allocations);
        for (const orderId of eligibleOrderIds) {
          const order = ordersById.get(orderId);
          const orderGroups = eligible.filter((row) => row.orderId === orderId);
          const expanded = await expandPurchaseSnapshots(order, orderGroups, session, {
            snapshotBuckets: buckets,
            allowPartialFulfillments: true,
            deliveryDateRange: range,
          });
          const lines = expanded.lines;
          validateCancellationReferences(orderId, lines, cancellations);
          for (const fulfillment of expanded.fulfillments) {
            if (fulfillment.status === 'planned' || fulfillment.status === 'voided') {
              const hasCommitment = fulfillment.items.some(
                (item) =>
                  (commitmentByItem.get(
                    `${fulfillment.fulfillmentId}|${item.productId}|${item.variantId}`,
                  ) ?? 0) > 0,
              );
              if (hasCommitment)
                throw fail(
                  'Unplanned fulfillment carries committed production.',
                  409,
                  'KITCHEN_CAPACITY_INCONSISTENT',
                );
              continue;
            }
            for (const rawItem of fulfillment.items) {
              processedItems += 1;
              if (processedItems > MAX_ITEMS)
                throw fail(
                  'Kitchen item processing bound exceeded; retry with narrower filters.',
                  503,
                  'KITCHEN_RESOURCE_LIMIT',
                );
              const sources = rawItem.sources;
              const original = sources.reduce((sum, source) => checkedAdd(sum, source.units), 0);
              if (original !== rawItem.quantity)
                throw fail(
                  'Fulfillment item source quantities do not reconcile.',
                  409,
                  'KITCHEN_DEMAND_INCONSISTENT',
                );
              const sourceRemainders = sources.map((source) => ({
                source,
                remaining: checkedSubtract(
                  source.units,
                  cancellationForSource(
                    source,
                    lines,
                    cancellations,
                    orderId,
                    fulfillment.deliveryDate,
                  ),
                ),
              }));
              const remaining = sourceRemainders.reduce(
                (sum, entry) => checkedAdd(sum, entry.remaining),
                0,
              );
              const sourceProducts = sourceRemainders.map(
                ({ source, remaining: sourceRemaining }) => {
                  const product = historicalProductForSource(
                    rawItem,
                    source,
                    lines,
                    fulfillment.deliveryDate,
                  );
                  const dietaryClassification = product.dietaryClassification;
                  if (
                    !['vegetarian', 'non_vegetarian', 'egg', 'unknown', 'vegan'].includes(
                      dietaryClassification,
                    )
                  )
                    throw fail(
                      'Historical dietary classification is invalid.',
                      409,
                      'KITCHEN_SNAPSHOT_INCONSISTENT',
                    );
                  return { source, sourceRemaining, product, dietaryClassification };
                },
              );
              const firstProduct = sourceProducts[0]?.product;
              if (!firstProduct)
                throw fail(
                  'Fulfillment has no source product snapshot.',
                  409,
                  'KITCHEN_SNAPSHOT_INCONSISTENT',
                );
              const productId = String(firstProduct.productId);
              const variantId = firstProduct.variantId;
              if (
                sourceProducts.some(
                  ({ product }) =>
                    String(product.productId) !== productId || product.variantId !== variantId,
                )
              )
                throw fail(
                  'Fulfillment product source identity is inconsistent.',
                  409,
                  'KITCHEN_SNAPSHOT_INCONSISTENT',
                );
              const matchesProductFilters =
                (!input.productId || productId === input.productId.toLowerCase()) &&
                (!input.variantId || variantId === input.variantId);
              if (!matchesProductFilters) continue;
              const committed =
                commitmentByItem.get(`${fulfillment.fulfillmentId}|${productId}|${variantId}`) ?? 0;
              const activeStatus = ACTIVE_FULFILLMENT_STATES.has(fulfillment.status);
              const deliveredStatus = fulfillment.status === 'delivered';
              const dispatchedStatus = fulfillment.status === 'out_for_delivery';
              const exceptionStatus = fulfillment.status === 'delivery_failed';
              const dietaryClasses = new Set(
                sourceProducts.map((row) => row.dietaryClassification),
              );
              if (committed > 0 && dietaryClasses.size !== 1)
                throw fail(
                  'Committed quantity cannot be reconciled to historical dietary sources.',
                  409,
                  'KITCHEN_CAPACITY_INCONSISTENT',
                );
              const active = activeStatus ? remaining : 0;
              const uncommitted = Math.max(0, active - committed);
              if (reportType === 'production') {
                for (const {
                  source,
                  sourceRemaining,
                  product,
                  dietaryClassification,
                } of sourceProducts) {
                  if (
                    input.dietaryClassification &&
                    dietaryClassification !== input.dietaryClassification
                  )
                    continue;
                  addGroup(allGroups, {
                    deliveryDate: fulfillment.deliveryDate,
                    slot: fulfillment.slot,
                    productId,
                    variantId,
                    dietaryClassification,
                    productName: product.productName,
                    variantName: product.variantName,
                    offerType: source.offerType,
                    originalQuantity: source.units,
                    originalAcceptedQuantity: source.units,
                    remainingDeliveryObligationQuantity: sourceRemaining,
                    committedProductionQuantity: 0,
                    remainingUncommittedProductionQuantity:
                      committed === 0 && activeStatus ? sourceRemaining : 0,
                    activeProductionQuantity: activeStatus ? sourceRemaining : 0,
                    completedHistoricalQuantity: deliveredStatus ? sourceRemaining : 0,
                    dispatchedQuantity: dispatchedStatus ? sourceRemaining : 0,
                    deliveryExceptionQuantity: exceptionStatus ? sourceRemaining : 0,
                    historicalCommittedQuantity: 0,
                  });
                }
                if (committed > 0) {
                  const product = sourceProducts[0].product;
                  if (
                    !input.dietaryClassification ||
                    sourceProducts[0].dietaryClassification === input.dietaryClassification
                  )
                    addGroup(allGroups, {
                      deliveryDate: fulfillment.deliveryDate,
                      slot: fulfillment.slot,
                      productId,
                      variantId,
                      dietaryClassification: sourceProducts[0].dietaryClassification,
                      productName: product.productName,
                      variantName: product.variantName,
                      dispatchedQuantity: 0,
                      committedProductionQuantity: committed,
                      remainingUncommittedProductionQuantity: uncommitted,
                      historicalCommittedQuantity: HISTORICAL_CLOSED_STATES.has(fulfillment.status)
                        ? committed
                        : 0,
                    });
                }
              }

              if (reportType === 'ingredients') {
                const compositions = sourceProducts.map(({ product }) =>
                  ingredientComposition(product),
                );
                const signatures = new Set(compositions.map(compositionKey));
                if (committed > 0 && signatures.size !== 1)
                  throw fail(
                    'Committed demand spans incompatible historical compositions within one fulfillment item.',
                    409,
                    'KITCHEN_CAPACITY_INCONSISTENT',
                  );
                for (let sourceIndex = 0; sourceIndex < sourceProducts.length; sourceIndex += 1) {
                  const { source, sourceRemaining, dietaryClassification } =
                    sourceProducts[sourceIndex];
                  if (
                    input.dietaryClassification &&
                    dietaryClassification !== input.dietaryClassification
                  )
                    continue;
                  for (const ingredient of compositions[sourceIndex]) {
                    processedIngredientContributions += 1;
                    if (processedIngredientContributions > MAX_INGREDIENT_CONTRIBUTIONS)
                      throw fail(
                        'Kitchen ingredient contribution bound exceeded; narrow the report filters.',
                        503,
                        'KITCHEN_RESOURCE_LIMIT',
                      );
                    const knownUnit = ingredientUnits.get(ingredient.ingredientId);
                    if (knownUnit && knownUnit !== ingredient.baseUnit)
                      throw fail(
                        'Historical ingredient identity has conflicting canonical units.',
                        409,
                        'KITCHEN_INGREDIENT_INCONSISTENT',
                      );
                    ingredientUnits.set(ingredient.ingredientId, ingredient.baseUnit);
                    if (input.ingredientId && ingredient.ingredientId !== input.ingredientId)
                      continue;
                    const originalUnits = checkedMultiply(
                      ingredient.quantityBaseUnits,
                      source.units,
                    );
                    const remainingUnits = checkedMultiply(
                      ingredient.quantityBaseUnits,
                      sourceRemaining,
                    );
                    const activeUnits = activeStatus ? remainingUnits : 0;
                    const completedUnits = deliveredStatus ? remainingUnits : 0;
                    const dispatchedUnits = dispatchedStatus ? remainingUnits : 0;
                    const exceptionUnits = exceptionStatus ? remainingUnits : 0;
                    const quantities = {
                      originalAcceptedBaseUnits: originalUnits,
                      remainingDeliveryObligationBaseUnits: remainingUnits,
                      activeProductionBaseUnits: activeUnits,
                      completedHistoricalBaseUnits: completedUnits,
                      dispatchedBaseUnits: dispatchedUnits,
                      deliveryExceptionBaseUnits: exceptionUnits,
                      ...(committed === 0 && activeStatus
                        ? { remainingUncommittedProductionBaseUnits: activeUnits }
                        : {}),
                    };
                    const sourceQuantities = {
                      originalAcceptedBaseUnits: originalUnits,
                      remainingDeliveryObligationBaseUnits: remainingUnits,
                      activeProductionBaseUnits: activeUnits,
                      completedHistoricalBaseUnits: completedUnits,
                      dispatchedBaseUnits: dispatchedUnits,
                      deliveryExceptionBaseUnits: exceptionUnits,
                    };
                    addIngredientGroup(allIngredientGroups, ingredient, {
                      deliveryDate: fulfillment.deliveryDate,
                      slot: fulfillment.slot,
                      offerType: source.offerType,
                      quantities,
                      sourceQuantities,
                    });
                  }
                }
                if (committed > 0) {
                  for (const ingredient of compositions[0]) {
                    processedIngredientContributions += 1;
                    if (processedIngredientContributions > MAX_INGREDIENT_CONTRIBUTIONS)
                      throw fail(
                        'Kitchen ingredient contribution bound exceeded; narrow the report filters.',
                        503,
                        'KITCHEN_RESOURCE_LIMIT',
                      );
                    const committedUnits = checkedMultiply(ingredient.quantityBaseUnits, committed);
                    const uncommittedUnits = checkedMultiply(
                      ingredient.quantityBaseUnits,
                      uncommitted,
                    );
                    const historicalCommittedUnits = HISTORICAL_CLOSED_STATES.has(
                      fulfillment.status,
                    )
                      ? committedUnits
                      : 0;
                    if (input.ingredientId && ingredient.ingredientId !== input.ingredientId)
                      continue;
                    if (
                      input.dietaryClassification &&
                      sourceProducts[0].dietaryClassification !== input.dietaryClassification
                    )
                      continue;
                    addIngredientGroup(allIngredientGroups, ingredient, {
                      deliveryDate: fulfillment.deliveryDate,
                      slot: fulfillment.slot,
                      quantities: {
                        committedProductionBaseUnits: committedUnits,
                        remainingUncommittedProductionBaseUnits: uncommittedUnits,
                        historicalCommittedBaseUnits: historicalCommittedUnits,
                      },
                    });
                  }
                }
              }
            }
          }
        }
        if (allGroups.size > MAX_GROUPS || allIngredientGroups.size > MAX_INGREDIENT_GROUPS)
          throw fail(
            'Kitchen aggregate group bound exceeded; retry with narrower filters.',
            503,
            'KITCHEN_RESOURCE_LIMIT',
          );
      };
      for await (const row of cursor) {
        batch.push(row);
        if (batch.length >= BATCH_SIZE) {
          await processBatch(batch);
          batch = [];
        }
      }
      await processBatch(batch);
      return reportType === 'production'
        ? sortGroups(allGroups)
        : sortIngredientGroups(allIngredientGroups);
    });
    const keyForGroup = reportType === 'production' ? groupKey : ingredientGroupKey;
    const start = after ? groups.findIndex((row) => keyForGroup(row) === after) + 1 : 0;
    if (after && start === 0)
      throw fail(
        'Kitchen production cursor no longer identifies a result group.',
        400,
        'INVALID_KITCHEN_CURSOR',
      );
    const page = groups.slice(start, start + input.limit);
    const hasMore = start + page.length < groups.length;
    const response = {
      reportType,
      deliveryFrom: range.from,
      deliveryTo: range.to,
      dateBasis: 'Asia/Kolkata business delivery date',
      consistency: 'single MongoDB snapshot transaction',
      operationalClassifications: {
        activeProduction: 'scheduled, preparing, prepared, packed',
        dispatched: 'out_for_delivery; production is complete but customer delivery is not',
        completedHistorical: 'delivered only',
        deliveryException: 'delivery_failed; not a request to produce replacement food',
        historicalCommitment:
          'cancelled or closed_unfulfilled committed quantity retained for history',
        excluded:
          'planned, voided, unpaid, failed-payment, expired, failed, COD and unaccepted purchases',
      },
      filters: {
        slot: filters.slot,
        dietaryClassification: filters.dietaryClassification,
        productId: filters.productId,
        variantId: filters.variantId,
      },
      groups: page,
      pagination: {
        limit: input.limit,
        hasMore,
        nextCursor: hasMore ? cursorEncode(keyForGroup(page.at(-1)), filters) : null,
      },
      resourceBounds: {
        maximumFulfillments: MAX_FULFILLMENTS,
        maximumItems: MAX_ITEMS,
        maximumGroups: reportType === 'production' ? MAX_GROUPS : MAX_INGREDIENT_GROUPS,
        ...(reportType === 'ingredients'
          ? { maximumIngredientContributions: MAX_INGREDIENT_CONTRIBUTIONS }
          : {}),
      },
    };
    if (reportType === 'production')
      response.quantities = {
        originalAcceptedDemand:
          'Immutable accepted fulfillment source quantities for eligible captured online purchases.',
        remainingDeliveryObligations:
          'Original source demand less confirmed source-attributed cancellations.',
        committedProduction:
          'Durable per-fulfillment source commitment quantities from CapacityAllocation.',
        remainingUncommittedProduction:
          'Active remaining obligation less commitment, floored at zero; measures overlap other production fields.',
      };
    else {
      response.units = {
        canonical: { mg: 'mass', uL: 'volume', each: 'count' },
        display:
          'Exact decimal strings converted from canonical integer units; never used for arithmetic.',
      };
      response.quantities = {
        originalAcceptedBaseUnits:
          'Ingredient composition multiplied by original accepted source units.',
        remainingDeliveryObligationBaseUnits:
          'Composition multiplied by remaining source-attributed obligation.',
        committedProductionBaseUnits:
          'Composition multiplied by durable committed product units; commitment is not proof of procurement or consumption.',
        remainingUncommittedProductionBaseUnits:
          'Composition multiplied by active remaining units minus commitment, floored at zero.',
        activeProductionBaseUnits:
          'Composition multiplied by remaining units in scheduled, preparing, prepared, or packed fulfillments.',
        completedHistoricalBaseUnits: 'Delivered work only.',
        dispatchedBaseUnits: 'Out for Delivery work; not counted as customer-completed delivery.',
        deliveryExceptionBaseUnits:
          'Delivery Failed work; not a request to produce replacement food.',
        historicalCommittedBaseUnits:
          'Committed ingredient requirements retained after cancellation or closure.',
        overlap: 'These measures describe different states and are not additive totals.',
      };
      response.ingredientLabelSelection =
        'ingredientName is the lexicographically smallest nonempty historical snapshot name; all distinct historical names are returned.';
      response.filters.ingredientId = filters.ingredientId;
    }
    return response;
  }

  return {
    production: (input) => runReport(input, 'production'),
    ingredients: (input) => runReport(input, 'ingredients'),
  };
}
