import { describe, expect, it, vi } from 'vitest';
import Order from '../../../src/models/Order.js';
import { createAdminOrdersService } from '../../../src/modules/orders/adminOrders.service.js';

describe('administrator order list service cursor guards', () => {
  it('rejects a malformed page cursor before issuing an aggregate query', async () => {
    const aggregate = vi.spyOn(Order, 'aggregate');
    const service = createAdminOrdersService({
      clock: () => new Date('2026-12-19T18:30:00.000Z'),
    });

    await expect(service.list({ limit: 20, cursor: 'malformed-cursor' })).rejects.toMatchObject({
      code: 'INVALID_PURCHASE_CURSOR',
      statusCode: 400,
    });

    expect(aggregate).not.toHaveBeenCalled();
    aggregate.mockRestore();
  });
});
