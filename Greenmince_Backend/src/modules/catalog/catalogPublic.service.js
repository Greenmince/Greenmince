import Product from '../../models/Product.js';
import Category from '../../models/Category.js';
import { CATALOG_LIMITS } from '../../constants/catalog.constants.js';
import { escapeRegex, normalizeCatalogName } from '../../utils/catalog/catalogRules.js';
import { AppError } from '../../utils/AppError.js';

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
    { $match: { 'category.status': 'active', 'category.archivedAt': null } },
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
function publicVariant(v) {
  return {
    id: v.id,
    name: v.name,
    quantity: { amount: v.quantity.amount, unit: v.quantity.unit },
    pricePaise: v.pricePaise,
    displayOrder: v.displayOrder,
  };
}
function publicProduct(p) {
  return {
    id: String(p._id),
    slug: p.slug,
    name: p.name,
    shortDescription: p.shortDescription,
    description: p.description,
    category: { id: String(p.category._id), slug: p.category.slug, name: p.category.name },
    type: p.type,
    images: p.images ?? [],
    dietaryClassification: p.dietaryClassification,
    allergenInformation: p.allergenInformation,
    storageInstructions: p.storageInstructions,
    preparationInstructions: p.preparationInstructions,
    consumptionInstructions: p.consumptionInstructions,
    variants: (p.eligibleVariants ?? []).map(publicVariant),
  };
}
function pagination(page, limit, totalItems) {
  return { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) };
}
export function createCatalogPublicService() {
  return {
    async listCategories() {
      const ids = await Product.aggregate([
        ...eligibilityStages(),
        { $group: { _id: '$category._id' } },
      ]);
      const categories = await Category.find({
        _id: { $in: ids.map((x) => x._id) },
        status: 'active',
        archivedAt: null,
      })
        .sort({ displayOrder: 1, _id: 1 })
        .lean();
      return categories.map((c) => ({
        id: String(c._id),
        slug: c.slug,
        name: c.name,
        description: c.description,
        image: c.image ?? null,
        displayOrder: c.displayOrder,
      }));
    },
    async listProducts(query) {
      const page = query.page ?? 1;
      const limit = query.limit ?? CATALOG_LIMITS.defaultPageSize;
      const match = {};
      if (query.category) match['category.slug'] = query.category;
      const productMatch = {};
      if (query.type) productMatch.type = query.type;
      if (query.search)
        productMatch.normalizedName = {
          $regex: `^${escapeRegex(normalizeCatalogName(query.search))}`,
          $options: 'u',
        };
      const sort = { [query.sort ?? 'displayOrder']: query.direction === 'desc' ? -1 : 1, _id: 1 };
      const [result] = await Product.aggregate([
        ...eligibilityStages(productMatch),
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
      return {
        data: (result?.data ?? []).map(publicProduct),
        pagination: pagination(page, limit, totalItems),
      };
    },
    async getProduct(slug) {
      const [product] = await Product.aggregate([...eligibilityStages({ slug }), { $limit: 1 }]);
      if (!product) throw missing();
      return publicProduct(product);
    },
  };
}
