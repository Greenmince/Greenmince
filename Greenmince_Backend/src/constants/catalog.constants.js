export const CATALOG_STATUS = Object.freeze({ ACTIVE: 'active', INACTIVE: 'inactive' });

export const PRODUCT_TYPES = Object.freeze([
  'meal',
  'ingredient_kit',
  'prepared_ingredient',
  'cut_fruit',
  'batter',
  'ready_to_eat',
]);

export const DIETARY_CLASSIFICATIONS = Object.freeze([
  'unknown',
  'vegetarian',
  'non_vegetarian',
  'egg',
  'vegan',
]);

export const ORDERING_POLICIES = Object.freeze(['regular', 'breakfast', 'lunch', 'dinner']);
export const DELIVERY_SLOTS = Object.freeze(['morning', 'noon', 'evening']);
export const CATEGORY_PRESENTATION_STYLES = Object.freeze([
  'regular',
  'festive',
  'promotional',
  'kids',
  'seasonal',
]);

export const INGREDIENT_DIMENSIONS = Object.freeze(['mass', 'volume', 'count']);

export const CANONICAL_UNIT_BY_DIMENSION = Object.freeze({
  mass: 'mg',
  volume: 'uL',
  count: 'each',
});

export const VARIANT_UNITS = Object.freeze(['mg', 'g', 'kg', 'uL', 'ml', 'L', 'each', 'serving']);

export const VARIANT_UNIT_RULES = Object.freeze({
  mg: Object.freeze({
    dimension: 'mass',
    baseUnit: 'mg',
    multiplier: 1n,
    maxBase: 100_000_000,
    maxDecimalPlaces: 0,
  }),
  g: Object.freeze({
    dimension: 'mass',
    baseUnit: 'mg',
    multiplier: 1_000n,
    maxBase: 100_000_000,
    maxDecimalPlaces: 3,
  }),
  kg: Object.freeze({
    dimension: 'mass',
    baseUnit: 'mg',
    multiplier: 1_000_000n,
    maxBase: 100_000_000,
    maxDecimalPlaces: 6,
  }),
  uL: Object.freeze({
    dimension: 'volume',
    baseUnit: 'uL',
    multiplier: 1n,
    maxBase: 100_000_000,
    maxDecimalPlaces: 0,
  }),
  ml: Object.freeze({
    dimension: 'volume',
    baseUnit: 'uL',
    multiplier: 1_000n,
    maxBase: 100_000_000,
    maxDecimalPlaces: 3,
  }),
  L: Object.freeze({
    dimension: 'volume',
    baseUnit: 'uL',
    multiplier: 1_000_000n,
    maxBase: 100_000_000,
    maxDecimalPlaces: 6,
  }),
  each: Object.freeze({
    dimension: 'count',
    baseUnit: 'each',
    multiplier: 1n,
    maxBase: 10_000,
    maxDecimalPlaces: 0,
  }),
  serving: Object.freeze({
    dimension: 'serving',
    baseUnit: 'serving',
    multiplier: 1n,
    maxBase: 100,
    maxDecimalPlaces: 0,
  }),
});

export const CATALOG_LIMITS = Object.freeze({
  categoryName: 100,
  ingredientName: 100,
  productName: 150,
  variantName: 100,
  sku: 64,
  slug: 180,
  description: 5_000,
  shortDescription: 500,
  search: 80,
  page: 10_000,
  defaultPageSize: 20,
  maxPageSize: 100,
  variantsPerProduct: 50,
  compositionRowsPerVariant: 50,
  productImages: 8,
  categoryImages: 1,
  imageAssetId: 180,
  imageAltText: 200,
  imageFormat: 16,
  imageDimension: 20_000,
  instruction: 1_000,
  allergenItem: 40,
  allergens: 32,
  pricePaise: 10_000_000,
  massBaseUnits: 100_000_000,
  volumeBaseUnits: 100_000_000,
  countBaseUnits: 10_000,
  servingBaseUnits: 100,
  displayOrder: 1_000_000,
  promotionalCategoriesPerProduct: 20,
  merchandisingTagsPerProduct: 20,
  merchandisingTag: 40,
  promotionalLabel: 100,
  categoryHierarchyDepth: 2,
});

export const COMBO_LIMITS = Object.freeze({
  name: 100,
  description: 2000,
  pricePaise: 10_000_000,
  components: 20,
  componentQuantity: 100,
  totalQuantity: 100,
  defaultPageSize: 20,
  maxPageSize: 50,
  displayOrder: 1000,
});

export const CAPACITY_LIMITS = Object.freeze({
  quantity: 100_000,
  defaultPageSize: 20,
  maxPageSize: 100,
});

export const CATALOG_AUDIT_EVENTS = Object.freeze([
  'catalog.category.created',
  'catalog.category.updated',
  'catalog.category.activated',
  'catalog.category.deactivated',
  'catalog.category.archived',
  'catalog.category.ordering_updated',
  'catalog.ingredient.created',
  'catalog.ingredient.updated',
  'catalog.ingredient.activated',
  'catalog.ingredient.deactivated',
  'catalog.ingredient.archived',
  'catalog.product.created',
  'catalog.product.updated',
  'catalog.product.published',
  'catalog.product.activated',
  'catalog.product.deactivated',
  'catalog.product.archived',
  'catalog.product.ordering_updated',
  'catalog.product_variant.created',
  'catalog.product_variant.updated',
  'catalog.product_variant.activated',
  'catalog.product_variant.deactivated',
  'catalog.product_variant.archived',
  'catalog.product_variant.ordering_updated',
]);

export const CATALOG_AUDIT_FIELDS = Object.freeze([
  'name',
  'description',
  'displayOrder',
  'status',
  'archivedAt',
  'dimension',
  'baseUnit',
  'categoryId',
  'parentId',
  'customerVisible',
  'orderAcceptanceEnabled',
  'orderClosureReason',
  'presentationStyle',
  'featured',
  'promotionalLabel',
  'image',
  'type',
  'promotionalCategoryIds',
  'orderingPolicy',
  'allowedDeliverySlots',
  'merchandisingTags',
  'shortDescription',
  'images',
  'dietaryClassification',
  'allergenInformation',
  'storageInstructions',
  'preparationInstructions',
  'consumptionInstructions',
  'variants',
  'quantity',
  'pricePaise',
  'sku',
  'variantName',
  'composition',
  'specialItem',
  'seasonalAvailability',
  'amount',
  'unit',
]);
