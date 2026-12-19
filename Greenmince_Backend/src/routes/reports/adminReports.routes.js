import { Router } from 'express';
import { createAuthMiddleware } from '../../middleware/auth/auth.middleware.js';
import { createAdminReportsController } from '../../controllers/reports/adminReports.controller.js';
import {
  adminDashboardQuerySchema,
  adminCustomersQuerySchema,
  adminDeliveriesQuerySchema,
  adminReportExportQuerySchemas,
  adminProductsQuerySchema,
  adminSalesQuerySchema,
} from '../../validations/reports/adminReports.validation.js';

export function createAdminReportsRoutes({ configuration, service }) {
  const router = Router();
  const auth = createAuthMiddleware(configuration, 'admin');
  const controller = createAdminReportsController({
    service,
    schemas: {
      dashboard: adminDashboardQuerySchema,
      sales: adminSalesQuerySchema,
      products: adminProductsQuerySchema,
      customers: adminCustomersQuerySchema,
      deliveries: adminDeliveriesQuerySchema,
      exports: adminReportExportQuerySchemas,
    },
  });
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', Pragma: 'no-cache' });
    next();
  });
  router.get('/dashboard', auth.admin, controller.dashboard);
  router.get('/sales', auth.admin, controller.sales);
  router.get('/products', auth.admin, controller.products);
  router.get('/customers', auth.admin, controller.customers);
  router.get('/deliveries', auth.admin, controller.deliveries);
  router.get('/exports/:reportType.csv', auth.admin, controller.exportCsv);
  return router;
}
