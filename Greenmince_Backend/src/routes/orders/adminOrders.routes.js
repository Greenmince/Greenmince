import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createAdminOrdersController } from '../../controllers/orders/adminOrders.controller.js';
import {
  adminOrderParamsSchema,
  adminOrderNumberParamsSchema,
  adminOrdersQuerySchema,
  adminOrderSummaryQuerySchema,
} from '../../validations/orders/adminOrders.validation.js';

export function createAdminOrdersRoutes({ configuration, service }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const controller = createAdminOrdersController({
    service,
    schemas: {
      params: adminOrderParamsSchema,
      numberParams: adminOrderNumberParamsSchema,
      query: adminOrdersQuerySchema,
      summaryQuery: adminOrderSummaryQuerySchema,
    },
  });
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' });
    next();
  });
  router.get('/summary', auth.admin, controller.summary);
  router.get('/by-number/:orderNumber', auth.admin, controller.byNumber);
  router.get('/', auth.admin, controller.list);
  router.get('/:orderId', auth.admin, controller.detail);
  return router;
}
