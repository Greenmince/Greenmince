import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createCheckoutController } from '../../controllers/orders/checkout.controller.js';
import {
  checkoutReviewSchema,
  paymentPolicyUpdateSchema,
  purchaseParamsSchema,
  purchaseNumberParamsSchema,
  purchaseHistoryQuerySchema,
  purchaseSubmissionSchema,
} from '../../validations/orders/checkout.validation.js';

export function createCustomerCheckoutRoutes({ configuration, service }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'customer');
  const controller = createCheckoutController({
    service,
    schemas: {
      checkoutReviewSchema,
      purchaseSubmissionSchema,
      purchaseParamsSchema,
      purchaseNumberParamsSchema,
      purchaseHistoryQuerySchema,
    },
  });
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache' });
    next();
  });
  router.post(
    '/users/me/checkout/review',
    auth.customer,
    ...auth.csrf('session'),
    controller.review,
  );
  router.post('/users/me/purchases', auth.customer, ...auth.csrf('session'), controller.submit);
  router.get('/users/me/purchases', auth.customer, controller.history);
  router.get('/users/me/purchases/active', auth.customer, controller.active);
  router.get(
    '/users/me/purchases/by-number/:orderNumber',
    auth.customer,
    controller.ownedByOrderNumber,
  );
  router.get('/users/me/purchases/:orderId', auth.customer, controller.owned);
  return router;
}

export function createAdminPaymentPolicyRoutes({ configuration, service }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const controller = createCheckoutController({
    service,
    schemas: { paymentPolicyUpdateSchema },
  });
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache' });
    next();
  });
  router.get('/', auth.admin, controller.getPaymentPolicy);
  router.put('/', auth.admin, ...auth.csrf('session'), controller.updatePaymentPolicy);
  return router;
}
