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
import { createAdminWeeklyPackagesRoutes } from './routes/weeklyPackages/adminWeeklyPackages.routes.js';
import { createPublicWeeklyPackagesRoutes } from './routes/weeklyPackages/publicWeeklyPackages.routes.js';
import { createWeeklyPackagesService } from './modules/weeklyPackages/weeklyPackages.service.js';
import {
  createAdminSpecialDaysRoutes,
  createPublicSpecialDaysRoutes,
} from './routes/specialDays/specialDays.routes.js';
import { createSpecialDaysService } from './modules/specialDays/specialDays.service.js';
import {
  createAdminCapacityLimitRoutes,
  createAdminComboOfferRoutes,
  createPublicComboOfferRoutes,
} from './routes/combos/combos.routes.js';
import { createComboOffersService } from './modules/combos/comboOffers.service.js';
import { createCapacityLimitsService } from './modules/combos/capacityLimits.service.js';
import { createCatalogPublicService } from './modules/catalog/catalogPublic.service.js';
import { createCatalogMediaService } from './modules/catalog/catalogMedia.service.js';
import { createSchedulingAdminService } from './modules/scheduling/schedulingAdmin.service.js';
import { createSchedulingPublicService } from './modules/scheduling/schedulingPublic.service.js';
import { createCustomerAddressesRoutes } from './routes/addresses/customerAddresses.routes.js';
import { createCustomerAddressesService } from './modules/addresses/customerAddresses.service.js';
import {
  createAdminDeliveryRoutes,
  createCustomerDeliveryEstimateRoutes,
} from './routes/delivery/delivery.routes.js';
import { createDeliveryService } from './modules/delivery/delivery.service.js';
import { createCustomerCartRoutes } from './routes/cart/customerCart.routes.js';
import { createCartService } from './modules/cart/cart.service.js';
import { createCheckoutService } from './modules/orders/checkout.service.js';
import {
  createAdminPaymentPolicyRoutes,
  createCustomerCheckoutRoutes,
} from './routes/orders/checkout.routes.js';
import { createAdminFulfillmentRoutes } from './routes/orders/fulfillment.routes.js';
import { createFulfillmentLifecycleService } from './modules/orders/fulfillmentLifecycle.service.js';
import { createFulfillmentOperationsService } from './modules/orders/fulfillmentOperations.service.js';
import { createAdminFulfillmentsService } from './modules/orders/adminFulfillments.service.js';
import { createAdminOrdersService } from './modules/orders/adminOrders.service.js';
import { createAdminOrdersRoutes } from './routes/orders/adminOrders.routes.js';
import { createAdminKitchenRoutes } from './routes/orders/adminKitchen.routes.js';
import { createAdminKitchenService } from './modules/orders/adminKitchen.service.js';
import { createAdminReportsService } from './modules/reports/adminReports.service.js';
import { createAdminReportsRoutes } from './routes/reports/adminReports.routes.js';
import { createCancellationService } from './modules/orders/cancellation.service.js';
import {
  createAdministratorCancellationRoutes,
  createCustomerCancellationRoutes,
} from './routes/orders/cancellation.routes.js';
import {
  administratorCancellationPreviewSchema,
  cancellationConfirmationSchema,
  cancellationParamsSchema,
  customerCancellationPreviewSchema,
} from './validations/orders/cancellation.validation.js';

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
  cartService: suppliedCartService,
  deliveryService,
  addressService,
  distanceProvider,
  checkoutService: suppliedCheckoutService,
  fulfillmentLifecycleService: suppliedFulfillmentLifecycleService,
  fulfillmentOperationsService: suppliedFulfillmentOperationsService,
  cancellationService: suppliedCancellationService,
  onlineProviderReady = false,
  financialConfiguration,
  onCheckoutService,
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
  const weeklyPackagesService = createWeeklyPackagesService({
    schedulingService: schedulingDataService,
    catalogService: catalogDataService,
  });
  const specialDaysService = createSpecialDaysService({
    schedulingService: schedulingDataService,
    catalogService: catalogDataService,
  });
  const comboOffersService = createComboOffersService({
    schedulingService: schedulingDataService,
    catalogService: catalogDataService,
  });
  const customerAddressesService = addressService ?? createCustomerAddressesService();
  const deliveryDataService =
    deliveryService ?? createDeliveryService({ ...(distanceProvider ? { distanceProvider } : {}) });
  const cartService =
    suppliedCartService ??
    createCartService({
      schedulingService: publicSchedulingService,
      weeklyPackagesService,
      comboOffersService,
      addressesService: customerAddressesService,
      deliveryService: deliveryDataService,
    });
  const checkoutService =
    suppliedCheckoutService ??
    createCheckoutService({
      cartService,
      deliveryService: deliveryDataService,
      onlineProviderReady,
      ...(financialConfiguration ? { financialConfiguration } : {}),
    });
  onCheckoutService?.(checkoutService);
  const capacityLimitsService = createCapacityLimitsService();
  const fulfillmentLifecycleService =
    suppliedFulfillmentLifecycleService ?? createFulfillmentLifecycleService();
  const fulfillmentOperationsService =
    suppliedFulfillmentOperationsService ?? createFulfillmentOperationsService();
  const adminFulfillmentsService = createAdminFulfillmentsService();
  const adminKitchenService = createAdminKitchenService();
  const adminReportsService = createAdminReportsService();
  const cancellationService = suppliedCancellationService ?? createCancellationService();
  const catalogPublicService = createCatalogPublicService({
    schedulingService: publicSchedulingService,
  });
  const catalogMediaService = createCatalogMediaService({
    configuration,
    isPubliclyVisible: async (resourceType, resourceId, assetId) => {
      if (resourceType === 'category') {
        const categories = await catalogPublicService.listCategories();
        return categories.some(
          (category) => category.id === resourceId && category.image?.assetId === assetId,
        );
      }
      if (resourceType === 'product') {
        const product = await catalogPublicService.getPublicProductById(resourceId);
        return product?.images?.some((image) => image.assetId === assetId) ?? false;
      }
      return false;
    },
  });
  const adminOrdersService = createAdminOrdersService();
  const cancellationSchemas = {
    params: cancellationParamsSchema,
    customerPreview: customerCancellationPreviewSchema,
    administratorPreview: administratorCancellationPreviewSchema,
    confirmation: cancellationConfirmationSchema,
  };
  app.use(
    '/api/v1/catalog',
    createPublicCatalogRoutes({
      service: catalogPublicService,
      mediaService: catalogMediaService,
    }),
  );
  app.use('/api/v1/scheduling', createPublicSchedulingRoutes({ service: publicSchedulingService }));
  app.use(
    '/api/v1/weekly-packages',
    createPublicWeeklyPackagesRoutes({ service: weeklyPackagesService }),
  );
  app.use('/api/v1/special-days', createPublicSpecialDaysRoutes({ service: specialDaysService }));
  app.use('/api/v1/combo-offers', createPublicComboOfferRoutes({ service: comboOffersService }));
  if (configuration.AUTH_ENABLED && configuration.auth?.enabled) {
    app.use('/api/v1/auth', createAuthRoutes({ configuration, service: authService }));
    app.use('/api/v1/admin/auth', createAdminAuthRoutes({ configuration, service: authService }));
    app.use(
      '/api/v1/admin',
      createAdminCatalogRoutes({ configuration, mediaService: catalogMediaService }),
    );
    app.use('/api/v1/admin/scheduling', createAdminSchedulingRoutes({ configuration }));
    app.use(
      '/api/v1/admin/weekly-packages',
      createAdminWeeklyPackagesRoutes({ configuration, service: weeklyPackagesService }),
    );
    app.use(
      '/api/v1/admin/special-days',
      createAdminSpecialDaysRoutes({ configuration, service: specialDaysService }),
    );
    app.use(
      '/api/v1/admin/combo-offers',
      createAdminComboOfferRoutes({ configuration, service: comboOffersService }),
    );
    app.use(
      '/api/v1/admin/capacity-limits',
      createAdminCapacityLimitRoutes({ configuration, service: capacityLimitsService }),
    );
    app.use(
      '/api/v1/admin/delivery',
      createAdminDeliveryRoutes({ configuration, service: deliveryDataService }),
    );
    app.use('/api/v1', createProfileRoutes({ configuration, service: authService }));
    app.use(
      '/api/v1',
      createCustomerAddressesRoutes({ configuration, service: customerAddressesService }),
    );
    app.use('/api/v1', createCustomerCartRoutes({ configuration, service: cartService }));
    app.use('/api/v1', createCustomerCheckoutRoutes({ configuration, service: checkoutService }));
    app.use(
      '/api/v1/admin/payment-policy',
      createAdminPaymentPolicyRoutes({ configuration, service: checkoutService }),
    );
    app.use(
      '/api/v1/admin/fulfillments',
      createAdminFulfillmentRoutes({
        configuration,
        service: {
          ...fulfillmentLifecycleService,
          ...fulfillmentOperationsService,
          ...adminFulfillmentsService,
        },
      }),
    );
    app.use(
      '/api/v1',
      createCustomerCancellationRoutes({
        configuration,
        service: cancellationService,
        schemas: cancellationSchemas,
      }),
    );
    app.use(
      '/api/v1/admin/orders',
      createAdminOrdersRoutes({ configuration, service: adminOrdersService }),
    );
    app.use(
      '/api/v1/admin/kitchen',
      createAdminKitchenRoutes({ configuration, service: adminKitchenService }),
    );
    app.use(
      '/api/v1/admin/reports',
      createAdminReportsRoutes({ configuration, service: adminReportsService }),
    );
    app.use(
      '/api/v1/admin/orders',
      createAdministratorCancellationRoutes({
        configuration,
        service: cancellationService,
        schemas: cancellationSchemas,
      }),
    );
    app.use(
      '/api/v1',
      createCustomerDeliveryEstimateRoutes({ configuration, service: deliveryDataService }),
    );
  }
  app.use(notFound);
  app.use(errorHandler);

  return app;
}
