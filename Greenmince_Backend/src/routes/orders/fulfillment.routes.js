import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createFulfillmentController } from '../../controllers/orders/fulfillment.controller.js';
import { createAdminFulfillmentsController } from '../../controllers/orders/adminFulfillments.controller.js';
import {
  fulfillmentParamsSchema,
  fulfillmentTransitionSchema,
  productionCommitmentSchema,
  deliveryFailureSchema,
  deliveryRetrySchema,
  deliveryClosureSchema,
  deliveryFinancialResolutionSchema,
  adminFulfillmentQuerySchema,
  adminFulfillmentSummaryQuerySchema,
  deliveryDetailsCorrectionSchema,
  fulfillmentNumberParamsSchema,
} from '../../validations/orders/fulfillment.validation.js';

export function createAdminFulfillmentRoutes({ configuration, service }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const controller = createFulfillmentController({
    service,
    schemas: {
      params: fulfillmentParamsSchema,
      transition: fulfillmentTransitionSchema,
      commitment: productionCommitmentSchema,
      deliveryFailure: deliveryFailureSchema,
      deliveryRetry: deliveryRetrySchema,
      deliveryClosure: deliveryClosureSchema,
      deliveryFinancialResolution: deliveryFinancialResolutionSchema,
      deliveryDetailsCorrection: deliveryDetailsCorrectionSchema,
    },
  });
  const adminController = createAdminFulfillmentsController({
    service,
    schemas: {
      query: adminFulfillmentQuerySchema,
      summaryQuery: adminFulfillmentSummaryQuerySchema,
      numberParams: fulfillmentNumberParamsSchema,
    },
  });
  const admin = (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' });
    return auth.admin(req, res, next);
  };
  const mutation = [admin, ...auth.csrf('session')];
  router.get('/summary', admin, adminController.summary);
  router.get('/by-number/:fulfillmentNumber', admin, adminController.byNumber);
  router.get('/', admin, adminController.list);
  router.patch('/:fulfillmentId/delivery-details', ...mutation, controller.correctDeliveryDetails);
  router.patch('/:fulfillmentId/status', ...mutation, controller.transition);
  router.post('/:fulfillmentId/production-commitment', ...mutation, controller.commitProduction);
  router.post('/:fulfillmentId/delivery-failures', ...mutation, controller.deliveryFailure);
  router.post('/:fulfillmentId/delivery-retries', ...mutation, controller.deliveryRetry);
  router.post('/:fulfillmentId/closure', ...mutation, controller.deliveryClosure);
  router.post(
    '/:fulfillmentId/financial-resolutions',
    ...mutation,
    controller.deliveryFinancialResolution,
  );
  return router;
}
