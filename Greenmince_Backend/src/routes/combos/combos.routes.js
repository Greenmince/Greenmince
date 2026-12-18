import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import {
  createComboOffersController,
  createCapacityLimitsController,
} from '../../controllers/combos/combos.controller.js';
import { createComboOffersService } from '../../modules/combos/comboOffers.service.js';
import { createCapacityLimitsService } from '../../modules/combos/capacityLimits.service.js';
import {
  comboCreateSchema,
  comboUpdateSchema,
  comboIdParamsSchema,
  comboListQuerySchema,
  comboPublicQuerySchema,
  capacityCreateSchema,
  capacityUpdateSchema,
  capacityIdParamsSchema,
  capacityListQuerySchema,
  capacityDemandQuerySchema,
  validateCombo,
} from '../../validations/combos/combos.validation.js';
import { requireSchedulingIfMatch } from '../../validations/scheduling/scheduling.validation.js';

export function createAdminComboOfferRoutes({ configuration, service } = {}) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const ctl = createComboOffersController({ service: service ?? createComboOffersService() });
  const admin = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store').set('Pragma', 'no-cache');
    return auth.admin(req, res, next);
  };
  const mutation = [admin, ...auth.csrf('session')];
  router.get('/', admin, validateCombo(comboListQuerySchema, 'query'), ctl.listAdmin);
  router.post('/', ...mutation, validateCombo(comboCreateSchema), ctl.create);
  router.get('/:comboId', admin, validateCombo(comboIdParamsSchema, 'params'), ctl.getAdmin);
  router.patch(
    '/:comboId',
    ...mutation,
    validateCombo(comboIdParamsSchema, 'params'),
    requireSchedulingIfMatch,
    validateCombo(comboUpdateSchema),
    ctl.update,
  );
  router.get('/:comboId/preview', admin, validateCombo(comboIdParamsSchema, 'params'), ctl.preview);
  return router;
}
export function createPublicComboOfferRoutes({ service } = {}) {
  const router = Router();
  const ctl = createComboOffersController({ service: service ?? createComboOffersService() });
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
    delete req.headers['if-none-match'];
    next();
  });
  router.get('/', validateCombo(comboPublicQuerySchema, 'query'), ctl.listPublic);
  router.get(
    '/:comboId',
    validateCombo(comboIdParamsSchema, 'params'),
    validateCombo(comboPublicQuerySchema, 'query'),
    ctl.detail,
  );
  router.get(
    '/:comboId/availability',
    validateCombo(comboIdParamsSchema, 'params'),
    validateCombo(comboPublicQuerySchema, 'query'),
    ctl.availability,
  );
  return router;
}
export function createAdminCapacityLimitRoutes({ configuration, service } = {}) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const ctl = createCapacityLimitsController({ service: service ?? createCapacityLimitsService() });
  const admin = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store').set('Pragma', 'no-cache');
    return auth.admin(req, res, next);
  };
  const mutation = [admin, ...auth.csrf('session')];
  router.get('/', admin, validateCombo(capacityListQuerySchema, 'query'), ctl.list);
  router.get('/demand', admin, validateCombo(capacityDemandQuerySchema, 'query'), ctl.demand);
  router.post('/', ...mutation, validateCombo(capacityCreateSchema), ctl.create);
  router.get('/:limitId', admin, validateCombo(capacityIdParamsSchema, 'params'), ctl.get);
  router.patch(
    '/:limitId',
    ...mutation,
    validateCombo(capacityIdParamsSchema, 'params'),
    requireSchedulingIfMatch,
    validateCombo(capacityUpdateSchema),
    ctl.update,
  );
  return router;
}
