import { digestCartValue } from '../../utils/cart/cartSelection.js';
import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  MAX_FULFILLMENT_ITEMS,
  MAX_FULFILLMENT_SOURCES,
  MAX_ORDER_FULFILLMENTS,
  MAX_ORDER_LINES,
} from '../../constants/order.constants.js';
import { CANONICAL_UNIT_BY_DIMENSION } from '../../constants/catalog.constants.js';
import { addBusinessDays, getBusinessWeekday } from '../../utils/scheduling/businessTime.js';
import {
  allocateWeeklyPackage,
  calculateOrderFinancials,
  checkedAdd,
  checkedMultiply,
  comparePhysicalGroup,
} from './orderCalculations.js';

const SLOT_WINDOW = Object.freeze({
  morning: { startLocal: '07:00', endLocal: '09:00', timeZone: 'Asia/Kolkata' },
  noon: { startLocal: '12:00', endLocal: '14:00', timeZone: 'Asia/Kolkata' },
  evening: { startLocal: '16:30', endLocal: '18:30', timeZone: 'Asia/Kolkata' },
});
function deterministicUuid(value) {
  const bytes = createHash('sha256').update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const objectId = (value, field) => {
  if (!mongoose.isValidObjectId(value))
    throw new TypeError(`${field} must be a valid object identity.`);
  return new mongoose.Types.ObjectId(value);
};
const uuid = (value, field) => {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/iu.test(value))
    throw new TypeError(`${field} must be a UUID.`);
  return value;
};
const positive = (value, field) => {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new TypeError(`${field} must be a positive safe integer.`);
  return value;
};

function productSnapshot(value) {
  const productId = objectId(value.productId ?? value._id, 'productId');
  const variantId = uuid(value.variantId, 'variantId');
  if (!Array.isArray(value.ingredients) || value.ingredients.length > 50)
    throw new TypeError('Ingredient snapshot is missing or exceeds its supported bound.');
  const ingredients = value.ingredients
    .map((ingredient) => {
      const ingredientId = objectId(ingredient.ingredientId ?? ingredient._id, 'ingredientId');
      const baseUnit = ingredient.baseUnit ?? CANONICAL_UNIT_BY_DIMENSION[ingredient.dimension];
      if (!['mg', 'uL', 'each'].includes(baseUnit))
        throw new TypeError('Ingredient snapshot must use its canonical base unit.');
      return {
        ingredientId,
        name: String(ingredient.name),
        baseUnit,
        quantityBaseUnits: positive(ingredient.quantityBaseUnits, 'quantityBaseUnits'),
      };
    })
    .sort((left, right) => String(left.ingredientId).localeCompare(String(right.ingredientId)));
  if (new Set(ingredients.map((item) => String(item.ingredientId))).size !== ingredients.length)
    throw new TypeError('Ingredient identities must be unique within a product snapshot.');
  return {
    productId,
    variantId,
    productName: String(value.productName ?? value.name),
    variantName: String(value.variantName),
    sellingAmount: String(value.sellingAmount ?? value.quantity?.amount),
    sellingUnit: value.sellingUnit ?? value.quantity?.unit,
    sellingBaseQuantity: positive(
      value.sellingBaseQuantity ?? value.quantity?.baseQuantity,
      'sellingBaseQuantity',
    ),
    sellingBaseUnit: value.sellingBaseUnit ?? value.quantity?.baseUnit,
    dietaryClassification: value.dietaryClassification ?? 'unknown',
    allergenStatus: value.allergenStatus ?? 'unknown',
    allergens: [...(value.allergens ?? [])].map(String).sort(),
    compositionRevision: String(
      value.compositionRevision ?? value.materialRevision ?? value.revision,
    ),
    ingredients,
  };
}

function productionSlots(lines) {
  const slots = [];
  for (const line of lines) {
    if (line.type === 'daily') {
      slots.push({
        line,
        deliveryDate: line.deliveryDate,
        slot: line.slot,
        product: line.product,
        units: line.quantity,
      });
    } else if (line.type === 'weekly') {
      for (const selection of line.selections)
        slots.push({
          line,
          deliveryDate: selection.deliveryDate,
          slot: selection.slot,
          product: selection.product,
          units: checkedMultiply(selection.unitsPerOffer, line.quantity),
        });
    } else {
      for (const component of line.components)
        slots.push({
          line,
          deliveryDate: line.deliveryDate,
          slot: line.slot,
          componentId: component.componentId,
          product: component.product,
          units: checkedMultiply(component.quantityPerOffer, line.quantity),
        });
    }
  }
  return slots;
}

