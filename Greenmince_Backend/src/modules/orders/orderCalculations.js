import { ORDER_SLOTS } from '../../constants/order.constants.js';

const SLOT_ORDER = new Map(ORDER_SLOTS.map((slot, index) => [slot, index]));
const fail = (message) => new TypeError(message);

export function assertPaise(value, { allowZero = true } = {}) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1))
    throw fail('Money must be a safe nonnegative integer amount in paise.');
  return value;
}

export function checkedAdd(left, right) {
  assertPaise(left);
  assertPaise(right);
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw fail('Paise addition exceeds the safe integer range.');
  return result;
}

export function checkedMultiply(amount, quantity) {
  assertPaise(amount);
  if (!Number.isSafeInteger(quantity) || quantity < 0)
    throw fail('Quantity must be a safe nonnegative integer.');
  const result = amount * quantity;
  if (!Number.isSafeInteger(result))
    throw fail('Paise multiplication exceeds the safe integer range.');
  return result;
}

export function checkedSubtract(left, right) {
  assertPaise(left);
  assertPaise(right);
  if (right > left) throw fail('Paise subtraction cannot produce a negative amount.');
  return left - right;
}

export function allocateWeeklyPackage(pricePaise, deliveryDates, packageQuantity = 1) {
  assertPaise(pricePaise);
  if (!Array.isArray(deliveryDates) || deliveryDates.length !== 5)
    throw fail('A weekly package requires exactly five delivery dates.');
  if (!Number.isSafeInteger(packageQuantity) || packageQuantity < 1 || packageQuantity > 10)
    throw fail('Weekly package quantity is outside the supported limit.');
  const dates = [...deliveryDates].sort();
  if (new Set(dates).size !== 5) throw fail('Weekly delivery dates must be unique.');
  const quotient = Math.floor(pricePaise / 5);
  const remainder = pricePaise % 5;
  const allocations = dates.map((deliveryDate, index) => ({
    deliveryDate,
    unitMerchandisePaise: quotient + (index < remainder ? 1 : 0),
    merchandisePaise: checkedMultiply(quotient + (index < remainder ? 1 : 0), packageQuantity),
  }));
  const total = allocations.reduce((sum, item) => checkedAdd(sum, item.merchandisePaise), 0);
  if (total !== checkedMultiply(pricePaise, packageQuantity))
    throw fail('Weekly package allocation failed reconciliation.');
  return allocations;
}

export function comparePhysicalGroup(left, right) {
  return (
    left.deliveryDate.localeCompare(right.deliveryDate) ||
    SLOT_ORDER.get(left.slot) - SLOT_ORDER.get(right.slot)
  );
}

