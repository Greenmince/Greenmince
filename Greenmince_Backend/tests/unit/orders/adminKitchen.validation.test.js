import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { vi } from 'vitest';
import { createAdminKitchenRoutes } from '../../../src/routes/orders/adminKitchen.routes.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import {
  adminKitchenIngredientsQuerySchema,
  adminKitchenProductionQuerySchema,
} from '../../../src/validations/orders/adminKitchen.validation.js';

describe('administrator kitchen production query', () => {
  it('accepts exact filters, defaults page size, and requires matching date bounds', () => {
    expect(
      adminKitchenProductionQuerySchema.parse({
        from: '2026-12-19',
        to: '2026-12-19',
        productId: '0123456789abcdef01234567',
        variantId: '00000000-0000-4000-8000-000000000001',
        dietaryClassification: 'egg',
      }),
    ).toMatchObject({ limit: 20, dietaryClassification: 'egg' });
    expect(adminKitchenProductionQuerySchema.safeParse({ from: '2026-12-19' }).success).toBe(false);
  });

  it('rejects unknown fields, invalid diet values, variant without product, and ranges over 31 days', () => {
    expect(adminKitchenProductionQuerySchema.safeParse({ includeUnpaid: true }).success).toBe(
      false,
    );
    expect(
      adminKitchenProductionQuerySchema.safeParse({ dietaryClassification: 'plant_based' }).success,
    ).toBe(false);
    expect(
      adminKitchenProductionQuerySchema.safeParse({
        variantId: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(false);
    expect(
      adminKitchenProductionQuerySchema.safeParse({ from: '2026-12-01', to: '2027-01-01' }).success,
    ).toBe(false);
    expect(adminKitchenProductionQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(
      adminKitchenProductionQuerySchema.safeParse({ ingredientId: '0123456789abcdef01234567' })
        .success,
    ).toBe(false);
    expect(
      adminKitchenIngredientsQuerySchema.parse({ ingredientId: 'ABCDEFABCDEFABCDEFABCDEF' })
        .ingredientId,
    ).toBe('abcdefabcdefabcdefabcdef');
  });

  it.each(['/production', '/ingredients'])(
    'requires administrator authentication and prevents caching for %s',
    async (path) => {
      const app = express();
      app.use(
        '/api/v1/admin/kitchen',
        createAdminKitchenRoutes({
          configuration: createEnabledAuthConfiguration(),
          service: { production: vi.fn(), ingredients: vi.fn() },
        }),
      );
      const response = await request(app).get(`/api/v1/admin/kitchen${path}`);
      expect(response.status).toBe(401);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.headers.pragma).toBe('no-cache');
    },
  );
});
