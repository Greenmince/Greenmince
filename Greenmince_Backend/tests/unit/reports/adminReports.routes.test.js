import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAdminReportsRoutes } from '../../../src/routes/reports/adminReports.routes.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import { signAccessToken } from '../../../src/utils/auth/authTokens.js';
import AuthSession from '../../../src/models/auth/AuthSession.js';
import User from '../../../src/models/User.js';
import { randomBytes } from 'node:crypto';
import mongoose from 'mongoose';

describe('administrator report routes', () => {
  const app = express();
  const service = {
    dashboard: vi.fn(),
    sales: vi.fn(),
    products: vi.fn(),
    customers: vi.fn(),
    deliveries: vi.fn(),
  };
  app.use(
    '/api/v1/admin/reports',
    createAdminReportsRoutes({ configuration: createEnabledAuthConfiguration(), service }),
  );

  it.each([
    '/api/v1/admin/reports/dashboard',
    '/api/v1/admin/reports/sales?from=2026-12-01&to=2026-12-01',
    '/api/v1/admin/reports/products?from=2026-12-01&to=2026-12-01',
    '/api/v1/admin/reports/customers',
    '/api/v1/admin/reports/deliveries?from=2026-12-01&to=2026-12-01',
    '/api/v1/admin/reports/exports/dashboard.csv',
  ])('requires administrator authorization and disables caching for %s', async (path) => {
    const response = await request(app).get(path);
    expect(response.status).toBe(401);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers.pragma).toBe('no-cache');
  });

  it('rejects malformed strict filters before calling a report service', async () => {
    const response = await request(app).get(
      '/api/v1/admin/reports/sales?from=2026-12-01&to=2026-12-01&unexpected=1',
    );
    expect(response.status).toBe(401);
    expect(service.sales).not.toHaveBeenCalled();
  });

  it('does not match unsupported export formats', async () => {
    const response = await request(app).get('/api/v1/admin/reports/exports/dashboard.xlsx');
    expect(response.status).toBe(404);
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('allows an authenticated administrator and rejects a customer-context cookie', async () => {
    const configuration = createEnabledAuthConfiguration();
    const now = new Date();
    const userId = new mongoose.Types.ObjectId();
    const session = {
      sessionId: randomBytes(32).toString('base64url'),
      context: 'admin',
      state: 'active',
      credentialVersion: 0,
      userId,
      absoluteExpiresAt: new Date(now.getTime() + 60 * 60_000),
    };
    const user = { _id: userId, role: 'admin', status: 'active', credentialVersion: 0 };
    const access = signAccessToken({ user, session, configuration: configuration.auth, now });
    const findSession = vi.spyOn(AuthSession, 'findOne').mockResolvedValue(session);
    const findUser = vi
      .spyOn(User, 'findById')
      .mockReturnValue({ select: () => Promise.resolve(user) });
    service.dashboard.mockResolvedValue({ filters: {}, asOf: now.toISOString() });
    service.sales.mockResolvedValue({ filters: {}, asOf: now.toISOString(), groups: [] });
    service.products.mockResolvedValue({ filters: {}, asOf: now.toISOString(), groups: [] });
    service.customers.mockResolvedValue({ filters: {}, asOf: now.toISOString() });
    service.deliveries.mockResolvedValue({ filters: {}, asOf: now.toISOString(), groups: [] });
    try {
      const adminResponse = await request(app)
        .get('/api/v1/admin/reports/dashboard')
        .set('Cookie', `gm_admin_access=${access}`);
      expect(adminResponse.status).toBe(200);
      expect(service.dashboard).toHaveBeenCalledOnce();
      const protectedEndpoints = [
        '/api/v1/admin/reports/customers',
        '/api/v1/admin/reports/deliveries?from=2026-12-01&to=2026-12-01',
        '/api/v1/admin/reports/exports/dashboard.csv',
      ];
      const authorizedResponses = await Promise.all(
        protectedEndpoints.map((path) =>
          request(app).get(path).set('Cookie', `gm_admin_access=${access}`),
        ),
      );
      expect(authorizedResponses.map((response) => response.status)).toEqual([200, 200, 200]);
      expect(authorizedResponses[2].headers['content-type']).toContain('text/csv');
      const customerResponse = await request(app)
        .get('/api/v1/admin/reports/dashboard')
        .set('Cookie', `gm_customer_access=${access}`);
      expect(customerResponse.status).toBe(401);
    } finally {
      findSession.mockRestore();
      findUser.mockRestore();
      service.dashboard.mockReset();
    }
  });
});
