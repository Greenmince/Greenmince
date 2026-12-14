import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { AppError } from '../../utils/AppError.js';
import { createCustomerAddressesService } from '../../modules/addresses/customerAddresses.service.js';
import {
  addressCreateSchema,
  addressParamsSchema,
  addressPatchSchema,
} from '../../validations/addresses/customerAddresses.validation.js';
import { sendSuccess } from '../../utils/successResponse.js';

export function createCustomerAddressesRoutes({
  configuration,
  service = createCustomerAddressesService(),
}) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'customer');
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    res.set('Pragma', 'no-cache');
    next();
  });
  const etag = (res, result) => res.set('ETag', `"${result.version}"`);
  const validate =
    (schema, location = 'body') =>
    (req, _res, next) => {
      const parsed = schema.safeParse(location === 'params' ? req.params : (req.body ?? {}));
      if (!parsed.success)
        return next(new AppError('Invalid address request.', 400, 'VALIDATION_ERROR'));
      req[location === 'params' ? 'validatedParams' : 'validatedBody'] = parsed.data;
      return next();
    };
  router.get('/users/me/addresses', auth.customer, async (req, res) => {
    const result = await service.list(req.auth.user._id);
    etag(res, result);
    return sendSuccess(res, { message: 'Addresses retrieved', data: result });
  });
  router.post(
    '/users/me/addresses',
    auth.customer,
    ...auth.csrf('session'),
    validate(addressCreateSchema),
    async (req, res) => {
      const result = await service.create(
        req.auth.user._id,
        req.get('If-Match'),
        req.validatedBody,
      );
      etag(res, result);
      return sendSuccess(res, { statusCode: 201, message: 'Address created', data: result });
    },
  );
  router.get(
    '/users/me/addresses/:addressId',
    auth.customer,
    validate(addressParamsSchema, 'params'),
    async (req, res) => {
      const result = await service.get(req.auth.user._id, req.validatedParams.addressId);
      res.set('ETag', `"${result.version}"`);
      return sendSuccess(res, { message: 'Address retrieved', data: result });
    },
  );
  router.patch(
    '/users/me/addresses/:addressId',
    auth.customer,
    ...auth.csrf('session'),
    validate(addressParamsSchema, 'params'),
    validate(addressPatchSchema),
    async (req, res) => {
      const result = await service.patch(
        req.auth.user._id,
        req.validatedParams.addressId,
        req.get('If-Match'),
        req.validatedBody,
      );
      etag(res, result);
      return sendSuccess(res, { message: 'Address updated', data: result });
    },
  );
  router.delete(
    '/users/me/addresses/:addressId',
    auth.customer,
    ...auth.csrf('session'),
    validate(addressParamsSchema, 'params'),
    async (req, res) => {
      const result = await service.remove(
        req.auth.user._id,
        req.validatedParams.addressId,
        req.get('If-Match'),
      );
      etag(res, result);
      return sendSuccess(res, { message: 'Address deleted', data: result });
    },
  );
  router.put(
    '/users/me/addresses/:addressId/default',
    auth.customer,
    ...auth.csrf('session'),
    validate(addressParamsSchema, 'params'),
    async (req, res) => {
      const result = await service.setDefault(
        req.auth.user._id,
        req.validatedParams.addressId,
        req.get('If-Match'),
      );
      etag(res, result);
      return sendSuccess(res, { message: 'Default address updated', data: result });
    },
  );
  return router;
}
