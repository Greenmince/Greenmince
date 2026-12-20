import mongoose from 'mongoose';
import {
  FULFILLMENT_BSON_MAX_BYTES,
  MAX_ORDER_LINES,
  MAX_ORDER_FULFILLMENTS,
  MAX_FULFILLMENT_ITEMS,
  MAX_FULFILLMENT_SOURCES,
} from '../../constants/order.constants.js';
import PurchaseSnapshotBucket, {
  MAX_SNAPSHOT_BUCKETS,
  MAX_SNAPSHOT_PRODUCTS,
  PRODUCTS_PER_BUCKET,
  snapshotRefPattern,
} from '../../models/PurchaseSnapshotBucket.js';
import { digestCartValue } from '../../utils/cart/cartSelection.js';
import { AppError } from '../../utils/AppError.js';
import { authorizeLifecycleWrite } from './lifecyclePersistence.js';
import { allocateWeeklyPackage, checkedAdd, checkedMultiply } from './orderCalculations.js';

const inconsistent = () =>
  new AppError(
    'The immutable purchase composition cannot be reconciled.',
    409,
    'PURCHASE_SNAPSHOT_INCONSISTENT',
  );
const productDigest = (orderId, compositionKey) => digestCartValue({ orderId, compositionKey });
const persistedDescriptiveFields = [
  'productName',
  'variantName',
  'sellingAmount',
  'sellingUnit',
  'sellingBaseQuantity',
  'sellingBaseUnit',
  'compositionRevision',
];
const expandedDescriptiveFields = [...persistedDescriptiveFields, 'dietaryClassification'];
const sourceKey = (lineId, componentId, date, slot) =>
  [lineId, componentId ?? '', date, slot].join(':');

function mapProducts(lines, transform) {
  if (!Array.isArray(lines) || !lines.length || lines.length > MAX_ORDER_LINES)
    throw inconsistent();
  return lines.map((line) => {
    // Customer detail starts from a hydrated Order document. Mongoose line
    // subdocuments expose schema fields through getters, which object spread
    // does not copy. Normalize before any snapshot transform spreads a line.
    if (typeof line?.toObject === 'function') line = line.toObject();
    if (
      (line.type === 'weekly' && line.selections?.length !== 5) ||
      (line.type === 'combo' && (!line.components?.length || line.components.length > 20))
    )
      throw inconsistent();
    const apply = (row, date, slot, units) =>
      transform(row, sourceKey(line.lineId, row.componentId, date, slot), units, line.type, date);
    if (line.type === 'daily') return apply(line, line.deliveryDate, line.slot, line.quantity);
    if (line.type === 'weekly')
      return {
        ...line,
        selections: line.selections.map((row) =>
          apply(row, row.deliveryDate, row.slot, checkedMultiply(line.quantity, row.unitsPerOffer)),
        ),
      };
    if (line.type !== 'combo') throw inconsistent();
    return {
      ...line,
      components: line.components.map((row) =>
        apply(
          row,
          line.deliveryDate,
          line.slot,
          checkedMultiply(line.quantity, row.quantityPerOffer),
        ),
      ),
    };
  });
}

function sourceBinding(bindings, group, item) {
  let binding;
  let units = 0;
  for (const source of item.sources) {
    const key = sourceKey(source.lineId, source.componentId, group.deliveryDate, group.slot);
    const current = bindings.get(key);
    if (
      !current ||
      current.type !== source.offerType ||
      current.units !== source.units ||
      (binding && current.ref !== binding.ref)
    )
      throw inconsistent();
    bindings.delete(key);
    binding = current;
    units = checkedAdd(units, source.units);
  }
  if (
    !binding ||
    units !== item.quantity ||
    String(binding.product.productId) !== String(item.productId) ||
    binding.product.variantId !== item.variantId ||
    binding.compositionKey !== item.compositionKey
  )
    throw inconsistent();
  return binding;
}

function operationalIngredients(product, quantity) {
  return product.ingredients.map(({ ingredientId, name, baseUnit, quantityBaseUnits }) => ({
    ingredientId,
    name,
    baseUnit,
    quantityBaseUnitsPerSellingUnit: quantityBaseUnits,
    totalQuantityBaseUnits: checkedMultiply(quantityBaseUnits, quantity),
  }));
}

export function assertPurchaseItemSnapshotMatchesProduct(product, item) {
  if (
    persistedDescriptiveFields.some((field) => product[field] !== item[field]) ||
    digestCartValue(operationalIngredients(product, item.quantity)) !==
      digestCartValue(item.ingredients)
  )
    throw inconsistent();
}

