import { AppError } from '../../utils/AppError.js';
import { sendSuccess } from '../../utils/successResponse.js';

function parse(schema, value, next) {
  const result = schema.safeParse(value);
  if (!result.success) {
    next(new AppError('Invalid fulfillment query.', 400, 'VALIDATION_ERROR'));
    return null;
  }
  return result.data;
}

export function createAdminFulfillmentsController({ service, schemas }) {
  return {
    list: async (req, res, next) => {
      const query = parse(schemas.query, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Fulfillments retrieved',
        data: await service.list(query),
      });
    },
    byNumber: async (req, res, next) => {
      const params = parse(schemas.numberParams, req.params, next);
      if (!params) return;
      return sendSuccess(res, {
        message: 'Fulfillment retrieved',
        data: await service.detailByNumber(params.fulfillmentNumber),
      });
    },
    summary: async (req, res, next) => {
      const query = parse(schemas.summaryQuery, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Fulfillment summary retrieved',
        data: await service.summary(query),
      });
    },
  };
}
