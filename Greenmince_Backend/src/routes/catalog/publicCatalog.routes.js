import { Router } from 'express';
import { createCatalogPublicController } from '../../controllers/catalog/catalogPublic.controller.js';
import { createCatalogPublicService } from '../../modules/catalog/catalogPublic.service.js';
import {
  emptyQuerySchema,
  publicProductQuerySchema,
  publicSlugSchema,
  validateProductCatalog,
} from '../../validations/catalog/catalogProducts.validation.js';
export function createPublicCatalogRoutes({ service } = {}) {
  const router = Router();
  const controller = createCatalogPublicController({
    service: service ?? createCatalogPublicService(),
  });
  router.get(
    '/categories',
    validateProductCatalog(emptyQuerySchema, 'query'),
    controller.listCategories,
  );
  router.get(
    '/products',
    validateProductCatalog(publicProductQuerySchema, 'query'),
    controller.listProducts,
  );
  router.get(
    '/products/:slug',
    validateProductCatalog(publicSlugSchema, 'params'),
    controller.getProduct,
  );
  return router;
}