// Keep commercial prices and operational source quantities in their original documents.
async function storePurchaseSnapshots(session, order, groups) {
  const byDigest = new Map();
  const products = [];
  const bindings = new Map();
  const lines = mapProducts(order.termsSnapshot.lines, (row, key, units, type) => {
    const { product, ...rest } = row;
    if (!product || row.productRef || bindings.has(key)) throw inconsistent();
    const compositionKey = digestCartValue(product);
    const digest = productDigest(order.orderId, compositionKey);
    let ref = byDigest.get(digest);
    if (!ref) {
      if (products.length >= MAX_SNAPSHOT_PRODUCTS) throw inconsistent();
      ref = Math.floor(products.length / PRODUCTS_PER_BUCKET) + '.' + digest;
      byDigest.set(digest, ref);
      products.push(product);
    }
    bindings.set(key, { ref, product, units, type, compositionKey });
    return { ...rest, productRef: ref };
  });
  const fulfillments = groups.map((group) => ({
    ...group,
    compositionVersion: 2,
    items: group.items.map((item) => {
      const { product, ref } = sourceBinding(bindings, group, item);
      assertPurchaseItemSnapshotMatchesProduct(product, item);
      const { productId, variantId, quantity, sources, compositionKey } = item;
      return { productId, variantId, quantity, sources, compositionKey, productRef: ref };
    }),
  }));
  if (bindings.size) throw inconsistent();
  for (let start = 0; start < products.length; start += PRODUCTS_PER_BUCKET) {
    const doc = new PurchaseSnapshotBucket({
      orderId: order.orderId,
      customerId: order.customerId,
      bucket: start / PRODUCTS_PER_BUCKET,
      products: products.slice(start, start + PRODUCTS_PER_BUCKET),
    });
    authorizeLifecycleWrite(doc, {
      model: 'PurchaseSnapshotBucket',
      operation: 'purchase_creation',
      session,
    });
    await doc.save({ session });
  }
  return {
    order: { ...order, termsSnapshot: { ...order.termsSnapshot, lines, compositionVersion: 2 } },
    fulfillments,
  };
}

// The parent, immutable buckets and every physical group are one purchase write.
export async function persistPurchaseDocuments(
  session,
  orderData,
  groupData,
  { OrderModel, FulfillmentModel, afterWrite },
) {
  if (
    !groupData.length ||
    groupData.length > MAX_ORDER_FULFILLMENTS ||
    groupData.some(
      (group) =>
        !group.items.length ||
        group.items.length > MAX_FULFILLMENT_ITEMS ||
        group.items.reduce((count, item) => count + item.sources.length, 0) >
          MAX_FULFILLMENT_SOURCES,
    )
  )
    throw inconsistent();
  if (
    groupData.some(
      (group) =>
        group.orderId !== orderData.orderId ||
        String(group.customerId) !== String(orderData.customerId),
    )
  )
    throw inconsistent();
  const stored = await storePurchaseSnapshots(session, orderData, groupData);
  if (afterWrite) await afterWrite('after_purchase_snapshots');
  const order = new OrderModel(stored.order);
  authorizeLifecycleWrite(order, { model: 'Order', operation: 'purchase_creation', session });
  await order.save({ session });
  if (afterWrite) await afterWrite('after_order_insert');
  const fulfillments = [];
  for (const { sources: _sources, ...row } of stored.fulfillments) {
    const group = new FulfillmentModel(row);
    authorizeLifecycleWrite(group, {
      model: 'Fulfillment',
      operation: 'purchase_creation',
      session,
    });
    await group.save({ session });
    fulfillments.push(group);
  }
  if (afterWrite) await afterWrite('after_fulfillment_persistence');
  return { order, fulfillments };
}

async function loadProducts(orderId, customerId, session, requested, suppliedBuckets) {
  const filter = { orderId, customerId };
  if (requested) filter.bucket = { $in: requested };
  const buckets = suppliedBuckets
    ? suppliedBuckets
        .filter(
          (bucket) =>
            bucket.orderId === orderId && String(bucket.customerId) === String(customerId),
        )
        .filter((bucket) => !requested || requested.includes(bucket.bucket))
        .sort((left, right) => left.bucket - right.bucket)
    : await PurchaseSnapshotBucket.find(filter)
        .sort({ bucket: 1 })
        .limit(MAX_SNAPSHOT_BUCKETS + 1)
        .session(session ?? null)
        .lean();
  if (!buckets.length || buckets.length > MAX_SNAPSHOT_BUCKETS) throw inconsistent();
  const products = new Map();
  for (const [position, bucket] of buckets.entries()) {
    const index = bucket.bucket;
    if (
      index !== (requested?.[position] ?? position) ||
      !bucket.products.length ||
      bucket.products.length > PRODUCTS_PER_BUCKET
    )
      throw inconsistent();
    for (const product of bucket.products) {
      const compositionKey = digestCartValue(product);
      const ref = index + '.' + productDigest(orderId, compositionKey);
      if (products.has(ref)) throw inconsistent();
      products.set(ref, { product, compositionKey });
    }
  }
  return products;
}

