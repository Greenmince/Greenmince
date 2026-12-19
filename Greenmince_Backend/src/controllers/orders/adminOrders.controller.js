import { AppError } from '../../utils/AppError.js';
import { sendSuccess } from '../../utils/successResponse.js';

function parse(schema, value, next) {
  const result = schema.safeParse(value);
  if (!result.success) {
    next(new AppError('Invalid purchase query.', 400, 'VALIDATION_ERROR'));
    return null;
  }
  return result.data;
}

export function createAdminOrdersController({ service, schemas }) {
  return {
    list: async (req, res, next) => {
      const query = parse(schemas.query, req.query, next);
      if (!query) return;
      return sendSuccess(res, { message: 'Purchases retrieved', data: await service.list(query) });
    },
    detail: async (req, res, next) => {
      const params = parse(schemas.params, req.params, next);
      if (!params) return;
      return sendSuccess(res, {
        message: 'Purchase retrieved',
        data: await service.detail(params.orderId),
      });
    },
    byNumber: async (req, res, next) => {
      const params = parse(schemas.numberParams, req.params, next);
      if (!params) return;
      return sendSuccess(res, {
        message: 'Purchase retrieved',
        data: await service.byNumber(params.orderNumber),
      });
    },
    summary: async (req, res, next) => {
      const query = parse(schemas.summaryQuery, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Purchase summary retrieved',
        data: await service.summary(query),
      });
    },
  };
}
