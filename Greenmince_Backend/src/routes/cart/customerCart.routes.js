import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { AppError } from '../../utils/AppError.js';
import { sendSuccess } from '../../utils/successResponse.js';
import {
  addDailyCartSchema,
  cartLineParamsSchema,
  patchCartLineSchema,
  addWeeklyCartSchema,
  weeklyReviewSchema,
  addComboCartSchema,
  comboReviewSchema,
  cartActivitySchema,
  commercialReviewSchema,
  commercialAcknowledgmentSchema,
  reschedulePreviewSchema,
  rescheduleConfirmationSchema,
  cartAddressSelectionSchema,
  deliveryChargeAcknowledgmentSchema,
} from '../../validations/cart/cart.validation.js';
import { createCartService } from '../../modules/cart/cart.service.js';

export function createCustomerCartRoutes({ configuration, service = createCartService() }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'customer');
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Pragma: 'no-cache' });
    next();
  });
  const validate =
    (schema, location = 'body') =>
    (req, _res, next) => {
      const result = schema.safeParse(location === 'params' ? req.params : (req.body ?? {}));
      if (!result.success)
        return next(new AppError('Invalid cart request.', 400, 'VALIDATION_ERROR'));
      req[location === 'params' ? 'validatedParams' : 'validatedBody'] = result.data;
      return next();
    };
  const expectedVersion = (req) => {
    const version = service.parseVersion(req.get('If-Match'));
    if (!version)
      throw new AppError(
        'A current cart If-Match version is required.',
        428,
        'CART_VERSION_REQUIRED',
      );
    return version;
  };
  const requestId = (req) => {
    const value = req.get('Idempotency-Key');
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/u.test(value))
      throw new AppError('A valid Idempotency-Key is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
    return value;
  };
  const respond = (res, data, message, statusCode = 200) => {
    const etag = data.cartId
      ? `"${data.cartId}:${data.version}"`
      : `"absent:${data.emptyPreconditionIssuedAt}"`;
    res.set('ETag', etag);
    return sendSuccess(res, { statusCode, message, data });
  };

  router.get('/users/me/cart', auth.customer, async (req, res) => {
    const activity = req.get('X-Cart-Activity');
    if (activity === 'explicit')
      throw new AppError(
        'Explicit activity requires the protected activity operation.',
        400,
        'EXPLICIT_ACTIVITY_REQUIRES_POST',
      );
    if (activity !== undefined && activity !== 'passive')
      throw new AppError('Invalid cart activity mode.', 400, 'INVALID_CART_ACTIVITY');
    return respond(res, await service.get(req.auth.user._id), 'Cart retrieved');
  });
  router.post(
    '/users/me/cart/activity',
    auth.customer,
    ...auth.csrf('session'),
    validate(cartActivitySchema),
    async (req, res) =>
      respond(
        res,
        await service.recordActivity(req.auth.user._id, expectedVersion(req), requestId(req)),
        'Cart activity recorded',
      ),
  );
  router.post(
    '/users/me/cart/daily',
    auth.customer,
    ...auth.csrf('session'),
    validate(addDailyCartSchema),
    async (req, res) => {
      const data = await service.addDaily(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedBody,
      );
      return respond(res, data, 'Cart item added', 201);
    },
  );
  router.post(
    '/users/me/cart/weekly/review',
    auth.customer,
    ...auth.csrf('session'),
    validate(weeklyReviewSchema),
    async (req, res) => {
      return sendSuccess(res, {
        message: 'Weekly package reviewed',
        data: await service.weeklyReview(req.validatedBody),
      });
    },
  );
  router.post(
    '/users/me/cart/weekly',
    auth.customer,
    ...auth.csrf('session'),
    validate(addWeeklyCartSchema),
    async (req, res) => {
      const data = await service.addWeekly(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedBody,
      );
      return respond(res, data, 'Weekly package added', 201);
    },
  );
  router.post(
    '/users/me/cart/combos/review',
    auth.customer,
    ...auth.csrf('session'),
    validate(comboReviewSchema),
    async (req, res) => {
      return sendSuccess(res, {
        message: 'Combo offer reviewed',
        data: await service.comboReview(req.validatedBody),
      });
    },
  );
  router.post(
    '/users/me/cart/combos',
    auth.customer,
    ...auth.csrf('session'),
    validate(addComboCartSchema),
    async (req, res) => {
      const data = await service.addCombo(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedBody,
      );
      return respond(res, data, 'Combo offer added', 201);
    },
  );
  router.patch(
    '/users/me/cart/lines/:lineId',
    auth.customer,
    ...auth.csrf('session'),
    validate(cartLineParamsSchema, 'params'),
    validate(patchCartLineSchema),
    async (req, res) => {
      const data = await service.changeLine(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedParams.lineId,
        req.validatedBody,
      );
      return respond(res, data, 'Cart item updated');
    },
  );
  router.delete(
    '/users/me/cart/lines/:lineId',
    auth.customer,
    ...auth.csrf('session'),
    validate(cartLineParamsSchema, 'params'),
    validate(cartActivitySchema),
    async (req, res) => {
      const data = await service.removeLine(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedParams.lineId,
      );
      return respond(res, data, 'Cart item removed');
    },
  );
  router.delete(
    '/users/me/cart',
    auth.customer,
    ...auth.csrf('session'),
    validate(cartActivitySchema),
    async (req, res) => {
      const data = await service.clear(req.auth.user._id, expectedVersion(req), requestId(req));
      return respond(res, data, 'Cart cleared');
    },
  );

  router.post(
    '/users/me/cart/commercial-review',
    auth.customer,
    ...auth.csrf('session'),
    validate(commercialReviewSchema),
    async (req, res) => {
      const data = await service.commercialReview(
        req.auth.user._id,
        expectedVersion(req),
        req.validatedBody.lineIds,
      );
      res.set('ETag', `"${data.cartId}:${data.version}"`);
      return sendSuccess(res, { message: 'Current commercial details reviewed', data });
    },
  );
  router.post(
    '/users/me/cart/commercial-acknowledgments',
    auth.customer,
    ...auth.csrf('session'),
    validate(commercialAcknowledgmentSchema),
    async (req, res) => {
      const data = await service.acknowledgeCommercial(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedBody.acknowledgments,
      );
      return respond(res, data, 'Commercial details acknowledged');
    },
  );
  router.post(
    '/users/me/cart/reschedule/preview',
    auth.customer,
    ...auth.csrf('session'),
    validate(reschedulePreviewSchema),
    async (req, res) => {
      const data = await service.previewReschedule(
        req.auth.user._id,
        expectedVersion(req),
        req.validatedBody.selections,
      );
      res.set('ETag', `"${data.cartId}:${data.version}"`);
      return sendSuccess(res, { message: 'Rescheduling options reviewed', data });
    },
  );
  router.post(
    '/users/me/cart/reschedule',
    auth.customer,
    ...auth.csrf('session'),
    validate(rescheduleConfirmationSchema),
    async (req, res) => {
      const data = await service.confirmReschedule(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedBody.selections,
      );
      return respond(res, data, 'Cart selections rescheduled');
    },
  );
  router.put(
    '/users/me/cart/address',
    auth.customer,
    ...auth.csrf('session'),
    validate(cartAddressSelectionSchema),
    async (req, res) => {
      const data = await service.selectAddress(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedBody.addressId,
      );
      return respond(res, data, 'Delivery address selected');
    },
  );
  router.delete(
    '/users/me/cart/address',
    auth.customer,
    ...auth.csrf('session'),
    validate(cartActivitySchema),
    async (req, res) => {
      const data = await service.clearAddress(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
      );
      return respond(res, data, 'Delivery address cleared');
    },
  );
  router.post(
    '/users/me/cart/delivery-estimate',
    auth.customer,
    ...auth.csrf('session'),
    validate(cartActivitySchema),
    async (req, res) => {
      const result = await service.estimateDelivery(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
      );
      const etag = result.cart.cartId
        ? `"${result.cart.cartId}:${result.cart.version}"`
        : `"absent:${result.cart.emptyPreconditionIssuedAt}"`;
      res.set('ETag', etag);
      return sendSuccess(res, {
        message: 'Delivery estimate evaluated',
        data: { ...result.cart, deliveryEstimate: result.estimate },
      });
    },
  );
  router.post(
    '/users/me/cart/delivery-acknowledgment',
    auth.customer,
    ...auth.csrf('session'),
    validate(deliveryChargeAcknowledgmentSchema),
    async (req, res) => {
      const data = await service.acknowledgeDeliveryCharges(
        req.auth.user._id,
        expectedVersion(req),
        requestId(req),
        req.validatedBody.revision,
      );
      return respond(res, data, 'Delivery charges acknowledged');
    },
  );
  router.post(
    '/users/me/cart/readiness',
    auth.customer,
    ...auth.csrf('session'),
    validate(cartActivitySchema),
    async (req, res) => {
      const data = await service.readiness(req.auth.user._id, expectedVersion(req));
      return respond(res, data, 'Cart readiness evaluated');
    },
  );
  return router;
}
