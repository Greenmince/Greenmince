import { describe, expect, it } from 'vitest';
import {
  adminOrderNumberParamsSchema,
  adminOrdersQuerySchema,
  adminOrderSummaryQuerySchema,
} from '../../../src/validations/orders/adminOrders.validation.js';

describe('administrator purchase query validation', () => {
  it('applies bounded pagination defaults and normalizes exact email search', () => {
    expect(adminOrdersQuerySchema.parse({ email: ' Buyer@Example.test ' })).toMatchObject({
      limit: 20,
      email: 'buyer@example.test',
    });
    expect(adminOrdersQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(adminOrdersQuerySchema.parse({ mobile: '09876 543210' }).mobile).toBe('+919876543210');
  });

  it('rejects unknown, ambiguous, partial and unpaired query input', () => {
    expect(adminOrdersQuerySchema.safeParse({ name: 'Buyer' }).success).toBe(false);
    expect(
      adminOrdersQuerySchema.safeParse({ email: 'a@example.test', mobile: '+919876543210' })
        .success,
    ).toBe(false);
    expect(adminOrdersQuerySchema.safeParse({ createdFrom: '2026-12-01' }).success).toBe(false);
    expect(
      adminOrdersQuerySchema.safeParse({ createdFrom: '2026-02-30', createdTo: '2026-03-01' })
        .success,
    ).toBe(false);
  });

  it('validates existing purchase number syntax and summary range bounds', () => {
    expect(
      adminOrderNumberParamsSchema.safeParse({ orderNumber: 'GM-20261218-000001' }).success,
    ).toBe(true);
    expect(
      adminOrderNumberParamsSchema.safeParse({ orderNumber: 'GM-20261218-00001' }).success,
    ).toBe(false);
    expect(
      adminOrderSummaryQuerySchema.safeParse({ from: '2026-01-01', to: '2026-01-31' }).success,
    ).toBe(true);
    expect(
      adminOrderSummaryQuerySchema.safeParse({ from: '2026-01-01', to: '2026-02-01' }).success,
    ).toBe(false);
  });
});
