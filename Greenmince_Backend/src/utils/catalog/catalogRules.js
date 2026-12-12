import {
  CANONICAL_UNIT_BY_DIMENSION,
  CATALOG_LIMITS,
  VARIANT_UNIT_RULES,
} from '../../constants/catalog.constants.js';

export function normalizeCatalogName(value) {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function createCatalogSlug(value) {
  return normalizeCatalogName(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

export async function allocateCatalogSlug(name, isSlugTaken) {
  const base = createCatalogSlug(name) || 'catalog-item';
  for (let suffix = 1; suffix <= 10_000; suffix += 1) {
    const slug = suffix === 1 ? base : `${base}-${suffix}`;
    if (!(await isSlugTaken(slug))) return slug;
  }
  return null;
}

export function canonicalUnitForDimension(dimension) {
  return CANONICAL_UNIT_BY_DIMENSION[dimension];
}

export function parseExactBaseQuantity(amount, unit) {
  if (typeof amount !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(amount)) return null;
  const rule = VARIANT_UNIT_RULES[unit];
  if (!rule) return null;

  const [whole, fraction = ''] = amount.split('.');
  if (fraction.length > rule.maxDecimalPlaces) return null;
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = (BigInt(whole) * denominator + BigInt(fraction || '0')) * rule.multiplier;
  if (numerator % denominator !== 0n) return null;

  const baseQuantity = numerator / denominator;
  if (baseQuantity <= 0n || baseQuantity > BigInt(rule.maxBase)) return null;
  return { baseQuantity: Number(baseQuantity), baseUnit: rule.baseUnit, dimension: rule.dimension };
}

export function isValidCanonicalIngredientQuantity(dimension, quantity) {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return false;
  const maximum = {
    mass: CATALOG_LIMITS.massBaseUnits,
    volume: CATALOG_LIMITS.volumeBaseUnits,
    count: CATALOG_LIMITS.countBaseUnits,
  }[dimension];
  return maximum !== undefined && quantity <= maximum;
}

export function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
