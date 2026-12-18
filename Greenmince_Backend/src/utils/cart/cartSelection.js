import { createHash } from 'node:crypto';

const json = (value) =>
  JSON.stringify(value, (_key, item) => {
    if (item && typeof item === 'object' && !Array.isArray(item) && !(item instanceof Date))
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
    return item;
  });

export const digestCartValue = (value) => createHash('sha256').update(json(value)).digest('hex');

export function cartLineSelection(line) {
  const value = line?.toObject ? line.toObject({ depopulate: true, transform: false }) : line;
  const {
    lineId,
    type,
    productId,
    variantId,
    packageId,
    mealPeriod,
    comboId,
    deliveryDate,
    deliveryWeek,
    slot,
    quantity,
    selections,
    components,
    commercial,
    commercialHistory,
    acknowledgedAt,
    issues,
  } = value;
  return {
    lineId,
    type,
    productId: productId ? String(productId) : null,
    variantId: variantId ?? null,
    packageId: packageId ?? null,
    mealPeriod: mealPeriod ?? null,
    comboId: comboId ?? null,
    deliveryDate: deliveryDate ?? null,
    deliveryWeek: deliveryWeek ?? null,
    slot: slot ?? null,
    quantity,
    selections: (selections ?? []).map((item) => ({
      deliveryDate: item.deliveryDate,
      productId: String(item.productId),
      variantId: item.variantId,
      commercial: item.commercial?.toObject
        ? item.commercial.toObject({ depopulate: true, transform: false })
        : item.commercial,
    })),
    components: (components ?? []).map((item) => ({
      productId: String(item.productId),
      variantId: item.variantId,
      quantity: item.quantity,
      commercial: item.commercial?.toObject
        ? item.commercial.toObject({ depopulate: true, transform: false })
        : item.commercial,
    })),
    commercial: commercial?.toObject
      ? commercial.toObject({ depopulate: true, transform: false })
      : commercial,
    commercialHistory: commercialHistory?.map((item) =>
      item.toObject ? item.toObject({ depopulate: true, transform: false }) : item,
    ),
    acknowledgedAt,
    issues: [...(issues ?? [])].sort(),
  };
}

export const digestCartLine = (line) => digestCartValue(cartLineSelection(line));
