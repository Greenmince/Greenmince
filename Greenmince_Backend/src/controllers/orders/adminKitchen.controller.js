import { AppError } from '../../utils/AppError.js';
import { sendSuccess } from '../../utils/successResponse.js';

export function createAdminKitchenController({ service, querySchema, ingredientQuerySchema }) {
  const report = (method, message, schema) => async (req, res, next) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      next(new AppError('Invalid kitchen report query.', 400, 'VALIDATION_ERROR'));
      return;
    }
    return sendSuccess(res, {
      message,
      data: await service[method](parsed.data),
    });
  };
  return {
    production: report('production', 'Kitchen production retrieved', querySchema),
    ingredients: report(
      'ingredients',
      'Kitchen ingredient requirements retrieved',
      ingredientQuerySchema,
    ),
  };
}