export function expandProductionDemand(lines) {
  const variants = new Map();
  const ingredients = new Map();
  for (const slot of productionSlots(lines)) {
    const productId = String(slot.product.productId);
    const variantId = slot.product.variantId;
    const key = `${productId}:${variantId}:${slot.deliveryDate}`;
    const current = variants.get(key) ?? {
      productId,
      variantId,
      deliveryDate: slot.deliveryDate,
      quantity: 0,
    };
    current.quantity = checkedAdd(current.quantity, slot.units);
    variants.set(key, current);
    for (const ingredient of slot.product.ingredients) {
      const ingredientKey = `${ingredient.ingredientId}:${ingredient.baseUnit}:${slot.deliveryDate}`;
      const required = checkedMultiply(ingredient.quantityBaseUnits, slot.units);
      const demand = ingredients.get(ingredientKey) ?? {
        ingredientId: String(ingredient.ingredientId),
        name: ingredient.name,
        baseUnit: ingredient.baseUnit,
        deliveryDate: slot.deliveryDate,
        quantityBaseUnits: 0,
        sources: [],
      };
      demand.quantityBaseUnits = checkedAdd(demand.quantityBaseUnits, required);
      demand.sources.push({
        lineId: slot.line.lineId,
        ...(slot.componentId ? { componentId: slot.componentId } : {}),
        productId,
        variantId,
        sellingUnits: slot.units,
        quantityBaseUnits: required,
      });
      ingredients.set(ingredientKey, demand);
    }
  }
  return {
    variantDemand: [...variants.values()].sort((a, b) =>
      `${a.deliveryDate}:${a.productId}:${a.variantId}`.localeCompare(
        `${b.deliveryDate}:${b.productId}:${b.variantId}`,
      ),
    ),
    ingredientDemand: [...ingredients.values()].sort((a, b) =>
      `${a.deliveryDate}:${a.ingredientId}:${a.baseUnit}`.localeCompare(
        `${b.deliveryDate}:${b.ingredientId}:${b.baseUnit}`,
      ),
    ),
  };
}

export function capacitySourcesForFulfillments(fulfillments) {
  if (!Array.isArray(fulfillments)) throw new TypeError('Fulfillments must be an array.');
  const sources = new Map();
  for (const fulfillment of fulfillments) {
    if (!uuid(fulfillment.fulfillmentId, 'fulfillmentId'))
      throw new TypeError('Fulfillment identity is invalid.');
    for (const item of fulfillment.items ?? []) {
      const source = {
        productId: String(item.productId),
        variantId: item.variantId,
        deliveryDate: fulfillment.deliveryDate,
        fulfillmentId: fulfillment.fulfillmentId,
        quantity: positive(item.quantity, 'fulfillment quantity'),
      };
      const key = `${source.productId}:${source.variantId}:${source.deliveryDate}:${source.fulfillmentId}`;
      const prior = sources.get(key);
      const quantity = checkedAdd(prior?.quantity ?? 0, source.quantity);
      sources.set(key, { ...source, quantity });
    }
  }
  return [...sources.values()].sort((left, right) =>
    `${left.deliveryDate}:${left.productId}:${left.variantId}:${left.fulfillmentId}`.localeCompare(
      `${right.deliveryDate}:${right.productId}:${right.variantId}:${right.fulfillmentId}`,
    ),
  );
}

