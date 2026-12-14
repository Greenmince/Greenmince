import { createHash } from 'node:crypto';
import Product from '../../models/Product.js';
import Ingredient from '../../models/Ingredient.js';

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const QUERY_BATCH_SIZE = 250;
const MAX_COMMERCIAL_REFERENCES = 5_000;

async function findByIds(Model, ids, projection) {
  const uniqueIds = [...new Set(ids.map(String))];
  if (uniqueIds.length > MAX_COMMERCIAL_REFERENCES)
    throw new Error('Cart commercial validation exceeded its bounded reference limit.');
  const result = [];
  for (let offset = 0; offset < uniqueIds.length; offset += QUERY_BATCH_SIZE) {
    const batch = uniqueIds.slice(offset, offset + QUERY_BATCH_SIZE);
    result.push(
      ...(await Model.find({ _id: { $in: batch } })
        .select(projection)
        .lean()),
    );
  }
  return result;
}

export async function getProductCommercialSnapshots(references) {
  const unique = new Map(references.map((item) => [`${item.productId}:${item.variantId}`, item]));
  const productIds = [...new Set([...unique.values()].map((item) => item.productId))];
  const products = await findByIds(
    Product,
    productIds,
    'name dietaryClassification allergenInformation variants',
  );
  const productById = new Map(products.map((product) => [String(product._id), product]));
  const requested = [...unique.values()].flatMap(({ productId, variantId }) => {
    const variant = productById
      .get(String(productId))
      ?.variants.find((item) => item.id === variantId);
    return variant ? variant.composition.map((item) => item.ingredientId) : [];
  });
  const ingredients = await findByIds(Ingredient, requested, 'name status archivedAt');
  const ingredientById = new Map(
    ingredients
      .filter((item) => item.status === 'active' && !item.archivedAt)
      .map((item) => [String(item._id), item.name]),
  );
  const snapshots = new Map();
  for (const [key, { productId, variantId }] of unique) {
    const product = productById.get(String(productId));
    const variant = product?.variants.find((item) => item.id === variantId);
    if (!product || !variant) continue;
    const composition = variant.composition.map((item) => ({
      ingredientId: String(item.ingredientId),
      quantityBaseUnits: item.quantityBaseUnits,
    }));
    const names = [...composition]
      .sort((left, right) => left.ingredientId.localeCompare(right.ingredientId))
      .map((item) => ingredientById.get(item.ingredientId))
      .filter(Boolean);
    const allergens =
      product.allergenInformation?.status === 'declared'
        ? [...product.allergenInformation.items]
        : [];
    const revisions = createProductCommercialRevisions({
      productId: String(product._id),
      productName: product.name,
      dietaryClassification: product.dietaryClassification,
      allergenInformation: product.allergenInformation,
      variantId: variant.id,
      variantName: variant.name,
      quantity: variant.quantity,
      composition,
      ingredients: names,
      pricePaise: variant.pricePaise,
    });
    const snapshot = {
      name: product.name,
      variantName: variant.name,
      pricePaise: variant.pricePaise,
      quantityAmount: Number(variant.quantity.amount),
      quantityUnit: variant.quantity.unit,
      dietaryClassification: product.dietaryClassification,
      ingredients: names,
      allergenStatus:
        allergens.length || product.allergenInformation?.status === 'declared'
          ? 'known'
          : 'unknown',
      allergens,
      ...revisions,
    };
    snapshots.set(key, snapshot);
  }
  return snapshots;
}

export function createProductCommercialRevisions(value) {
  const revisionBase = {
    productId: String(value.productId),
    productName: value.productName,
    dietaryClassification: value.dietaryClassification,
    allergenInformation: value.allergenInformation,
    variantId: value.variantId,
    variantName: value.variantName,
    quantity: { amount: Number(value.quantity.amount), unit: value.quantity.unit },
    composition: value.composition,
    ingredients: value.ingredients,
  };
  return {
    revision: digest({ ...revisionBase, pricePaise: value.pricePaise }),
    materialRevision: digest(revisionBase),
  };
}

export function createOfferingRevision(value) {
  return digest(value);
}
