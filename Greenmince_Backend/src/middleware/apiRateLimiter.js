import { rateLimit } from 'express-rate-limit';
import { AppError } from '../utils/AppError.js';

export function createApiRateLimiter(configuration) {
  return rateLimit({
    windowMs: configuration.RATE_LIMIT_WINDOW_MS,
    limit: configuration.RATE_LIMIT_MAX_REQUESTS,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler(_request, _response, next) {
      next(new AppError('Too many requests. Please try again later.', 429, 'RATE_LIMIT_EXCEEDED'));
    },
  });
}
