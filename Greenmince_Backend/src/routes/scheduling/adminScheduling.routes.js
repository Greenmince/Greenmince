import { Router } from 'express';
import { createSchedulingAdminController } from '../../controllers/scheduling/schedulingAdmin.controller.js';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createSchedulingAdminService } from '../../modules/scheduling/schedulingAdmin.service.js';
import {
  controlIdParamsSchema,
  controlListQuerySchema,
  controlUpdateSchema,
  effectiveMenuQuerySchema,
  globalControlsSchema,
  menuCreateSchema,
  menuIdParamsSchema,
  menuListQuerySchema,
  menuUpdateSchema,
  menuWithdrawSchema,
  operationalQuerySchema,
  requireSchedulingIfMatch,
  restrictionCreateSchema,
  validateScheduling,
  weekendExceptionUpdateSchema,
  weekendExceptionCreateSchema,
} from '../../validations/scheduling/scheduling.validation.js';

export function createAdminSchedulingRoutes({ configuration, service } = {}) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const scheduling = service ?? createSchedulingAdminService();
  const controller = createSchedulingAdminController({ service: scheduling });
  const admin = (request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    response.set('Pragma', 'no-cache');
    return auth.admin(request, response, next);
  };
  const mutation = [admin, ...auth.csrf('session')];

  router.get(
    '/menus/effective',
    admin,
    validateScheduling(effectiveMenuQuerySchema, 'query'),
    controller.effectiveMenu,
  );
  router.get(
    '/menus',
    admin,
    validateScheduling(menuListQuerySchema, 'query'),
    controller.listMenus,
  );
  router.post('/menus', ...mutation, validateScheduling(menuCreateSchema), controller.createMenu);
  router.get(
    '/menus/:menuId',
    admin,
    validateScheduling(menuIdParamsSchema, 'params'),
    controller.getMenu,
  );
  router.patch(
    '/menus/:menuId',
    ...mutation,
    validateScheduling(menuIdParamsSchema, 'params'),
    requireSchedulingIfMatch,
    validateScheduling(menuUpdateSchema),
    controller.updateMenu,
  );
  router.post(
    '/menus/:menuId/publish',
    ...mutation,
    validateScheduling(menuIdParamsSchema, 'params'),
    requireSchedulingIfMatch,
    controller.publishMenu,
  );
  router.post(
    '/menus/:menuId/withdraw',
    ...mutation,
    validateScheduling(menuIdParamsSchema, 'params'),
    requireSchedulingIfMatch,
    validateScheduling(menuWithdrawSchema),
    controller.withdrawMenu,
  );

  router.get(
    '/controls/effective',
    admin,
    validateScheduling(operationalQuerySchema, 'query'),
    controller.effectiveControls,
  );
  router.get(
    '/controls',
    admin,
    validateScheduling(controlListQuerySchema, 'query'),
    controller.listControls,
  );
  router.get(
    '/controls/:controlId',
    admin,
    validateScheduling(controlIdParamsSchema, 'params'),
    controller.getControl,
  );
  router.put(
    '/controls/global',
    ...mutation,
    requireSchedulingIfMatch,
    validateScheduling(globalControlsSchema),
    controller.setGlobalControls,
  );
  router.post(
    '/controls/restrictions',
    ...mutation,
    validateScheduling(restrictionCreateSchema),
    controller.createRestriction,
  );
  router.patch(
    '/controls/:controlId',
    ...mutation,
    validateScheduling(controlIdParamsSchema, 'params'),
    requireSchedulingIfMatch,
    validateScheduling(controlUpdateSchema),
    controller.updateControl,
  );
  router.post(
    '/controls/weekend-exceptions',
    ...mutation,
    validateScheduling(weekendExceptionCreateSchema),
    controller.createWeekendException,
  );
  router.patch(
    '/controls/weekend-exceptions/:controlId',
    ...mutation,
    validateScheduling(controlIdParamsSchema, 'params'),
    requireSchedulingIfMatch,
    validateScheduling(weekendExceptionUpdateSchema),
    controller.updateWeekendException,
  );

  return router;
}
