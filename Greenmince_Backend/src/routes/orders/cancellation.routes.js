import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createCancellationController } from '../../controllers/orders/cancellation.controller.js';

export function createCustomerCancellationRoutes({ configuration, service, schemas }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'customer');
  const controller = createCancellationController({ service, schemas });
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' });
    next();
  });
  router.post(
    '/users/me/purchases/:orderId/cancellations/preview',
    auth.customer,
    ...auth.csrf('session'),
    controller.customerPreview,
  );
  router.post(
    '/users/me/purchases/:orderId/cancellations',
    auth.customer,
    ...auth.csrf('session'),
    controller.customerConfirm,
  );
  return router;
}

export function createAdministratorCancellationRoutes({ configuration, service, schemas }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const controller = createCancellationController({ service, schemas });
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' });
    next();
  });
  router.post(
    '/:orderId/cancellations/preview',
    auth.admin,
    ...auth.csrf('session'),
    controller.administratorPreview,
  );
  router.post(
    '/:orderId/cancellations',
    auth.admin,
    ...auth.csrf('session'),
    controller.administratorConfirm,
  );
  return router;
}
