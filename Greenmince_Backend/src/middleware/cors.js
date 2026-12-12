import cors from 'cors';
import { AppError } from '../utils/AppError.js';

export function createCorsMiddleware(configuration) {
  const allowedOrigins = new Set(configuration.CORS_ORIGINS);

  return cors({
    exposedHeaders: ['ETag'],
    origin(origin, callback) {
      if (origin === undefined || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }

      callback(new AppError('Origin not allowed', 403, 'CORS_ORIGIN_NOT_ALLOWED'));
    },
    credentials: true,
  });
}