export function calculateOrderFinancials({
  lines,
  groups,
  deliveryFees,
  paymentMethod,
  deliveryFeeStatus,
  taxTreatment = 'unresolved',
  taxConfigurationVersion = 'unresolved',
  calculationVersion = 'greenmince-paise-v1',
}) {
  if (!Array.isArray(lines) || lines.length === 0)
    throw fail('At least one order line is required.');
  if (!Array.isArray(groups) || groups.length === 0)
    throw fail('At least one fulfillment group is required.');
  if (paymentMethod !== 'online') throw fail('Only online prepaid purchases are supported.');
  if (!['verified', 'unknown'].includes(deliveryFeeStatus))
    throw fail('Delivery fee status is required.');

  const lineTotals = new Map();
  let merchandiseSubtotalPaise = 0;
  for (const line of lines) {
    if (!line?.lineId || !['daily', 'weekly', 'combo'].includes(line.type))
      throw fail('Order line identity or type is invalid.');
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 100)
      throw fail('Order line quantity is invalid.');
    const unitPricePaise = assertPaise(line.unitPricePaise, { allowZero: false });
    const lineTotalPaise = checkedMultiply(unitPricePaise, line.quantity);
    if (line.lineTotalPaise !== undefined && line.lineTotalPaise !== lineTotalPaise)
      throw fail('Order line total does not match its accepted unit price and quantity.');
    if (lineTotals.has(line.lineId)) throw fail('Order line identities must be unique.');
    lineTotals.set(line.lineId, lineTotalPaise);
    merchandiseSubtotalPaise = checkedAdd(merchandiseSubtotalPaise, lineTotalPaise);
  }

  const weeklyAllocations = new Map();
  for (const line of lines.filter((item) => item.type === 'weekly')) {
    if (!Array.isArray(line.selections) || line.selections.length !== 5)
      throw fail('Weekly financial allocation requires five daily selections.');
    weeklyAllocations.set(
      line.lineId,
      allocateWeeklyPackage(
        line.unitPricePaise,
        line.selections.map((selection) => selection.deliveryDate),
        line.quantity,
      ),
    );
  }

  const lineGroups = new Map();
  for (const group of groups) {
    for (const lineId of new Set((group.sources ?? []).map((source) => source.lineId))) {
      const matches = lineGroups.get(lineId) ?? [];
      matches.push(group);
      lineGroups.set(lineId, matches);
    }
  }
  for (const line of lines) {
    const matches = lineGroups.get(line.lineId) ?? [];
    if (line.type === 'daily' || line.type === 'combo') {
      if (matches.length !== 1)
        throw fail('Daily and Combo Offer lines must belong to one fulfillment.');
      if (
        line.type === 'daily' &&
        (matches[0].deliveryDate !== line.deliveryDate || matches[0].slot !== line.slot)
      )
        throw fail('Daily line fulfillment does not match its accepted schedule.');
      if (
        line.type === 'combo' &&
        (matches[0].deliveryDate !== line.deliveryDate || matches[0].slot !== line.slot)
      )
        throw fail('Combo fulfillment does not match its accepted common schedule.');
    } else {
      const expected = new Set(
        line.selections.map((selection) => `${selection.deliveryDate}:${selection.slot}`),
      );
      const actual = new Set(matches.map((group) => `${group.deliveryDate}:${group.slot}`));
      if (
        expected.size !== 5 ||
        expected.size !== actual.size ||
        [...expected].some((key) => !actual.has(key))
      )
        throw fail('Weekly package must allocate to each of its five scheduled fulfillments.');
    }
  }

  let deliveryTotalPaise = 0;
  const fulfillmentAllocations = [...groups].sort(comparePhysicalGroup).map((group, index) => {
    if (!group.fulfillmentId || !group.suffix || !group.deliveryDate || !group.slot)
      throw fail('Fulfillment identity is incomplete for financial allocation.');
    let merchandisePaise = 0;
    for (const lineId of new Set((group.sources ?? []).map((source) => source.lineId))) {
      const line = lines.find((item) => item.lineId === lineId);
      if (!line) throw fail('Fulfillment references an unknown commercial line.');
      if (line.type === 'weekly') {
        const daily = weeklyAllocations
          .get(line.lineId)
          .find((item) => item.deliveryDate === group.deliveryDate);
        if (!daily) throw fail('Weekly fulfillment date is outside the purchased package.');
        merchandisePaise = checkedAdd(merchandisePaise, daily.merchandisePaise);
      } else if (line.type === 'daily' || line.type === 'combo') {
        if (lineGroups.get(line.lineId)[0].fulfillmentId === group.fulfillmentId)
          merchandisePaise = checkedAdd(merchandisePaise, lineTotals.get(line.lineId));
      }
    }
    const feeValue =
      deliveryFees?.[group.fulfillmentId] ?? deliveryFees?.[`${group.deliveryDate}:${group.slot}`];
    if (deliveryFeeStatus === 'verified' && feeValue === undefined)
      throw fail('Verified delivery fee is missing for a fulfillment.');
    const deliveryFeePaise = deliveryFeeStatus === 'verified' ? assertPaise(feeValue) : null;
    if (deliveryFeePaise !== null)
      deliveryTotalPaise = checkedAdd(deliveryTotalPaise, deliveryFeePaise);
    return {
      fulfillmentId: group.fulfillmentId,
      suffix: group.suffix ?? `F${String(index + 1).padStart(2, '0')}`,
      deliveryDate: group.deliveryDate,
      slot: group.slot,
      merchandisePaise,
      deliveryFeePaise,
      codDuePaise: 0,
    };
  });

  const allocatedMerchandise = fulfillmentAllocations.reduce(
    (sum, item) => checkedAdd(sum, item.merchandisePaise),
    0,
  );
  if (allocatedMerchandise !== merchandiseSubtotalPaise)
    throw fail('Fulfillment merchandise allocations do not reconcile to the order.');

  const expectedLineTotal = lines.reduce(
    (sum, line) => checkedAdd(sum, lineTotals.get(line.lineId)),
    0,
  );
  if (expectedLineTotal !== merchandiseSubtotalPaise)
    throw fail('Commercial line totals do not reconcile.');
  return {
    calculationVersion,
    currency: 'INR',
    taxTreatment,
    taxConfigurationVersion,
    deliveryFeeStatus,
    merchandiseSubtotalPaise,
    deliveryTotalPaise: deliveryFeeStatus === 'verified' ? deliveryTotalPaise : null,
    totalPaise:
      deliveryFeeStatus === 'verified'
        ? checkedAdd(merchandiseSubtotalPaise, deliveryTotalPaise)
        : null,
    paymentMethod,
    fulfillmentAllocations,
    weeklyAllocations: Object.fromEntries(weeklyAllocations),
    acceptanceReady: deliveryFeeStatus === 'verified' && taxTreatment === 'configured',
  };
}
