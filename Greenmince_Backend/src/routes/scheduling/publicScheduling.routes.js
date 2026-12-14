import { Router } from 'express';
import { createCatalogPublicService } from '../../modules/catalog/catalogPublic.service.js';
import { createSchedulingAdminService } from '../../modules/scheduling/schedulingAdmin.service.js';
import { createSchedulingPublicController } from '../../controllers/scheduling/schedulingPublic.controller.js';
import { createSchedulingPublicService } from '../../modules/scheduling/schedulingPublic.service.js';
import {
  publicAvailabilityParamsSchema,
  publicAvailabilityQuerySchema,
  publicMenuQuerySchema,
  publicStatusQuerySchema,
  validatePublicScheduling,
} from '../../validations/scheduling/schedulingPublic.validation.js';

export function createPublicSchedulingRoutes({ service } = {}) {
  const router = Router();
  const defaultService =
    service ??
    createSchedulingPublicService({
      schedulingService: createSchedulingAdminService(),
      catalogService: createCatalogPublicService(),
    });
  const controller = createSchedulingPublicController({ service: defaultService });
  router.get(
    '/status',
    controller.noStore,
    validatePublicScheduling(publicStatusQuerySchema),
    controller.status,
  );
  router.get(
    '/menu',
    controller.noStore,
    validatePublicScheduling(publicMenuQuerySchema),
    controller.menu,
  );
  router.get(
    '/availability/:productId/:variantId',
    controller.noStore,
    validatePublicScheduling(publicAvailabilityParamsSchema, 'params'),
    validatePublicScheduling(publicAvailabilityQuerySchema),
    controller.availability,
  );
  return router;
}
