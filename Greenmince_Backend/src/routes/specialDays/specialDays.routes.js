import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createSpecialDaysController } from '../../controllers/specialDays/specialDays.controller.js';
import { createSpecialDaysService } from '../../modules/specialDays/specialDays.service.js';
import {
  specialDayCreateSchema,
  specialDayUpdateSchema,
  specialDayIdSchema,
  specialDayListSchema,
  validateSpecialDay,
} from '../../validations/specialDays/specialDays.validation.js';
import { requireSchedulingIfMatch } from '../../validations/scheduling/scheduling.validation.js';
export function createAdminSpecialDaysRoutes({ configuration, service } = {}) {
  const r = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const ctrl = createSpecialDaysController({ service: service ?? createSpecialDaysService() });
  const admin = (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.set('Pragma', 'no-cache');
    return auth.admin(req, res, next);
  };
  const mut = [admin, ...auth.csrf('session')];
  r.get('/', admin, validateSpecialDay(specialDayListSchema, 'query'), ctrl.listAdmin);
  r.post('/', ...mut, validateSpecialDay(specialDayCreateSchema), ctrl.create);
  r.get('/:specialDayId', admin, validateSpecialDay(specialDayIdSchema, 'params'), ctrl.getAdmin);
  r.patch(
    '/:specialDayId',
    ...mut,
    validateSpecialDay(specialDayIdSchema, 'params'),
    requireSchedulingIfMatch,
    validateSpecialDay(specialDayUpdateSchema),
    ctrl.update,
  );
  r.get(
    '/:specialDayId/preview',
    admin,
    validateSpecialDay(specialDayIdSchema, 'params'),
    ctrl.preview,
  );
  return r;
}
export function createPublicSpecialDaysRoutes({ service } = {}) {
  const r = Router();
  const ctrl = createSpecialDaysController({ service: service ?? createSpecialDaysService() });
  r.get('/', ctrl.listPublic);
  r.get('/:specialDayId', validateSpecialDay(specialDayIdSchema, 'params'), ctrl.detail);
  return r;
}
