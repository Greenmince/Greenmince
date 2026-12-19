import { describe, expect, it } from 'vitest';
import {
  adminFulfillmentQuerySchema,
  adminFulfillmentSummaryQuerySchema,
  deliveryDetailsCorrectionSchema,
  fulfillmentNumberParamsSchema,
} from '../../../src/validations/orders/fulfillment.validation.js';

describe('administrator fulfillment query validation', () => {
  it('accepts the supported fulfillment-number suffix range and rejects malformed numbers', () => {
    expect(
      fulfillmentNumberParamsSchema.safeParse({ fulfillmentNumber: 'GM-20261218-000001-F100' })
        .success,
    ).toBe(true);
    expect(
      fulfillmentNumberParamsSchema.safeParse({ fulfillmentNumber: 'GM-20261218-000001-F1' })
        .success,
    ).toBe(false);
  });

  it('requires compatible bounded date filters and validates canonical slots and states', () => {
    expect(adminFulfillmentQuerySchema.parse({}).limit).toBe(20);
    expect(adminFulfillmentQuerySchema.safeParse({ from: '2026-12-01' }).success).toBe(false);
    expect(
      adminFulfillmentQuerySchema.safeParse({
        deliveryDate: '2026-12-01',
        from: '2026-12-01',
        to: '2026-12-02',
      }).success,
    ).toBe(false);
    expect(adminFulfillmentSummaryQuerySchema.safeParse({ slot: 'afternoon' }).success).toBe(false);
    expect(adminFulfillmentQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });

  it('normalizes recipient mobile, allows clearing optional guidance, and rejects unsupported/no-op payloads', () => {
    const parsed = deliveryDetailsCorrectionSchema.parse({
      operationId: '00000000-0000-4000-8000-000000000001',
      expectedVersion: 3,
      reasonCode: 'delivery_guidance_update',
      note: 'Gate instructions confirmed.',
      recipientMobile: '09876 543210',
      landmark: '',
    });
    expect(parsed).toMatchObject({ recipientMobile: '+919876543210', landmark: '' });
    expect(
      deliveryDetailsCorrectionSchema.safeParse({
        operationId: '00000000-0000-4000-8000-000000000001',
        expectedVersion: 3,
        reasonCode: 'other',
        note: 'A valid note.',
      }).success,
    ).toBe(false);
    expect(
      deliveryDetailsCorrectionSchema.safeParse({
        operationId: '00000000-0000-4000-8000-000000000001',
        expectedVersion: 3,
        reasonCode: 'other',
        note: 'A valid note.',
        deliveryDate: '2026-12-20',
      }).success,
    ).toBe(false);
  });
});