function normalizeCommercialLines(inputLines) {
  if (!Array.isArray(inputLines) || inputLines.length < 1 || inputLines.length > MAX_ORDER_LINES)
    throw new TypeError('Order lines are outside the supported bound.');
  const ids = new Set();
  const normalized = inputLines.map((input) => {
    const lineId = uuid(input.lineId, 'lineId');
    if (ids.has(lineId)) throw new TypeError('Cart line identities must be unique.');
    ids.add(lineId);
    const quantity = positive(input.quantity, 'quantity');
    if (quantity > 100) throw new TypeError('Order line quantity exceeds the supported maximum.');
    const common = {
      lineId,
      type: input.type,
      sourceId: String(input.sourceId),
      sourceRevision: String(input.sourceRevision),
      quantity,
      unitPricePaise: positive(input.unitPricePaise, 'unitPricePaise'),
      lineTotalPaise: checkedMultiply(input.unitPricePaise, quantity),
      displayName: String(input.displayName),
    };
    if (input.type === 'daily') {
      return {
        ...common,
        deliveryDate: input.deliveryDate,
        slot: input.slot,
        product: productSnapshot(input.product),
        selections: [],
        components: [],
        weeklyDailyAllocations: [],
      };
    }
    if (input.type === 'weekly') {
      if (quantity > 10 || !Array.isArray(input.selections) || input.selections.length !== 5)
        throw new TypeError('Weekly order must contain five dates and at most ten packages.');
      const monday = input.deliveryWeek;
      if (getBusinessWeekday(monday) !== 1)
        throw new TypeError('Weekly package must begin on Monday.');
      const expected = Array.from({ length: 5 }, (_, index) => addBusinessDays(monday, index));
      const selections = input.selections
        .map((item) => ({
          deliveryDate: item.deliveryDate,
          slot: item.slot,
          unitsPerOffer: positive(item.unitsPerOffer, 'unitsPerOffer'),
          product: productSnapshot(item.product),
        }))
        .sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate));
      if (selections.some((item, index) => item.deliveryDate !== expected[index]))
        throw new TypeError(
          'Weekly package must preserve its exact Monday-to-Friday configuration.',
        );
      const allocations = allocateWeeklyPackage(common.unitPricePaise, expected, quantity);
      return {
        ...common,
        deliveryWeek: monday,
        mealPeriod: input.mealPeriod,
        selections,
        components: [],
        weeklyDailyAllocations: allocations.map(({ deliveryDate, merchandisePaise }) => ({
          deliveryDate,
          merchandisePaise,
        })),
      };
    }
    if (input.type === 'combo') {
      if (
        quantity > 10 ||
        !Array.isArray(input.components) ||
        input.components.length < 1 ||
        input.components.length > 20
      )
        throw new TypeError('Combo quantity or component count is outside the supported limit.');
      const components = input.components.map((component, index) => ({
        componentId: component.componentId
          ? uuid(component.componentId, 'componentId')
          : deterministicUuid(
              `${input.sourceId}:${index}:${component.product.productId}:${component.product.variantId}`,
            ),
        quantityPerOffer: positive(component.quantityPerOffer, 'quantityPerOffer'),
        product: productSnapshot(component.product),
      }));
      if (new Set(components.map((component) => component.componentId)).size !== components.length)
        throw new TypeError('Combo component identities must be unique.');
      return {
        ...common,
        deliveryDate: input.deliveryDate,
        slot: input.slot,
        product: undefined,
        selections: [],
        components,
        weeklyDailyAllocations: [],
      };
    }
    throw new TypeError('Unsupported commercial line type.');
  });
  const weeklyQuantity = new Map();
  const comboQuantity = new Map();
  for (const line of normalized) {
    if (line.type === 'weekly') {
      const key = `${line.mealPeriod}:${line.deliveryWeek}`;
      weeklyQuantity.set(key, (weeklyQuantity.get(key) ?? 0) + line.quantity);
      if (weeklyQuantity.get(key) > 10)
        throw new TypeError('Weekly packages exceed the approved meal-period and week maximum.');
    }
    if (line.type === 'combo') {
      const key = `${line.sourceId}:${line.deliveryDate}`;
      comboQuantity.set(key, (comboQuantity.get(key) ?? 0) + line.quantity);
      if (comboQuantity.get(key) > 10)
        throw new TypeError('Combo quantity exceeds the approved per-date maximum.');
    }
  }
  return normalized;
}

