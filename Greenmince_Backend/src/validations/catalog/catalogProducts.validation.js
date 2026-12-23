import { z } from 'zod';
import {
  CATALOG_LIMITS,
  DELIVERY_SLOTS,
  DIETARY_CLASSIFICATIONS,
  ORDERING_POLICIES,
  PRODUCT_TYPES,
  VARIANT_UNITS,
} from '../../constants/catalog.constants.js';
import { validateCatalog } from './catalogMasters.validation.js';
import { addBusinessDays, isBusinessDate } from '../../utils/scheduling/businessTime.js';

const oid = z.string().regex(/^[a-f\d]{24}$/iu);
const name = (max) => z.string().trim().min(1).max(max);
const image = z
  .object({
    assetId: z
      .string()
      .trim()
      .min(1)
      .max(CATALOG_LIMITS.imageAssetId)
      .regex(/^[A-Za-z0-9][A-Za-z0-9/_-]*$/u),
    altText: z.string().trim().max(CATALOG_LIMITS.imageAltText).optional(),
    width: z.number().int().min(1).max(CATALOG_LIMITS.imageDimension).optional(),
    height: z.number().int().min(1).max(CATALOG_LIMITS.imageDimension).optional(),
    format: z.string().trim().toLowerCase().max(CATALOG_LIMITS.imageFormat).optional(),
  })
  .strict();
const food = {
  dietaryClassification: z.enum(DIETARY_CLASSIFICATIONS),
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
    orderAcceptanceEnabled: z.boolean().optional(),
    orderClosureReason: z.string().trim().min(3).max(240).optional(),
    composition: composition.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.orderAcceptanceEnabled === false && !value.orderClosureReason?.trim()) {
      context.addIssue({
        code: 'custom',
        path: ['orderClosureReason'],
        message: 'A short closure reason is required.',
      });
    }
    if (value.orderAcceptanceEnabled === true && value.orderClosureReason !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['orderClosureReason'],
        message: 'Remove the closure reason when enabling ordering.',
      });
    }
  });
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
    orderAcceptanceEnabled: z.boolean().optional(),
    orderClosureReason: z.string().trim().min(3).max(240).optional(),
    composition: composition.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.orderAcceptanceEnabled === false && !value.orderClosureReason?.trim()) {
      context.addIssue({
        code: 'custom',
        path: ['orderClosureReason'],
        message: 'A short closure reason is required.',
      });
    }
    if (value.orderAcceptanceEnabled === true && value.orderClosureReason !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['orderClosureReason'],
        message: 'Remove the closure reason when enabling ordering.',
      });
    }
  })
  .refine((v) => Object.keys(v).length, 'At least one field is required.');
