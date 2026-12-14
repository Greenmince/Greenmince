import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { AppError } from '../../utils/AppError.js';
import { createDeliveryController } from '../../controllers/delivery/delivery.controller.js';
import { addressParamsSchema } from '../../validations/addresses/customerAddresses.validation.js';
import {
  deliveryConfigurationSchema,
  deliveryPreviewSchema,
  emptyDeliveryRequestSchema,
} from '../../validations/delivery/delivery.validation.js';

function validate(schema, location = 'body') {
  return (request, _response, next) => {
    const parsed = schema.safeParse(location === 'params' ? request.params : (request.body ?? {}));
    if (!parsed.success) {
      next(new AppError('Invalid delivery request.', 400, 'VALIDATION_ERROR'));
      return;
    }
    if (location === 'params') request.validatedParams = parsed.data;
    else request.validatedBody = parsed.data;
    next();
  };
}

function requireIfMatch(request, _response, next) {
  const value = request.get('If-Match');
  const match = typeof value === 'string' ? /^"(0|[1-9]\d{0,15})"$/u.exec(value) : null;
  if (!match) {
    next(
      new AppError(
        value === undefined ? 'If-Match is required.' : 'If-Match must be a strong quoted version.',
        value === undefined ? 428 : 400,
        value === undefined ? 'PRECONDITION_REQUIRED' : 'INVALID_PRECONDITION',
      ),
    );
    return;
  }
  request.expectedVersion = Number(match[1]);
  next();
}

function privateNoStore(_request, response, next) {
  response.set('Cache-Control', 'private, no-store').set('Pragma', 'no-cache');
  next();
}

export function createAdminDeliveryRoutes({ configuration, service }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const controller = createDeliveryController({ service });
  const admin = [privateNoStore, auth.admin];
  const mutation = [...admin, ...auth.csrf('session')];
  router.get('/configuration', ...admin, controller.getConfiguration);
  router.put(
    '/configuration',
    ...mutation,
    requireIfMatch,
    validate(deliveryConfigurationSchema),
    controller.replaceConfiguration,
  );
  router.post(
    '/configuration/preview',
    ...mutation,
    validate(deliveryPreviewSchema),
    controller.preview,
  );
  return router;
}

export function createCustomerDeliveryEstimateRoutes({ configuration, service }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'customer');
  const controller = createDeliveryController({ service });
  router.use(privateNoStore);
  router.post(
    '/users/me/addresses/:addressId/delivery-estimate',
    auth.customer,
    validate(addressParamsSchema, 'params'),
    ...auth.csrf('session'),
    validate(emptyDeliveryRequestSchema),
    controller.estimate,
  );
  return router;
}
