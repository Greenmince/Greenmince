import Category from '../../models/Category.js';
import Ingredient from '../../models/Ingredient.js';
import CatalogHierarchyFence from '../../models/CatalogHierarchyFence.js';
import { AppError } from '../AppError.js';

const missingCategory = () =>
  new AppError('Category is unavailable for product reference.', 409, 'CATEGORY_REFERENCE_INVALID');
const missingIngredient = () =>
  new AppError(
    'Ingredient is unavailable for product reference.',
    409,
    'INGREDIENT_REFERENCE_INVALID',
  );

// A single transactional authority prevents write skew between concurrent hierarchy edits and
// product references, including the first insert of this coordination record.
export async function fenceCategoryHierarchy(session) {
  await CatalogHierarchyFence.updateOne(
    { _id: 'category-hierarchy' },
    { $inc: { version: 1 } },
    { upsert: true, session, runValidators: true },
  );
}

// Product writes must call these inside the same transaction as their product write.
// The conditional master write serializes them against category/ingredient lifecycle changes.
export async function fenceCategoryReference(categoryId, session, { requireActive = false } = {}) {
  const category = await Category.findOneAndUpdate(
    { _id: categoryId, archivedAt: null, ...(requireActive ? { status: 'active' } : {}) },
    { $inc: { referenceFence: 1 } },
    { returnDocument: 'after', session, runValidators: true },
  ).select('+referenceFence');
  if (!category) throw missingCategory();
  return category;
}

export async function fenceIngredientReference(
  ingredientId,
  session,
  { requireActive = false } = {},
) {
  const ingredient = await Ingredient.findOneAndUpdate(
    { _id: ingredientId, archivedAt: null, ...(requireActive ? { status: 'active' } : {}) },
    { $set: { hasBeenReferenced: true }, $inc: { referenceFence: 1 } },
    { returnDocument: 'after', session, runValidators: true },
  ).select('+referenceFence +hasBeenReferenced');
  if (!ingredient) throw missingIngredient();
  return ingredient;
}

export async function fenceCatalogReferences({
  categoryIds = [],
  ingredientIds = [],
  requireActiveCategoryIds = [],
  requireActiveIngredientIds = [],
  incrementHierarchyVersion = true,
  session,
}) {
  if (incrementHierarchyVersion && (categoryIds.length || requireActiveCategoryIds.length)) {
    await fenceCategoryHierarchy(session);
  }
  const requiredCategories = new Set(requireActiveCategoryIds.map(String));
  const requiredIngredients = new Set(requireActiveIngredientIds.map(String));
  const categories = [...new Set(categoryIds.map(String))].sort();
  const ingredients = [...new Set(ingredientIds.map(String))].sort();

  const fencedCategories = [];
  for (const id of categories) {
    fencedCategories.push(
      await fenceCategoryReference(id, session, { requireActive: requiredCategories.has(id) }),
    );
  }

  const fencedIngredients = [];
  for (const id of ingredients) {
    fencedIngredients.push(
      await fenceIngredientReference(id, session, { requireActive: requiredIngredients.has(id) }),
    );
  }

  return { categories: fencedCategories, ingredients: fencedIngredients };
}