function expandItem(item, product) {
  if (
    !product ||
    String(product.productId) !== String(item.productId) ||
    product.variantId !== item.variantId
  )
    throw inconsistent();
  const { productRef, ...rest } = item;
  const details = Object.fromEntries(
    expandedDescriptiveFields.map((field) => [field, product[field]]),
  );
  return { ...rest, ...details, ingredients: operationalIngredients(product, item.quantity) };
}

function customerProductSnapshot(product) {
  if (
    !product ||
    typeof product.productName !== 'string' ||
    typeof product.variantName !== 'string' ||
    typeof product.sellingAmount !== 'string' ||
    typeof product.sellingUnit !== 'string' ||
    !Array.isArray(product.allergens)
  )
    throw inconsistent();
  return {
    productName: product.productName,
    variantName: product.variantName,
    sellingAmount: product.sellingAmount,
    sellingUnit: product.sellingUnit,
    dietaryClassification: product.dietaryClassification,
    allergenStatus: product.allergenStatus,
    allergens: [...product.allergens],
  };
}

export function customerPurchaseLineView(
  line,
  { cancelledQuantity = 0, remainingByDate = [], weeklyAllocations } = {},
) {
  if (
    !line ||
    !line.lineId ||
    !['daily', 'weekly', 'combo'].includes(line.type) ||
    !Number.isSafeInteger(line.quantity) ||
    !Number.isSafeInteger(cancelledQuantity) ||
    cancelledQuantity < 0 ||
    cancelledQuantity > line.quantity ||
    !Number.isSafeInteger(line.unitPricePaise) ||
    !Number.isSafeInteger(line.lineTotalPaise)
  )
    throw inconsistent();

  const common = {
    lineId: line.lineId,
    type: line.type,
    displayName: line.displayName,
    originalQuantity: line.quantity,
    cancelledQuantity,
    remainingQuantity: line.quantity - cancelledQuantity,
    unitPricePaise: line.unitPricePaise,
    lineTotalPaise: line.lineTotalPaise,
  };
  if (line.type === 'daily') {
    return {
      ...common,
      deliveryDate: line.deliveryDate,
      slot: line.slot,
      product: customerProductSnapshot(line.product),
    };
  }
  if (line.type === 'weekly') {
    const selections = line.selections?.map((selection) => ({
      deliveryDate: selection.deliveryDate,
      slot: selection.slot,
      unitsPerOffer: selection.unitsPerOffer,
      product: customerProductSnapshot(selection.product),
    }));
    if (!selections || selections.length !== 5) throw inconsistent();
    const allocationSource =
      line.weeklyDailyAllocations?.length === 5
        ? line.weeklyDailyAllocations
        : weeklyAllocations?.length === 5
          ? weeklyAllocations
          : allocateWeeklyPackage(
              line.unitPricePaise,
              selections.map((selection) => selection.deliveryDate),
              line.quantity,
            );
    const allocations = allocationSource.map(
      ({ deliveryDate, unitMerchandisePaise, merchandisePaise }) => ({
        deliveryDate,
        unitMerchandisePaise,
        merchandisePaise,
      }),
    );
    if (
      allocations.length !== 5 ||
      allocations.reduce((sum, item) => checkedAdd(sum, item.merchandisePaise), 0) !==
        line.lineTotalPaise ||
      selections.some(
        (selection, index) => selection.deliveryDate !== allocations[index].deliveryDate,
      )
    )
      throw inconsistent();
    return {
      ...common,
      deliveryWeek: line.deliveryWeek,
      mealPeriod: line.mealPeriod,
      selections,
      dailyAllocations: allocations,
      remainingByDate: remainingByDate.map(({ deliveryDate, quantity }) => ({
        deliveryDate,
        quantity,
      })),
    };
  }
  if (!line.components?.length || line.components.length > 20) throw inconsistent();
  return {
    ...common,
    deliveryDate: line.deliveryDate,
    slot: line.slot,
    components: line.components.map((component) => ({
      quantityPerOffer: component.quantityPerOffer,
      product: customerProductSnapshot(component.product),
    })),
  };
}

