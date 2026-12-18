import { AppError } from '../../utils/AppError.js';
import { sendSuccess } from '../../utils/successResponse.js';

const parse = (schema, value, next) => {
  const result = schema.safeParse(value);
  if (!result.success) {
    next(new AppError('Invalid cancellation request.', 400, 'VALIDATION_ERROR'));
    return null;
  }
  return result.data;
};

export function createCancellationController({ service, schemas }) {
  return {
    customerPreview: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.customerPreview, req.body, next);
      if (!body) return;
      const request = { ...body, orderId: params.orderId };
      return sendSuccess(res, {
        message: 'Cancellation preview evaluated',
        data: await service.preview(request, req.auth.user._id, 'customer'),
      });
    },
    customerConfirm: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.confirmation, req.body, next);
      if (!body) return;
      const key = req.get('Idempotency-Key');
      if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/u.test(key))
        throw new AppError('A valid Idempotency-Key is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
      const data = await service.confirm(body, req.auth.user._id, 'customer', key);
      return sendSuccess(res, { message: 'Cancellation confirmed', data });
    },
    administratorPreview: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.administratorPreview, req.body, next);
      if (!body) return;
      const request = { ...body, orderId: params.orderId };
      return sendSuccess(res, {
        message: 'Exceptional cancellation preview evaluated',
        data: await service.preview(request, req.auth.user._id, 'admin'),
      });
    },
    administratorConfirm: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.confirmation, req.body, next);
      if (!body) return;
      const key = req.get('Idempotency-Key');
      if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/u.test(key))
        throw new AppError('A valid Idempotency-Key is required.', 400, 'IDEMPOTENCY_KEY_REQUIRED');
      const data = await service.confirm(body, req.auth.user._id, 'admin', key);
      return sendSuccess(res, { message: 'Exceptional cancellation confirmed', data });
    },
  };
}
