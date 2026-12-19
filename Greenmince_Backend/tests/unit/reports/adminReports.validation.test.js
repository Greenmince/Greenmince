import { describe, expect, it } from 'vitest';
import {
  adminDashboardQuerySchema,
  adminProductsQuerySchema,
  adminSalesQuerySchema,
  adminCustomersQuerySchema,
  adminDeliveriesQuerySchema,
  adminProductExportQuerySchema,
} from '../../../src/validations/reports/adminReports.validation.js';

describe('administrator report query validation', () => {
  it('requires paired dashboard dates and defaults to day periods for required ranges', () => {
    expect(adminDashboardQuerySchema.safeParse({ from: '2026-02-01' }).success).toBe(false);
    expect(adminSalesQuerySchema.parse({ from: '2026-02-01', to: '2026-02-28' }).groupBy).toBe(
      'day',
    );
  });

  it.each([
    { from: '2026-02-29', to: '2026-03-01' },
    { from: '2026-02-02', to: '2026-02-01' },
    { from: '2026-01-01', to: '2026-02-01' },
    { from: '2026-02-01', to: '2026-02-01', extra: 'reject' },
  ])('rejects invalid ranges and unknown fields: %o', (query) => {
    expect(adminSalesQuerySchema.safeParse(query).success).toBe(false);
  });

  it('enforces exact product identifiers, canonical filters, pagination bounds, and variant ownership', () => {
    const base = { from: '2026-02-01', to: '2026-02-02' };
    expect(adminProductsQuerySchema.safeParse({ ...base, slot: 'night' }).success).toBe(false);
    expect(
      adminProductsQuerySchema.safeParse({
        ...base,
        variantId: '00000000-0000-4000-8000-000000000001',
      }).success,
    ).toBe(false);
    expect(
      adminProductsQuerySchema.safeParse({
        ...base,
        productId: 'a'.repeat(24),
        variantId: '00000000-0000-4000-8000-000000000001',
        limit: 101,
      }).success,
    ).toBe(false);
    expect(adminProductsQuerySchema.parse({ ...base, productId: 'A'.repeat(24) }).productId).toBe(
      'a'.repeat(24),
    );
  });

  it('validates customer and delivery filters and excludes pagination parameters from exports', () => {
    expect(adminCustomersQuerySchema.parse({}).from).toBeUndefined();
    expect(
      adminDeliveriesQuerySchema.safeParse({
        from: '2026-02-01',
        to: '2026-02-02',
        status: 'out_for_delivery',
      }).success,
    ).toBe(true);
    expect(
      adminDeliveriesQuerySchema.safeParse({
        from: '2026-02-01',
        to: '2026-02-02',
        status: 'unknown',
      }).success,
    ).toBe(false);
    expect(
      adminProductExportQuerySchema.safeParse({
        from: '2026-02-01',
        to: '2026-02-02',
        cursor: 'abc',
      }).success,
    ).toBe(false);
  });
});
