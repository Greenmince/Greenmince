import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createWeeklyPackagesController } from '../../controllers/weeklyPackages/weeklyPackages.controller.js';
import { createWeeklyPackagesService } from '../../modules/weeklyPackages/weeklyPackages.service.js';
import {
  packageCreateSchema,
  packageIdParamsSchema,
  packageListQuerySchema,
  packageUpdateSchema,
  validateWeeklyPackage,
} from '../../validations/weeklyPackages/weeklyPackages.validation.js';
import { requireSchedulingIfMatch } from '../../validations/scheduling/scheduling.validation.js';

export function createAdminWeeklyPackagesRoutes({ configuration, service } = {}) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const admin = (request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    response.set('Pragma', 'no-cache');
    return auth.admin(request, response, next);
  };
  const mutation = [admin, ...auth.csrf('session')];
  const controller = createWeeklyPackagesController({
    service: service ?? createWeeklyPackagesService(),
  });
  router.get('/', admin, validateWeeklyPackage(packageListQuerySchema), controller.listAdmin);
  router.post('/', ...mutation, validateWeeklyPackage(packageCreateSchema), controller.create);
  router.get(
    '/:packageId',
    admin,
    validateWeeklyPackage(packageIdParamsSchema, 'params'),
    controller.getAdmin,
  );
  router.patch(
    '/:packageId',
    ...mutation,
    validateWeeklyPackage(packageIdParamsSchema, 'params'),
    requireSchedulingIfMatch,
    validateWeeklyPackage(packageUpdateSchema),
    controller.update,
  );
  router.get(
    '/:packageId/preview',
    admin,
    validateWeeklyPackage(packageIdParamsSchema, 'params'),
    controller.preview,
  );
  return router;
}
