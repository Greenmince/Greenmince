import mongoose from 'mongoose';
import Product from '../../models/Product.js';
import VariantCapacityLimit from '../../models/VariantCapacityLimit.js';
import Category from '../../models/Category.js';
import { CATALOG_LIMITS } from '../../constants/catalog.constants.js';
import { escapeRegex, normalizeCatalogName } from '../../utils/catalog/catalogRules.js';
import { AppError } from '../../utils/AppError.js';
import { getNextBusinessDate } from '../../utils/scheduling/businessTime.js';

const missing = () => new AppError('Catalog resource not found.', 404, 'RESOURCE_NOT_FOUND');
const quantityLimit = {
  mass: CATALOG_LIMITS.massBaseUnits,
  volume: CATALOG_LIMITS.volumeBaseUnits,
  count: CATALOG_LIMITS.countBaseUnits,
};
function eligibilityStages(productMatch = {}) {
  const compositionValid = {
    $allElementsTrue: {
      $map: {
        input: '$$v.composition',
        as: 'c',
        in: {
          $and: [
            { $isNumber: '$$c.quantityBaseUnits' },
            { $gt: ['$$c.quantityBaseUnits', 0] },
            {
              $cond: [
                { $isNumber: '$$c.quantityBaseUnits' },
                { $eq: ['$$c.quantityBaseUnits', { $trunc: '$$c.quantityBaseUnits' }] },
                false,
              ],
            },
            { $in: ['$$c.ingredientId', '$eligibleIngredients._id'] },
            {
              $let: {
                vars: {
                  ingredient: {
                    $first: {
                      $filter: {
                        input: '$eligibleIngredients',
                        as: 'i',
                        cond: { $eq: ['$$i._id', '$$c.ingredientId'] },
                      },
                    },
                  },
                },
                in: {
                  $and: [
                    {
                      $eq: [
                        '$$ingredient.baseUnit',
                        {
                          $switch: {
                            branches: [
                              { case: { $eq: ['$$ingredient.dimension', 'mass'] }, then: 'mg' },
                              { case: { $eq: ['$$ingredient.dimension', 'volume'] }, then: 'uL' },
                              { case: { $eq: ['$$ingredient.dimension', 'count'] }, then: 'each' },
                            ],
                            default: '',
                          },
                        },
                      ],
                    },
                    {
                      $lte: [
                        '$$c.quantityBaseUnits',
                        {
                          $switch: {
                            branches: [
                              {
                                case: { $eq: ['$$ingredient.dimension', 'mass'] },
                                then: quantityLimit.mass,
                              },
                              {
                                case: { $eq: ['$$ingredient.dimension', 'volume'] },
                                then: quantityLimit.volume,
                              },
                              {
                                case: { $eq: ['$$ingredient.dimension', 'count'] },
                                then: quantityLimit.count,
                              },
                            ],
                            default: 0,
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          ],
        },
      },
    },
  };
  return [
    { $match: { status: 'active', archivedAt: null, ...productMatch } },
    {
      $lookup: {
        from: 'categories',
        localField: 'categoryId',
        foreignField: '_id',
        as: 'category',
      },
    },
    { $unwind: '$category' },
    {
      $graphLookup: {
        from: 'categories',
        startWith: '$categoryId',
        connectFromField: 'parentId',
        connectToField: '_id',
        maxDepth: CATALOG_LIMITS.categoryHierarchyDepth - 1,
        as: 'primaryCategoryPath',
      },
    },
    {
      $set: {
        primaryPathActive: {
          $allElementsTrue: {
            $map: {
              input: '$primaryCategoryPath',
              as: 'category',
              in: {
                $and: [
                  { $eq: ['$$category.status', 'active'] },
                  { $eq: ['$$category.archivedAt', null] },
                ],
              },
            },
          },
        },
        primaryPathVisible: {
          $allElementsTrue: {
            $map: {
              input: '$primaryCategoryPath',
              as: 'category',
              in: { $ne: ['$$category.customerVisible', false] },
            },
          },
        },
        primaryPathOrderable: {
          $allElementsTrue: {
            $map: {
              input: '$primaryCategoryPath',
              as: 'category',
              in: { $ne: ['$$category.orderAcceptanceEnabled', false] },
            },
          },
        },
      },
    },
    { $match: { primaryPathActive: true } },
    {
      $lookup: {
        from: 'categories',
        let: { placementIds: { $ifNull: ['$promotionalCategoryIds', []] } },
        pipeline: [
          { $match: { $expr: { $in: ['$_id', '$$placementIds'] } } },
          {
            $graphLookup: {
              from: 'categories',
              startWith: '$_id',
              connectFromField: 'parentId',
              connectToField: '_id',
              maxDepth: CATALOG_LIMITS.categoryHierarchyDepth - 1,
              as: 'categoryPath',
            },
          },
          {
            $set: {
              categoryPathEligible: {
                $allElementsTrue: {
                  $map: {
                    input: '$categoryPath',
                    as: 'category',
                    in: {
                      $and: [
                        { $eq: ['$$category.status', 'active'] },
                        { $eq: ['$$category.archivedAt', null] },
                        { $ne: ['$$category.customerVisible', false] },
                      ],
                    },
                  },
                },
              },
              categoryPathOrderable: {
                $allElementsTrue: {
                  $map: {
                    input: '$categoryPath',
                    as: 'category',
                    in: { $ne: ['$$category.orderAcceptanceEnabled', false] },
                  },
                },
              },
            },
          },
          { $match: { status: 'active', archivedAt: null, categoryPathEligible: true } },
          {
            $project: {
              _id: 1,
              categoryPath: 1,
              slug: 1,
              name: 1,
              parentId: 1,
              displayOrder: 1,
              presentationStyle: 1,
              featured: 1,
              promotionalLabel: 1,
              categoryPathOrderable: 1,
            },
          },
        ],
        as: 'eligiblePromotionalCategories',
      },
    },
    {
      $match: {
        $or: [
          { primaryPathVisible: true },
          { 'eligiblePromotionalCategories.0': { $exists: true } },
        ],
      },
    },
    {
      $lookup: {
        from: 'ingredients',
        localField: 'variants.composition.ingredientId',
        foreignField: '_id',
        as: 'referencedIngredients',
      },
    },
    {
      $set: {
        eligibleIngredients: {
          $filter: {
            input: '$referencedIngredients',
            as: 'ingredient',
            cond: {
              $and: [
                { $eq: ['$$ingredient.status', 'active'] },
                { $eq: ['$$ingredient.archivedAt', null] },
              ],
            },
          },
        },
      },
    },
    {
      $set: {
        eligibleVariants: {
          $filter: {
            input: '$variants',
            as: 'v',
            cond: {
              $and: [
                { $eq: ['$$v.status', 'active'] },
                { $eq: ['$$v.archivedAt', null] },
                { $isNumber: '$$v.pricePaise' },
                { $gt: ['$$v.pricePaise', 0] },
                { $lte: ['$$v.pricePaise', CATALOG_LIMITS.pricePaise] },
                {
                  $cond: [
                    { $isNumber: '$$v.pricePaise' },
                    { $eq: ['$$v.pricePaise', { $trunc: '$$v.pricePaise' }] },
                    false,
                  ],
                },
                { $isNumber: '$$v.quantity.baseQuantity' },
                { $gt: ['$$v.quantity.baseQuantity', 0] },
                {
                  $cond: [
                    { $isNumber: '$$v.quantity.baseQuantity' },
                    { $eq: ['$$v.quantity.baseQuantity', { $trunc: '$$v.quantity.baseQuantity' }] },
                    false,
                  ],
                },
                {
                  $in: ['$$v.quantity.unit', ['mg', 'g', 'kg', 'uL', 'ml', 'L', 'each', 'serving']],
                },
                { $in: ['$$v.quantity.baseUnit', ['mg', 'uL', 'each', 'serving']] },
                {
                  $eq: [
                    '$$v.quantity.baseUnit',
                    {
                      $switch: {
                        branches: [
                          { case: { $in: ['$$v.quantity.unit', ['mg', 'g', 'kg']] }, then: 'mg' },
                          { case: { $in: ['$$v.quantity.unit', ['uL', 'ml', 'L']] }, then: 'uL' },
                          { case: { $eq: ['$$v.quantity.unit', 'each'] }, then: 'each' },
                          { case: { $eq: ['$$v.quantity.unit', 'serving'] }, then: 'serving' },
                        ],
                        default: '',
                      },
                    },
                  ],
                },
                {
                  $lte: [
                    '$$v.quantity.baseQuantity',
                    {
                      $switch: {
                        branches: [
                          {
                            case: { $eq: ['$$v.quantity.baseUnit', 'mg'] },
                            then: CATALOG_LIMITS.massBaseUnits,
                          },
                          {
                            case: { $eq: ['$$v.quantity.baseUnit', 'uL'] },
                            then: CATALOG_LIMITS.volumeBaseUnits,
                          },
                          {
                            case: { $eq: ['$$v.quantity.baseUnit', 'each'] },
                            then: CATALOG_LIMITS.countBaseUnits,
                          },
                          {
                            case: { $eq: ['$$v.quantity.baseUnit', 'serving'] },
                            then: CATALOG_LIMITS.servingBaseUnits,
                          },
                        ],
                        default: 0,
                      },
                    },
                  ],
                },
                { $gt: [{ $size: '$$v.composition' }, 0] },
                compositionValid,
              ],
            },
          },
        },
      },
    },
    { $match: { 'eligibleVariants.0': { $exists: true } } },
  ];
}
function publicVariant(v, product) {
  return {
    id: v.id,
    name: v.name,
    quantity: { amount: v.quantity.amount, unit: v.quantity.unit },
    pricePaise: v.pricePaise,
    displayOrder: v.displayOrder,
    catalogAvailability:
      v.orderAcceptanceEnabled !== false &&
      product.orderAcceptanceEnabled !== false &&
      product.primaryPathOrderable !== false
        ? 'available'
        : 'temporarily_unavailable',
    limitedOrders: false,
  };
}
function publicProduct(p) {
  const primaryVisible = p.primaryPathVisible === true;
  const displayedCategory = primaryVisible
    ? p.category
    : (p.eligiblePromotionalCategories?.[0] ?? p.category);
  return {
    id: String(p._id),
    slug: p.slug,
    name: p.name,
    shortDescription: p.shortDescription,
    description: p.description,
    category: {
      id: String(displayedCategory._id),
      slug: displayedCategory.slug,
      name: displayedCategory.name,
      parentId: displayedCategory.parentId ? String(displayedCategory.parentId) : null,
    },
    primaryCategory: primaryVisible
      ? {
          id: String(p.category._id),
          slug: p.category.slug,
          name: p.category.name,
          parentId: p.category.parentId ? String(p.category.parentId) : null,
        }
      : null,
    promotionalCategories: (p.eligiblePromotionalCategories ?? []).map((category) => ({
      id: String(category._id),
      slug: category.slug,
      name: category.name,
      parentId: category.parentId ? String(category.parentId) : null,
      presentationStyle: category.presentationStyle ?? 'regular',
      featured: category.featured ?? false,
      promotionalLabel: category.promotionalLabel ?? '',
      catalogAvailability: category.categoryPathOrderable ? 'available' : 'temporarily_unavailable',
    })),
    type: p.type,
    images: p.images ?? [],
    dietaryClassification: p.dietaryClassification,
    orderingPolicy: p.orderingPolicy ?? 'regular',
    allowedDeliverySlots: p.allowedDeliverySlots ?? ['morning', 'noon', 'evening'],
    catalogAvailability:
      p.orderAcceptanceEnabled !== false && p.primaryPathOrderable !== false
        ? 'available'
        : 'temporarily_unavailable',
    featured: p.featured ?? false,
    promotionalLabel: p.promotionalLabel ?? '',
    specialItem: p.specialItem ?? false,
    seasonalAvailability: p.seasonalAvailability ?? null,
    merchandisingTags: p.merchandisingTags ?? [],
    allergenInformation: p.allergenInformation,
    storageInstructions: p.storageInstructions,
    preparationInstructions: p.preparationInstructions,
    consumptionInstructions: p.consumptionInstructions,
    variants: (p.eligibleVariants ?? []).map((variant) => publicVariant(variant, p)),
  };
}
function pagination(page, limit, totalItems) {
  return { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) };
}
function seasonalDateMatch(deliveryDate) {
  if (!deliveryDate) return [];
  return [
    {
      $match: {
        $or: [
          { seasonalAvailability: { $exists: false } },
          { seasonalAvailability: null },
          {
            'seasonalAvailability.startDate': { $lte: deliveryDate },
            'seasonalAvailability.endDate': { $gte: deliveryDate },
          },
        ],
      },
    },
  ];
}
async function withCapacityIndicators(products, deliveryDate) {
  if (!products.length || !deliveryDate) return products;
  const productIds = products.map((product) => new mongoose.Types.ObjectId(product.id));
  const limits = await VariantCapacityLimit.find({
    productId: { $in: productIds },
    deliveryDate,
    state: 'enabled',
  })
    .select('productId variantId')
    .lean();
  const identities = new Set(limits.map((limit) => `${limit.productId}:${limit.variantId}`));
  return products.map((product) => ({
    ...product,
    variants: product.variants.map((variant) => ({
      ...variant,
      limitedOrders: identities.has(`${product.id}:${variant.id}`),
    })),
  }));
}
export function createCatalogPublicService({ schedulingService } = {}) {
  const readConsistently = (work) =>
    schedulingService?.withCoordinatedRead ? schedulingService.withCoordinatedRead(work) : work();
  async function withPublicMealVisibility(stages, now) {
    const deliveryDate = schedulingService
      ? schedulingService.getNextDeliveryDate(now)
      : getNextBusinessDate(now);
    if (!schedulingService) return [...stages, ...seasonalDateMatch(deliveryDate)];
    const selectedMealProductIds = await schedulingService.getPublicMealProductIds({
      deliveryDate,
      now,
    });
    return [
      ...stages,
      ...seasonalDateMatch(deliveryDate),
      {
        $match: {
          $or: [
            { orderingPolicy: 'regular', type: { $ne: 'meal' } },
            { orderingPolicy: { $exists: false }, type: { $ne: 'meal' } },
            { _id: { $in: selectedMealProductIds.map((id) => new mongoose.Types.ObjectId(id)) } },
          ],
        },
      },
    ];
  }

  return {
    async listCategories({ now = new Date() } = {}) {
      return readConsistently(async () => {
        const ids = await Product.aggregate([
          ...eligibilityStages(),
          ...(await withPublicMealVisibility([], now)),
          {
            $project: {
              visiblePrimary: {
                $cond: [
                  '$primaryPathVisible',
                  { $map: { input: '$primaryCategoryPath', as: 'category', in: '$$category._id' } },
                  [],
                ],
              },
              promotional: {
                $reduce: {
                  input: '$eligiblePromotionalCategories',
                  initialValue: [],
                  in: {
                    $concatArrays: [
                      '$$value',
                      {
                        $map: {
                          input: '$$this.categoryPath',
                          as: 'category',
                          in: '$$category._id',
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
          { $project: { categoryIds: { $setUnion: ['$visiblePrimary', '$promotional'] } } },
          { $unwind: '$categoryIds' },
          { $group: { _id: '$categoryIds' } },
        ]);
        const categories = await Category.find({
          _id: { $in: ids.map((x) => x._id) },
          status: 'active',
          archivedAt: null,
          customerVisible: { $ne: false },
        })
          .sort({ featured: -1, displayOrder: 1, _id: 1 })
          .lean();
        return categories.map((c) => ({
          id: String(c._id),
          slug: c.slug,
          name: c.name,
          parentId: c.parentId ? String(c.parentId) : null,
          description: c.description,
          image: c.image ?? null,
          presentationStyle: c.presentationStyle ?? 'regular',
          featured: c.featured ?? false,
          promotionalLabel: c.promotionalLabel ?? '',
          displayOrder: c.displayOrder,
        }));
      });
    },
    async listProducts(query, { now = new Date() } = {}) {
      return readConsistently(async () => {
        const page = query.page ?? 1;
        const limit = query.limit ?? CATALOG_LIMITS.defaultPageSize;
        const match = {};
        if (query.category) {
          match.$or = [
            { 'primaryCategoryPath.slug': query.category, primaryPathVisible: true },
            { 'eligiblePromotionalCategories.categoryPath.slug': query.category },
          ];
        }
        const productMatch = {};
        if (query.type) productMatch.type = query.type;
        if (query.dietaryClassification)
          productMatch.dietaryClassification = query.dietaryClassification;
        if (query.search)
          productMatch.normalizedName = {
            $regex: `^${escapeRegex(normalizeCatalogName(query.search))}`,
            $options: 'u',
          };
        const sort = {
          [query.sort ?? 'displayOrder']: query.direction === 'desc' ? -1 : 1,
          _id: 1,
        };
        const [result] = await Product.aggregate([
          ...(await withPublicMealVisibility(eligibilityStages(productMatch), now)),
          { $match: match },
          { $sort: sort },
          {
            $facet: {
              data: [{ $skip: (page - 1) * limit }, { $limit: limit }],
              metadata: [{ $count: 'totalItems' }],
            },
          },
        ]);
        const totalItems = result?.metadata?.[0]?.totalItems ?? 0;
        const data = (result?.data ?? []).map(publicProduct);
        const scheduledData = schedulingService
          ? await schedulingService.enrichCatalogProducts(data, { now })
          : data;
        const capacityAwareData = await withCapacityIndicators(
          scheduledData,
          schedulingService?.getNextDeliveryDate(now) ?? getNextBusinessDate(now),
        );
        return {
          data: capacityAwareData,
          pagination: pagination(page, limit, totalItems),
        };
      });
    },
    async getProduct(slug, { now = new Date() } = {}) {
      return readConsistently(async () => {
        const [product] = await Product.aggregate([
          ...eligibilityStages({ slug }),
          ...seasonalDateMatch(
            schedulingService?.getNextDeliveryDate(now) ?? getNextBusinessDate(now),
          ),
          { $limit: 1 },
        ]);
        if (!product) throw missing();
        if (schedulingService) {
          const visibleMealIds = await schedulingService.getPublicMealProductIds({
            deliveryDate: schedulingService.getNextDeliveryDate(now),
            now,
          });
          if (
            (product.type === 'meal' || product.orderingPolicy !== 'regular') &&
            !visibleMealIds.includes(String(product._id))
          )
            throw missing();
        }
        const data = publicProduct(product);
        const result = schedulingService
          ? (await schedulingService.enrichCatalogProducts([data], { now }))[0]
          : data;
        return (
          await withCapacityIndicators(
            [result],
            schedulingService?.getNextDeliveryDate(now) ?? getNextBusinessDate(now),
          )
        )[0];
      });
    },
    async getPublicProductById(
      id,
      { deliveryDate = getNextBusinessDate(new Date()), capacityDate = deliveryDate } = {},
    ) {
      if (!mongoose.isValidObjectId(id)) return null;
      const [product] = await Product.aggregate([
        ...eligibilityStages({ _id: new mongoose.Types.ObjectId(id) }),
        ...seasonalDateMatch(deliveryDate),
        { $limit: 1 },
      ]);
      return product
        ? (await withCapacityIndicators([publicProduct(product)], capacityDate))[0]
        : null;
    },
    async getPublicProductsByIds(
      ids,
      { deliveryDate = getNextBusinessDate(new Date()), capacityDate = deliveryDate } = {},
    ) {
      if (!Array.isArray(ids) || ids.length > 90) return [];
      const products = await Product.aggregate([
        ...eligibilityStages({
          _id: {
            $in: ids.filter(mongoose.isValidObjectId).map((id) => new mongoose.Types.ObjectId(id)),
          },
        }),
        ...seasonalDateMatch(deliveryDate),
        { $sort: { displayOrder: 1, _id: 1 } },
      ]);
      return withCapacityIndicators(products.map(publicProduct), capacityDate);
    },
  };
}
