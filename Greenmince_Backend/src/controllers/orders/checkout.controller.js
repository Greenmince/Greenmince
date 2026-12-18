import { AppError } from '../../utils/AppError.js';
import { sendSuccess } from '../../utils/successResponse.js';

const parse = (schema, value, next) => {
  const result = schema.safeParse(value);
  if (!result.success) {
    next(new AppError('Invalid checkout request.', 400, 'VALIDATION_ERROR'));
    return null;
  }
  return result.data;
};

export function createCheckoutController({ service, schemas }) {
  return {
    review: async (req, res, next) => {
      const input = parse(schemas.checkoutReviewSchema, req.body, next);
      if (!input) return;
      const cartVersion = service.cart.parseVersion(req.get('If-Match'));
      if (!cartVersion)
        throw new AppError(
          'A current cart If-Match version is required.',
          428,
          'CART_VERSION_REQUIRED',
        );
      const data = await service.review(req.auth.user._id, cartVersion);
      return sendSuccess(res, { message: 'Checkout reviewed', data });
    },
    submit: async (req, res, next) => {
      const input = parse(schemas.purchaseSubmissionSchema, req.body, next);
      if (!input) return;
      const key = req.get('Idempotency-Key');
      if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/u.test(key))
        throw new AppError('A valid Idempotency-Key is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
      const data = await service.submit(req.auth.user._id, key, input);
      const accepted = ['accepted', 'confirmed'].includes(data.outcome);
      return sendSuccess(res, {
        statusCode: accepted ? 201 : data.outcome === 'pending_payment' ? 202 : 200,
        message: accepted ? 'Purchase accepted' : 'Purchase status retrieved',
        data,
      });
    },
    active: async (req, res) =>
      sendSuccess(res, {
        message: 'Active purchase retrieved',
        data: await service.getActive(req.auth.user._id),
      }),
    history: async (req, res, next) => {
      const query = parse(schemas.purchaseHistoryQuerySchema, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Purchase history retrieved',
        data: await service.getHistory(req.auth.user._id, query),
      });
    },
    ownedByOrderNumber: async (req, res, next) => {
      const params = parse(schemas.purchaseNumberParamsSchema, req.params, next);
      if (!params) return;
      return sendSuccess(res, {
        message: 'Purchase retrieved',
        data: await service.getOwnedByOrderNumber(req.auth.user._id, params.orderNumber),
      });
    },
    owned: async (req, res, next) => {
      const params = parse(schemas.purchaseParamsSchema, req.params, next);
      if (!params) return;
      return sendSuccess(res, {
        message: 'Purchase retrieved',
        data: await service.getOwned(req.auth.user._id, params.orderId),
      });
    },
    getPaymentPolicy: async (_req, res) =>
      sendSuccess(res, {
        message: 'Payment policy retrieved',
        data: await service.getPaymentPolicy(),
      }),
    updatePaymentPolicy: async (req, res, next) => {
      const input = parse(schemas.paymentPolicyUpdateSchema, req.body, next);
      if (!input) return;
      return sendSuccess(res, {
        message: 'Payment policy updated',
        data: await service.updatePaymentPolicy(input, req.auth.user._id, req.id),
      });
    },
  };
}
