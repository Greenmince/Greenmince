import { Router } from 'express';
import { createCatalogMastersController } from '../../controllers/catalog/catalogMasters.controller.js';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createCatalogMastersService } from '../../modules/catalog/catalogMasters.service.js';
import { createCatalogProductsController } from '../../controllers/catalog/catalogProducts.controller.js';
import { createCatalogProductsService } from '../../modules/catalog/catalogProducts.service.js';
import {
  categoryCreateSchema,
  categoryListQuerySchema,
  categoryStatusSchema,
  categoryUpdateSchema,
  ingredientCreateSchema,
  ingredientIdSchema,
  ingredientListQuerySchema,
  ingredientStatusSchema,
  ingredientUpdateSchema,
  requireIfMatch,
  resourceIdSchema,
  validateCatalog,
} from '../../validations/catalog/catalogMasters.validation.js';
import {
  productCreateSchema,
  productIdSchema,
  productListQuerySchema,
  productStatusSchema,
  productUpdateSchema,
  productVariantPathSchema,
  variantCreateSchema,
  variantStatusSchema,
  variantUpdateSchema,
  validateProductCatalog,
} from '../../validations/catalog/catalogProducts.validation.js';

export function createAdminCatalogRoutes({ configuration, service } = {}) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const catalog = service ?? createCatalogMastersService();
  const controller = createCatalogMastersController({ service: catalog });
  const products = createCatalogProductsController({ service: createCatalogProductsService() });
  const admin = (request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    response.set('Pragma', 'no-cache');
    return auth.admin(request, response, next);
  };
  const mutation = [admin, ...auth.csrf('session')];

  router.post(
    '/categories',
    ...mutation,
    validateCatalog(categoryCreateSchema),
    controller.createCategory,
  );
  router.get(
    '/categories',
    admin,
    validateCatalog(categoryListQuerySchema, 'query'),
    controller.listCategories,
  );
  router.get(
    '/categories/:categoryId',
    admin,
    validateCatalog(resourceIdSchema, 'params'),
    controller.getCategory,
  );
  router.patch(
    '/categories/:categoryId',
    ...mutation,
    validateCatalog(resourceIdSchema, 'params'),
    requireIfMatch,
    validateCatalog(categoryUpdateSchema),
    controller.updateCategory,
  );
  router.patch(
    '/categories/:categoryId/status',
    ...mutation,
    validateCatalog(resourceIdSchema, 'params'),
    requireIfMatch,
    validateCatalog(categoryStatusSchema),
    controller.setCategoryStatus,
  );
  router.delete(
    '/categories/:categoryId',
    ...mutation,
    validateCatalog(resourceIdSchema, 'params'),
    requireIfMatch,
    controller.archiveCategory,
  );

  router.post(
    '/ingredients',
    ...mutation,
    validateCatalog(ingredientCreateSchema),
    controller.createIngredient,
  );
  router.get(
    '/ingredients',
    admin,
    validateCatalog(ingredientListQuerySchema, 'query'),
    controller.listIngredients,
  );
  router.get(
    '/ingredients/:ingredientId',
    admin,
    validateCatalog(ingredientIdSchema, 'params'),
    controller.getIngredient,
  );
  router.patch(
    '/ingredients/:ingredientId',
    ...mutation,
    validateCatalog(ingredientIdSchema, 'params'),
    requireIfMatch,
    validateCatalog(ingredientUpdateSchema),
    controller.updateIngredient,
  );
  router.patch(
    '/ingredients/:ingredientId/status',
    ...mutation,
    validateCatalog(ingredientIdSchema, 'params'),
    requireIfMatch,
    validateCatalog(ingredientStatusSchema),
    controller.setIngredientStatus,
  );
  router.delete(
    '/ingredients/:ingredientId',
    ...mutation,
    validateCatalog(ingredientIdSchema, 'params'),
    requireIfMatch,
    controller.archiveIngredient,
  );

  router.post(
    '/products',
    ...mutation,
    validateProductCatalog(productCreateSchema),
    products.createProduct,
  );
  router.get(
    '/products',
    admin,
    validateProductCatalog(productListQuerySchema, 'query'),
    products.listProducts,
  );
  router.get(
    '/products/:productId',
    admin,
    validateProductCatalog(productIdSchema, 'params'),
    products.getProduct,
  );
  router.patch(
    '/products/:productId',
    ...mutation,
    validateProductCatalog(productIdSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(productUpdateSchema),
    products.updateProduct,
  );
  router.patch(
    '/products/:productId/status',
    ...mutation,
    validateProductCatalog(productIdSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(productStatusSchema),
    products.setProductStatus,
  );
  router.delete(
    '/products/:productId',
    ...mutation,
    validateProductCatalog(productIdSchema, 'params'),
    requireIfMatch,
    products.archiveProduct,
  );
  router.post(
    '/products/:productId/variants',
    ...mutation,
    validateProductCatalog(productIdSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(variantCreateSchema),
    products.createVariant,
  );
  router.patch(
    '/products/:productId/variants/:variantId',
    ...mutation,
    validateProductCatalog(productVariantPathSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(variantUpdateSchema),
    products.updateVariant,
  );
  router.patch(
    '/products/:productId/variants/:variantId/status',
    ...mutation,
    validateProductCatalog(productVariantPathSchema, 'params'),
    requireIfMatch,
    validateProductCatalog(variantStatusSchema),
    products.setVariantStatus,
  );
  router.delete(
    '/products/:productId/variants/:variantId',
    ...mutation,
    validateProductCatalog(productVariantPathSchema, 'params'),
    requireIfMatch,
    products.archiveVariant,
  );

  return router;
}