const variantPath = z.object({ productId: oid, variantId: z.string().uuid() }).strict();
const productPath = z.object({ productId: oid }).strict();
const status = z.object({ status: z.enum(['active', 'inactive']) }).strict();
const searchQuery = z
  .string()
  .max(CATALOG_LIMITS.search)
  .trim()
  .transform((value) => value || undefined)
  .optional();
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
    search: searchQuery,
    categoryId: oid.optional(),
    type: z.enum(PRODUCT_TYPES).optional(),
    dietaryClassification: z.enum(DIETARY_CLASSIFICATIONS).optional(),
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
  images: z.array(image).max(CATALOG_LIMITS.productImages),
  displayOrder: z.number().int().min(0).max(CATALOG_LIMITS.displayOrder),
  promotionalCategoryIds: z
    .array(oid)
    .max(CATALOG_LIMITS.promotionalCategoriesPerProduct)
    .refine((ids) => new Set(ids).size === ids.length, 'Promotional categories must be unique.'),
  orderingPolicy: z.enum(ORDERING_POLICIES),
  allowedDeliverySlots: z
    .array(z.enum(DELIVERY_SLOTS))
    .min(1)
    .max(DELIVERY_SLOTS.length)
    .refine((slots) => new Set(slots).size === slots.length, 'Delivery slots must be unique.'),
  orderAcceptanceEnabled: z.boolean(),
  orderClosureReason: z.string().trim().min(3).max(240).optional(),
  merchandisingTags: z
    .array(name(CATALOG_LIMITS.merchandisingTag))
    .max(CATALOG_LIMITS.merchandisingTagsPerProduct)
    .refine(
      (tags) => new Set(tags.map((tag) => tag.toLowerCase())).size === tags.length,
      'Merchandising tags must be unique.',
    ),
  specialItem: z.boolean(),
  seasonalAvailability: z
    .object({
      startDate: z.string().refine(isBusinessDate),
      endDate: z.string().refine(isBusinessDate),
    })
    .strict()
    .refine(
      ({ startDate, endDate }) => startDate <= endDate && endDate <= addBusinessDays(startDate, 89),
      'Seasonal availability must be an inclusive range of 1 to 90 dates.',
    ),
  featured: z.boolean(),
  promotionalLabel: z.string().trim().max(CATALOG_LIMITS.promotionalLabel),
  ...food,
};
export const productCreateSchema = z
  .object({
    name: productFields.name,
    categoryId: oid,
    type: productFields.type,
    shortDescription: productFields.shortDescription.optional(),
    description: productFields.description.optional(),
    images: productFields.images.optional(),
    displayOrder: productFields.displayOrder.optional(),
    promotionalCategoryIds: productFields.promotionalCategoryIds.optional(),
    orderingPolicy: productFields.orderingPolicy.optional(),
    allowedDeliverySlots: productFields.allowedDeliverySlots.optional(),
    orderAcceptanceEnabled: productFields.orderAcceptanceEnabled.optional(),
    orderClosureReason: productFields.orderClosureReason,
    merchandisingTags: productFields.merchandisingTags.optional(),
    specialItem: productFields.specialItem.optional(),
    seasonalAvailability: productFields.seasonalAvailability.optional(),
    featured: productFields.featured.optional(),
    promotionalLabel: productFields.promotionalLabel.optional(),
    ...Object.fromEntries(Object.entries(food).map(([key, schema]) => [key, schema.optional()])),
    variants: z.array(variant).max(5).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    validatePolicy(value, context);
    validatePlacements(value, context);
  });
export const productPublishSchema = productCreateSchema.superRefine((value, context) => {
  if (!value.dietaryClassification || value.dietaryClassification === 'unknown') {
    context.addIssue({
      code: 'custom',
      path: ['dietaryClassification'],
      message: 'Choose a dietary classification before publishing.',
    });
  }
  if (value.allergenInformation?.status !== 'declared') {
    context.addIssue({
      code: 'custom',
      path: ['allergenInformation', 'status'],
      message: 'Complete the allergen assessment before publishing.',
    });
  }
  if (!value.variants?.length) {
    context.addIssue({
      code: 'custom',
      path: ['variants'],
      message: 'Add at least one sellable size before publishing.',
    });
  }
  value.variants?.forEach((item, index) => {
    if (!item.composition?.length) {
      context.addIssue({
        code: 'custom',
        path: ['variants', index, 'composition'],
        message: 'Each published size requires ingredient composition.',
      });
    }
  });
});
export const productUpdateSchema = z
  .object(productFields)
  .partial()
  .extend({ seasonalAvailability: productFields.seasonalAvailability.nullable().optional() })
  .strict()
  .superRefine((value, context) => {
    validatePolicy(value, context);
    validatePlacements(value, context);
  })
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

function validatePolicy(value, context) {
  const fixed = { breakfast: 'morning', lunch: 'noon', dinner: 'evening' };
  if (value.orderingPolicy && value.allowedDeliverySlots) {
    const expected = fixed[value.orderingPolicy];
    if (
      expected &&
      (value.allowedDeliverySlots.length !== 1 || value.allowedDeliverySlots[0] !== expected)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['allowedDeliverySlots'],
        message: `${value.orderingPolicy} products require the ${expected} slot only.`,
      });
    }
  }
  if (value.orderAcceptanceEnabled === false && !value.orderClosureReason?.trim()) {
    context.addIssue({
      code: 'custom',
      path: ['orderClosureReason'],
      message: 'A short closure reason is required.',
    });
  }
  if (value.orderAcceptanceEnabled === true && value.orderClosureReason !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['orderClosureReason'],
      message: 'Remove the closure reason when enabling ordering.',
    });
  }
}

function validatePlacements(value, context) {
  if (
    value.categoryId &&
    value.promotionalCategoryIds?.some(
      (categoryId) => categoryId.toLowerCase() === value.categoryId.toLowerCase(),
    )
  ) {
    context.addIssue({
      code: 'custom',
      path: ['promotionalCategoryIds'],
      message: 'Primary category cannot also be a promotional placement.',
    });
  }
}
