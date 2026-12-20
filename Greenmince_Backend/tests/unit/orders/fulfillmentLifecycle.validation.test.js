import { describe, expect, it, vi } from 'vitest';
import { createFulfillmentLifecycleService } from '../../../src/modules/orders/fulfillmentLifecycle.service.js';

const fulfillmentId = '00000000-0000-4000-8000-000000000001';
const operationId = '00000000-0000-4000-8000-000000000002';

describe('fulfillment lifecycle input boundary', () => {
  it('rejects unavailable lifecycle states before transaction or model access', () => {
    const transaction = vi.fn();
    const service = createFulfillmentLifecycleService({ transaction });

    expect(() =>
      service.transition(
        { fulfillmentId, operationId, expectedVersion: 0, status: 'cancelled' },
        'bad',
      ),
    ).toThrow(expect.objectContaining({ code: 'FULFILLMENT_STATUS_INVALID', statusCode: 400 }));
    expect(transaction).not.toHaveBeenCalled();
  });

  it('requires a valid administrator identity for an otherwise valid transition', async () => {
    const transaction = vi.fn();
    const service = createFulfillmentLifecycleService({ transaction });

    await expect(
      service.transition(
        { fulfillmentId, operationId, expectedVersion: 0, status: 'preparing' },
        'bad-actor',
      ),
    ).rejects.toMatchObject({ code: 'ADMIN_AUTH_REQUIRED', statusCode: 401 });
    expect(transaction).not.toHaveBeenCalled();
  });
});
