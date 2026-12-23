import { Router } from 'express';
import { createCatalogPublicController } from '../../controllers/catalog/catalogPublic.controller.js';
import { createCatalogPublicService } from '../../modules/catalog/catalogPublic.service.js';
import { createSchedulingAdminService } from '../../modules/scheduling/schedulingAdmin.service.js';
import { createSchedulingPublicService } from '../../modules/scheduling/schedulingPublic.service.js';
import {
  emptyQuerySchema,
  publicProductQuerySchema,
  publicSlugSchema,
  validateProductCatalog,
} from '../../validations/catalog/catalogProducts.validation.js';
export function createPublicCatalogRoutes({ service, mediaService } = {}) {
  const router = Router();
  let catalogService = service;
  if (!catalogService) {
    const baseCatalog = createCatalogPublicService();
    const scheduling = createSchedulingPublicService({
      schedulingService: createSchedulingAdminService(),
      catalogService: baseCatalog,
    });
    catalogService = createCatalogPublicService({ schedulingService: scheduling });
  }
  const controller = createCatalogPublicController({
    service: catalogService,
  });
  router.get(
    '/categories',
    controller.noStore,
    validateProductCatalog(emptyQuerySchema, 'query'),
    controller.listCategories,
  );
  router.get(
    '/products',
    controller.noStore,
    validateProductCatalog(publicProductQuerySchema, 'query'),
    controller.listProducts,
  );
  router.get(
    '/products/:slug',
    controller.noStore,
    validateProductCatalog(publicSlugSchema, 'params'),
    controller.getProduct,
  );
  if (mediaService) {
    router.get('/media/:assetId', async (request, response) => {
      const result = await mediaService.getPublicMedia(request.params.assetId);
      response.set('Cache-Control', 'public, max-age=0, must-revalidate');
      response.set('X-Content-Type-Options', 'nosniff');
      response.set('Cross-Origin-Resource-Policy', 'cross-origin');
      response.type(result.contentType).send(result.bytes);
    });
  }
  return router;
}