function makeGroups(lines, address, identitySeed) {
  const addressKey = uuid(address.addressId, 'addressId');
  const groups = new Map();
  const sources = productionSlots(lines);
  for (const source of sources) {
    const key = `${source.deliveryDate}:${source.slot}:${addressKey}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        fulfillmentId: identitySeed ? deterministicUuid(`${identitySeed}:${key}`) : randomUUID(),
        key,
        addressKey,
        deliveryDate: source.deliveryDate,
        slot: source.slot,
        items: new Map(),
        sources: [],
        sourceCount: 0,
        commercialLineIds: new Set(),
      };
      groups.set(key, group);
    }
    const product = source.product;
    const compositionKey = digestCartValue(product);
    let item = group.items.get(compositionKey);
    if (!item) {
      item = {
        productId: product.productId,
        variantId: product.variantId,
        productName: product.productName,
        variantName: product.variantName,
        sellingAmount: product.sellingAmount,
        sellingUnit: product.sellingUnit,
        sellingBaseQuantity: product.sellingBaseQuantity,
        sellingBaseUnit: product.sellingBaseUnit,
        compositionRevision: product.compositionRevision,
        compositionKey,
        quantity: 0,
        ingredients: product.ingredients.map((ingredient) => ({
          ingredientId: ingredient.ingredientId,
          name: ingredient.name,
          baseUnit: ingredient.baseUnit,
          quantityBaseUnitsPerSellingUnit: ingredient.quantityBaseUnits,
          totalQuantityBaseUnits: 0,
        })),
        sources: [],
      };
      group.items.set(compositionKey, item);
    }
    item.quantity = checkedAdd(item.quantity, source.units);
    for (const ingredient of item.ingredients)
      ingredient.totalQuantityBaseUnits = checkedAdd(
        ingredient.totalQuantityBaseUnits,
        checkedMultiply(ingredient.quantityBaseUnitsPerSellingUnit, source.units),
      );
    item.sources.push({
      lineId: source.line.lineId,
      ...(source.componentId ? { componentId: source.componentId } : {}),
      offerType: source.line.type,
      units: source.units,
    });
    group.sourceCount += 1;
    group.sources.push({ lineId: source.line.lineId, units: source.units });
    group.commercialLineIds.add(source.line.lineId);
    if (group.sourceCount > MAX_FULFILLMENT_SOURCES || group.items.size > MAX_FULFILLMENT_ITEMS)
      throw new TypeError('Fulfillment operational snapshot exceeds a supported array bound.');
  }
  const ordered = [...groups.values()].sort(comparePhysicalGroup);
  if (ordered.length > MAX_ORDER_FULFILLMENTS)
    throw new TypeError('Order has too many physical fulfillments.');
  return ordered.map((group, index) => ({
    fulfillmentId: group.fulfillmentId,
    suffix: `F${String(index + 1).padStart(2, '0')}`,
    deliveryDate: group.deliveryDate,
    slot: group.slot,
    addressKey: group.addressKey,
    address,
    deliveryWindow: SLOT_WINDOW[group.slot],
    status: 'planned',
    commercialLineIds: [...group.commercialLineIds].sort(),
    items: [...group.items.values()],
    sources: group.sources,
  }));
}

export function prepareOrderFoundation({
  lines: inputLines,
  address,
  customer,
  cartSelection,
  paymentMethod,
  deliveryFees = {},
  deliveryFeeStatus,
  taxTreatment = 'unresolved',
  taxConfigurationVersion = 'unresolved',
  identitySeed,
}) {
  const lines = normalizeCommercialLines(inputLines);
  const groups = makeGroups(lines, address, identitySeed);
  const financial = calculateOrderFinancials({
    lines,
    groups,
    deliveryFees,
    paymentMethod,
    deliveryFeeStatus,
    taxTreatment,
    taxConfigurationVersion,
  });
  const orderId = randomUUID();
  const operationId = uuid(cartSelection.operationId, 'operationId');
  if (!Number.isSafeInteger(cartSelection.version) || cartSelection.version < 0)
    throw new TypeError('Cart version is invalid.');
  const order = {
    orderId,
    customerId: objectId(customer.customerId, 'customerId'),
    operationId,
    checkoutConfirmationId: randomUUID(),
    cartSelection: {
      cartId: uuid(cartSelection.cartId, 'cartId'),
      version: cartSelection.version,
      selectionDigest: cartSelection.selectionDigest,
      lineIds: lines.map((line) => line.lineId),
    },
    termsSnapshot: {
      customer: {
        name: customer.name,
        email: customer.email,
        ...(customer.mobile ? { mobile: customer.mobile } : {}),
      },
      address,
      lines: lines.map((line) =>
        line.type === 'weekly'
          ? {
              ...line,
              weeklyDailyAllocations: financial.weeklyAllocations[line.lineId].map(
                (allocation) => ({
                  deliveryDate: allocation.deliveryDate,
                  unitMerchandisePaise: allocation.unitMerchandisePaise,
                  merchandisePaise: allocation.merchandisePaise,
                }),
              ),
            }
          : line,
      ),
      financial: {
        calculationVersion: financial.calculationVersion,
        currency: financial.currency,
        taxTreatment: financial.taxTreatment,
        taxConfigurationVersion: financial.taxConfigurationVersion,
        deliveryFeeStatus: financial.deliveryFeeStatus,
        merchandiseSubtotalPaise: financial.merchandiseSubtotalPaise,
        deliveryTotalPaise: financial.deliveryTotalPaise,
        totalPaise: financial.totalPaise,
        fulfillmentAllocations: financial.fulfillmentAllocations,
      },
    },
    status: 'pending_payment',
    paymentMethod,
    paymentState: 'pending',
    fulfillments: groups.map((group) => {
      const { sources, ...fulfillment } = group;
      const allocation = financial.fulfillmentAllocations.find(
        (item) => item.fulfillmentId === group.fulfillmentId,
      );
      return {
        ...fulfillment,
        orderId,
        customerId: orderCustomerId(customer.customerId),
        financialAllocation: {
          currency: 'INR',
          merchandisePaise: allocation.merchandisePaise,
          deliveryFeePaise: allocation.deliveryFeePaise,
          codDuePaise: allocation.codDuePaise,
        },
      };
    }),
    demand: expandProductionDemand(lines),
    financial,
  };
  const { fulfillments, demand, financial: financialResult, ...orderDocument } = order;
  return { order: orderDocument, fulfillments, demand, financial: financialResult };
}

function orderCustomerId(value) {
  return objectId(value, 'customerId');
}
