import { describe, expect, it, vi } from 'vitest';
import { createCancellationService } from '../../../src/modules/orders/cancellation.service.js';

const orderId = '00000000-0000-4000-8000-000000000001';
const lineId = '00000000-0000-4000-8000-000000000002';
const customerId = '507f1f77bcf86cd799439011';
const baseRequest = {
  orderId,
  expectedOrderVersion: 3,
  selections: [{ lineId, quantity: 1 }],
};

describe('cancellation request authorization and normalization', () => {
  it('rejects customer date-specific cancellation before opening a transaction', async () => {
    const transaction = vi.fn();
    const service = createCancellationService({ transaction });

    await expect(
      service.preview(
        { ...baseRequest, selections: [{ lineId, quantity: 1, deliveryDates: ['2026-12-21'] }] },
        customerId,
        'customer',
      ),
    ).rejects.toMatchObject({ code: 'CANCELLATION_REQUEST_INVALID', statusCode: 400 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects duplicate selected lines and unauthorized actors before persistence access', async () => {
    const transaction = vi.fn();
    const service = createCancellationService({ transaction });

    await expect(
      service.preview(
        {
          ...baseRequest,
          selections: [
            { lineId, quantity: 1 },
            { lineId, quantity: 1 },
          ],
        },
        customerId,
        'customer',
      ),
    ).rejects.toMatchObject({ code: 'CANCELLATION_REQUEST_INVALID', statusCode: 400 });
    await expect(
      service.preview(baseRequest, 'not-an-object-id', 'customer'),
    ).rejects.toMatchObject({
      code: 'CANCELLATION_AUTH_REQUIRED',
      statusCode: 401,
    });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects a stale purchase version without issuing a cancellation preview', async () => {
    const order = { orderId, customerId, __v: 4 };
    const fulfillmentFind = vi.fn(() => ({ session: () => ({ lean: async () => [] }) }));
    const findEmpty = vi.fn(() => ({ session: () => ({ lean: async () => [] }) }));
    const findOneEmpty = vi.fn(() => ({ session: () => ({ lean: async () => null }) }));
    const orderFindOne = vi.fn(() => ({ session: async () => order }));
    const service = createCancellationService({
      transaction: (callback) => callback({}),
      models: {
        Order: { findOne: orderFindOne },
        Fulfillment: { find: fulfillmentFind },
        Payment: { findOne: findOneEmpty },
        Cancellation: { find: findEmpty },
        RefundObligation: { find: findEmpty },
      },
    });

    await expect(service.preview(baseRequest, customerId, 'customer')).rejects.toMatchObject({
      code: 'CANCELLATION_VERSION_CONFLICT',
      statusCode: 409,
    });

    expect(orderFindOne).toHaveBeenCalledWith({ orderId, customerId: expect.anything() });
    expect(fulfillmentFind).toHaveBeenCalledWith({ orderId });
    expect(findOneEmpty).toHaveBeenCalledOnce();
    expect(findEmpty).toHaveBeenCalledTimes(2);
  });
});
