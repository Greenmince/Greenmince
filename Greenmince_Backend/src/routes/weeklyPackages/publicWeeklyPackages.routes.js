import { Router } from 'express';
import { createWeeklyPackagesController } from '../../controllers/weeklyPackages/weeklyPackages.controller.js';
import { createWeeklyPackagesService } from '../../modules/weeklyPackages/weeklyPackages.service.js';
import {
  packageEligibilitySchema,
  packageIdParamsSchema,
  packageListQuerySchema,
  validateWeeklyPackage,
} from '../../validations/weeklyPackages/weeklyPackages.validation.js';

export function createPublicWeeklyPackagesRoutes({ service } = {}) {
  const router = Router();
  const controller = createWeeklyPackagesController({
    service: service ?? createWeeklyPackagesService(),
  });
  router.get(
    '/',
    controller.noStore,
    validateWeeklyPackage(packageListQuerySchema, 'query'),
    controller.listPublic,
  );
  router.get(
    '/:packageId',
    controller.noStore,
    validateWeeklyPackage(packageIdParamsSchema, 'params'),
    controller.detail,
  );
  router.post(
    '/:packageId/eligibility',
    controller.noStore,
    validateWeeklyPackage(packageIdParamsSchema, 'params'),
    validateWeeklyPackage(packageEligibilitySchema),
    controller.eligibility,
  );
  return router;
}