export function resolveEffectiveDeliveryDetails(group) {
  return Object.fromEntries(
    ['recipientName', 'recipientMobile', 'landmark', 'deliveryInstructions'].map((field) => [
      field,
      group.effectiveDeliveryDetails?.[field] ?? group.address[field] ?? '',
    ]),
  );
}

export async function fulfillmentOperationView(group, session) {
  if (!group) return group;
  const effectiveDeliveryDetails = resolveEffectiveDeliveryDetails(group);
  if (group.compositionVersion === undefined) {
    if (group.items.some((item) => item.productRef)) throw inconsistent();
    return { ...group, effectiveDeliveryDetails };
  }
  if (group.compositionVersion !== 2) throw inconsistent();
  if (group.items.some((item) => !snapshotRefPattern.test(item.productRef))) throw inconsistent();
  const requested = [
    ...new Set(group.items.map((item) => Number(item.productRef.split('.')[0]))),
  ].sort((a, b) => a - b);
  const products = await loadProducts(group.orderId, group.customerId, session, requested);
  const { compositionVersion, items, ...rest } = group;
  const expanded = [];
  let bytes = mongoose.mongo.BSON.calculateObjectSize({ ...rest, items: [] });
  let summaryOnly = false;
  for (const item of items) {
    const { product, compositionKey } = products.get(item.productRef) ?? {};
    if (
      !product ||
      compositionKey !== item.compositionKey ||
      String(product.productId) !== String(item.productId) ||
      product.variantId !== item.variantId
    )
      throw inconsistent();
    if (summaryOnly) continue;
    const detail = expandItem(item, product);
    // Type byte, array index cstring and embedded document.
    bytes += 2 + String(expanded.length).length + mongoose.mongo.BSON.calculateObjectSize(detail);
    if (bytes > FULFILLMENT_BSON_MAX_BYTES) summaryOnly = true;
    else expanded.push(detail);
  }
  if (summaryOnly)
    return {
      ...rest,
      effectiveDeliveryDetails,
      itemDetails: 'summary',
      items: items.map(({ productId, variantId, quantity, sources, compositionKey }) => ({
        productId,
        variantId,
        quantity,
        sources,
        compositionKey,
      })),
    };
  return { ...rest, items: expanded, effectiveDeliveryDetails };
}

// Internal reporting and integrity checks share the owned, indexed read. No catalog lookup.
export async function expandPurchaseSnapshots(
  order,
  groups,
  session,
  { materialize = true, snapshotBuckets, allowPartialFulfillments = false, deliveryDateRange } = {},
) {
  if (
    groups.some(
      (group) =>
        group.orderId !== order.orderId ||
        String(group.customerId) !== String(order.customerId) ||
        group.compositionVersion !== order.termsSnapshot.compositionVersion,
    )
  )
    throw inconsistent();
  if (
    allowPartialFulfillments &&
    (!deliveryDateRange?.from ||
      !deliveryDateRange?.to ||
      deliveryDateRange.from > deliveryDateRange.to)
  )
    throw inconsistent();
  if (order.termsSnapshot.compositionVersion === undefined) {
    mapProducts(order.termsSnapshot.lines, (row) => {
      if (!row.product || row.productRef) throw inconsistent();
      return row;
    });
    if (groups.some((group) => group.items.some((item) => item.productRef))) throw inconsistent();
    return { lines: order.termsSnapshot.lines, fulfillments: groups };
  }
  if (order.termsSnapshot.compositionVersion !== 2) throw inconsistent();
  const products = await loadProducts(
    order.orderId,
    order.customerId,
    session,
    undefined,
    snapshotBuckets,
  );
  const bindings = new Map();
  const used = new Set();
  const lines = mapProducts(order.termsSnapshot.lines, (row, key, units, type, deliveryDate) => {
    const { productRef: ref, ...rest } = row;
    const { product, compositionKey } = products.get(ref) ?? {};
    if (!product || row.product || bindings.has(key)) throw inconsistent();
    bindings.set(key, { ref, product, units, type, compositionKey, deliveryDate });
    used.add(ref);
    return materialize ? { ...rest, product } : row;
  });
  const fulfillments = groups.map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const { product, ref } = sourceBinding(bindings, group, item);
      if (ref !== item.productRef) throw inconsistent();
      return materialize ? expandItem(item, product) : item;
    }),
  }));
  const unfulfilledInRange =
    allowPartialFulfillments &&
    [...bindings.values()].some(
      ({ deliveryDate }) =>
        deliveryDate >= deliveryDateRange.from && deliveryDate <= deliveryDateRange.to,
    );
  if (
    used.size !== products.size ||
    unfulfilledInRange ||
    (!allowPartialFulfillments && bindings.size)
  )
    throw inconsistent();
  return { lines, fulfillments };
}
