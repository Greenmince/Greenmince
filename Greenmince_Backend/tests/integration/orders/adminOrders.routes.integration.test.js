import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAdminOrdersRoutes } from '../../../src/routes/orders/adminOrders.routes.js';
import { createAdminFulfillmentRoutes } from '../../../src/routes/orders/fulfillment.routes.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';

describe('administrator purchase query routes', () => {
  const app = express();
  app.use(
    '/api/v1/admin/orders',
    createAdminOrdersRoutes({
      configuration: createEnabledAuthConfiguration(),
      service: { list: vi.fn(), detail: vi.fn(), byNumber: vi.fn(), summary: vi.fn() },
    }),
  );

  it.each([
    '/api/v1/admin/orders',
    '/api/v1/admin/orders/summary',
    '/api/v1/admin/orders/by-number/GM-20261218-000001',
    '/api/v1/admin/orders/00000000-0000-4000-8000-000000000001',
  ])('requires administrator authentication and private caching for %s', async (path) => {
    const response = await request(app).get(path);
    expect(response.status).toBe(401);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers.pragma).toBe('no-cache');
  });
});

describe('administrator fulfillment query and correction routes', () => {
  const fulfillmentApp = express();
  const fulfillmentService = Object.fromEntries(
    [
      'list',
      'summary',
      'detailByNumber',
      'correctDeliveryDetails',
      'transition',
      'commitProduction',
      'recordDeliveryFailure',
      'retryDelivery',
      'closeDelivery',
      'resolveDeliveryFinancials',
    ].map((method) => [method, vi.fn()]),
  );
  fulfillmentApp.use(
    '/api/v1/admin/fulfillments',
    createAdminFulfillmentRoutes({
      configuration: createEnabledAuthConfiguration(),
      service: fulfillmentService,
    }),
  );

  it.each([
    ['get', '/api/v1/admin/fulfillments'],
    ['get', '/api/v1/admin/fulfillments/summary'],
    ['get', '/api/v1/admin/fulfillments/by-number/GM-20261218-000001-F01'],
    ['patch', '/api/v1/admin/fulfillments/00000000-0000-4000-8000-000000000001/delivery-details'],
  ])(
    'requires administrator authentication and private caching for %s %s',
    async (method, path) => {
      const response = await request(fulfillmentApp)[method](path).send({});
      expect(response.status).toBe(401);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.headers.pragma).toBe('no-cache');
    },
  );
});
