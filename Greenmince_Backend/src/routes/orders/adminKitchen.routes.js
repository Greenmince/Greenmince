import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createAdminKitchenController } from '../../controllers/orders/adminKitchen.controller.js';
import {
  adminKitchenIngredientsQuerySchema,
  adminKitchenProductionQuerySchema,
} from '../../validations/orders/adminKitchen.validation.js';

export function createAdminKitchenRoutes({ configuration, service }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const controller = createAdminKitchenController({
    service,
    querySchema: adminKitchenProductionQuerySchema,
    ingredientQuerySchema: adminKitchenIngredientsQuerySchema,
  });
  const admin = (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' });
    return auth.admin(req, res, next);
  };
  router.get('/production', admin, controller.production);
  router.get('/ingredients', admin, controller.ingredients);
  return router;
}
