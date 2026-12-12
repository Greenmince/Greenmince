import { z } from 'zod';
import { CATALOG_LIMITS, PRODUCT_TYPES, VARIANT_UNITS } from '../../constants/catalog.constants.js';
import { validateCatalog } from './catalogMasters.validation.js';

const oid = z.string().regex(/^[a-f\d]{24}$/iu);
const name = (max) => z.string().trim().min(1).max(max);
const food = {
  dietaryClassification: z.enum(['unknown', 'vegetarian', 'non_vegetarian', 'vegan']),
  allergenInformation: z
    .object({
      status: z.enum(['unknown', 'declared']),
      items: z.array(name(CATALOG_LIMITS.allergenItem)).max(CATALOG_LIMITS.allergens),
    })
    .strict()
    .refine(
      (value) =>
        (value.status !== 'unknown' || value.items.length === 0) &&
        new Set(value.items.map((item) => item.toLowerCase())).size === value.items.length,
      'Allergen declarations must be explicit and unique.',
    ),
  storageInstructions: z.string().trim().max(CATALOG_LIMITS.instruction),
  preparationInstructions: z.string().trim().max(CATALOG_LIMITS.instruction),
  consumptionInstructions: z.string().trim().max(CATALOG_LIMITS.instruction),
};
const composition = z
  .array(
    z
      .object({
        ingredientId: oid,
        amount: z
          .string()
          .max(24)
          .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/u),
        unit: z.enum(VARIANT_UNITS.filter((unit) => unit !== 'serving')),
      })
      .strict(),
  )
  .max(CATALOG_LIMITS.compositionRowsPerVariant);
const variant = z
  .object({
    name: name(CATALOG_LIMITS.variantName),
    sku: z.string().trim().min(1).max(CATALOG_LIMITS.sku).optional(),
    amount: z
      .string()
      .max(24)
      .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/u),
    unit: z.enum(VARIANT_UNITS),
    pricePaise: z.number().int().min(1).max(CATALOG_LIMITS.pricePaise),
    displayOrder: z.number().int().min(0).max(CATALOG_LIMITS.displayOrder).optional(),
    composition: composition.optional(),
  })
  .strict();
const variantPatch = z
  .object({
    name: name(CATALOG_LIMITS.variantName).optional(),
    sku: z.string().trim().min(1).max(CATALOG_LIMITS.sku).optional(),
    amount: z
      .string()
      .max(24)
      .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/u)
      .optional(),
    unit: z.enum(VARIANT_UNITS).optional(),
    pricePaise: z.number().int().min(1).max(CATALOG_LIMITS.pricePaise).optional(),
    displayOrder: z.number().int().min(0).max(CATALOG_LIMITS.displayOrder).optional(),
    composition: composition.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length, 'At least one field is required.');
const variantPath = z.object({ productId: oid, variantId: z.string().uuid() }).strict();
const productPath = z.object({ productId: oid }).strict();
const status = z.object({ status: z.enum(['active', 'inactive']) }).strict();
const query = z
  .object({
    page: z
      .string()
      .regex(/^[1-9]\d{0,8}$/u)
      .transform(Number)
      .optional(),
    limit: z
      .string()
      .regex(/^[1-9]\d{0,2}$/u)
      .transform(Number)
      .optional(),
    search: z.string().trim().min(1).max(CATALOG_LIMITS.search).optional(),
    categoryId: oid.optional(),
    type: z.enum(PRODUCT_TYPES).optional(),
    status: z.enum(['active', 'inactive']).optional(),
    includeArchived: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    sort: z.enum(['displayOrder', 'name', 'createdAt']).optional(),
    direction: z.enum(['asc', 'desc']).optional(),
  })
  .strict();
const productFields = {
  name: name(CATALOG_LIMITS.productName),
  categoryId: oid,
  type: z.enum(PRODUCT_TYPES),
  shortDescription: z.string().trim().max(CATALOG_LIMITS.shortDescription),
  description: z.string().trim().max(CATALOG_LIMITS.description),
  displayOrder: z.number().int().min(0).max(CATALOG_LIMITS.displayOrder),
  ...food,
};
export const productCreateSchema = z
  .object({
    name: productFields.name,
    categoryId: oid,
    type: productFields.type,
    shortDescription: productFields.shortDescription.optional(),
    description: productFields.description.optional(),
    displayOrder: productFields.displayOrder.optional(),
    ...Object.fromEntries(Object.entries(food).map(([key, schema]) => [key, schema.optional()])),
    variants: z.array(variant).max(5).optional(),
  })
  .strict();
export const productUpdateSchema = z
  .object(productFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length, 'At least one field is required.');
export const productIdSchema = productPath;
export const productVariantPathSchema = variantPath;
export const productStatusSchema = status;
export const productListQuerySchema = query.refine(
  (v) =>
    (v.page ?? 1) <= CATALOG_LIMITS.page &&
    (v.limit ?? CATALOG_LIMITS.defaultPageSize) <= CATALOG_LIMITS.maxPageSize,
);
export const variantCreateSchema = variant;
export const variantUpdateSchema = variantPatch;
export const variantStatusSchema = status;
export const publicProductQuerySchema = query
  .omit({ status: true, includeArchived: true, categoryId: true })
  .extend({
    category: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
      .max(CATALOG_LIMITS.slug)
      .optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.page ?? 1) <= CATALOG_LIMITS.page &&
      (v.limit ?? CATALOG_LIMITS.defaultPageSize) <= CATALOG_LIMITS.maxPageSize,
  );
export const publicSlugSchema = z
  .object({
    slug: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
      .max(CATALOG_LIMITS.slug),
  })
  .strict();
export const emptyQuerySchema = z.object({}).strict();
export const validateProductCatalog = validateCatalog;
