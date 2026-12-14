import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { validateEnvironment } from './config/env.js';
import { isDatabaseConnected } from './config/database.js';
import { createLogger } from './config/logger.js';
import { createApiRateLimiter } from './middleware/apiRateLimiter.js';
import { createCorsMiddleware } from './middleware/cors.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createHttpLogger } from './middleware/httpLogger.js';
import { notFound } from './middleware/notFound.js';
import { requestId } from './middleware/requestId.js';
import { AppError } from './utils/AppError.js';
import { sendSuccess } from './utils/successResponse.js';
import {
  createAdminAuthRoutes,
  createAuthRoutes,
  createProfileRoutes,
} from './routes/auth/auth.routes.js';
import { createAdminCatalogRoutes } from './routes/catalog/adminCatalog.routes.js';
import { createPublicCatalogRoutes } from './routes/catalog/publicCatalog.routes.js';
import { createAdminSchedulingRoutes } from './routes/scheduling/adminScheduling.routes.js';
import { createPublicSchedulingRoutes } from './routes/scheduling/publicScheduling.routes.js';
import { createCatalogPublicService } from './modules/catalog/catalogPublic.service.js';
import { createSchedulingAdminService } from './modules/scheduling/schedulingAdmin.service.js';
import { createSchedulingPublicService } from './modules/scheduling/schedulingPublic.service.js';

const defaultConfiguration = validateEnvironment({});

export function createApp({
  configuration = defaultConfiguration,
  databaseConnected = isDatabaseConnected,
  shuttingDown = () => false,
  startupReady = () => true,
  logger,
  httpLogger,
  apiRateLimiter,
  authService,
} = {}) {
  const app = express();
  const appLogger =
    logger ??
    createLogger({
      level: configuration.LOG_LEVEL,
      enabled: process.env.NODE_ENV !== 'test' && configuration.NODE_ENV !== 'test',
    });
  const requestLogger = httpLogger ?? createHttpLogger(appLogger);
  const limiter = apiRateLimiter ?? createApiRateLimiter(configuration);

  app.disable('x-powered-by');
  app.use(requestId);
  app.use(requestLogger);
  app.use(helmet());
  app.use(createCorsMiddleware(configuration));

  app.get('/api/v1/health', (request, response) => {
    response.status(200).json({
      status: 'ok',
      service: 'greenmince-backend',
    });
  });

  app.get('/api/v1/ready', (request, response, next) => {
    if (!startupReady() || shuttingDown() || !databaseConnected()) {
      next(new AppError('Service unavailable', 503, 'SERVICE_NOT_READY'));
      return;
    }

    sendSuccess(response, {
      message: 'Service ready',
      data: { status: 'ready' },
    });
  });

  app.use('/api/v1', limiter);

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  const catalogDataService = createCatalogPublicService();
  const schedulingDataService = createSchedulingAdminService();
  const publicSchedulingService = createSchedulingPublicService({
    schedulingService: schedulingDataService,
    catalogService: catalogDataService,
  });
  app.use(
    '/api/v1/catalog',
    createPublicCatalogRoutes({
      service: createCatalogPublicService({ schedulingService: publicSchedulingService }),
    }),
  );
  app.use('/api/v1/scheduling', createPublicSchedulingRoutes({ service: publicSchedulingService }));
  if (configuration.AUTH_ENABLED && configuration.auth?.enabled) {
    app.use('/api/v1/auth', createAuthRoutes({ configuration, service: authService }));
    app.use('/api/v1/admin/auth', createAdminAuthRoutes({ configuration, service: authService }));
    app.use('/api/v1/admin', createAdminCatalogRoutes({ configuration }));
    app.use('/api/v1/admin/scheduling', createAdminSchedulingRoutes({ configuration }));
    app.use('/api/v1', createProfileRoutes({ configuration, service: authService }));
  }
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
