import { AppError } from '../../utils/AppError.js';
import { sendSuccess } from '../../utils/successResponse.js';

const parse = (schema, value, next) => {
  const result = schema.safeParse(value);
  if (!result.success) {
    next(new AppError('Invalid fulfillment operation.', 400, 'VALIDATION_ERROR'));
    return null;
  }
  return result.data;
};

export function createFulfillmentController({ service, schemas }) {
  return {
    transition: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.transition, req.body, next);
      if (!body) return;
      const data = await service.transition({ ...params, ...body }, req.auth.user._id);
      return sendSuccess(res, { message: 'Fulfillment updated', data });
    },
    commitProduction: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.commitment, req.body, next);
      if (!body) return;
      const data = await service.commitProduction({ ...params, ...body }, req.auth.user._id);
      return sendSuccess(res, { message: 'Production demand committed', data });
    },
    deliveryFailure: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.deliveryFailure, req.body, next);
      if (!body) return;
      const data = await service.recordDeliveryFailure({ ...params, ...body }, req.auth.user._id);
      return sendSuccess(res, { message: 'Delivery failure recorded', data });
    },
    deliveryRetry: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.deliveryRetry, req.body, next);
      if (!body) return;
      const data = await service.retryDelivery({ ...params, ...body }, req.auth.user._id);
      return sendSuccess(res, { message: 'Delivery retry authorized', data });
    },
    deliveryClosure: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.deliveryClosure, req.body, next);
      if (!body) return;
      const data = await service.closeDelivery({ ...params, ...body }, req.auth.user._id);
      return sendSuccess(res, { message: 'Delivery closed as unfulfilled', data });
    },
    deliveryFinancialResolution: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.deliveryFinancialResolution, req.body, next);
      if (!body) return;
      const data = await service.resolveDeliveryFinancials(
        { ...params, ...body },
        req.auth.user._id,
      );
      return sendSuccess(res, { message: 'Delivery financial resolution recorded', data });
    },
    correctDeliveryDetails: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      const body = parse(schemas.deliveryDetailsCorrection, req.body, next);
      if (!body) return;
      const data = await service.correctDeliveryDetails({ ...params, ...body }, req.auth.user._id);
      return sendSuccess(res, { message: 'Fulfillment delivery details corrected', data });
    },
  };
}
