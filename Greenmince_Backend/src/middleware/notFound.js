import { AppError } from '../utils/AppError.js';

export function notFound(_request, _response, next) {
  next(new AppError('Route not found', 404, 'ROUTE_NOT_FOUND'));
}
