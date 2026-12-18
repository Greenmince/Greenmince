import { describe, expect, it, vi } from 'vitest';
import { createCheckoutController } from '../../../src/controllers/orders/checkout.controller.js';
import {
  checkoutReviewSchema,
  purchaseParamsSchema,
  purchaseSubmissionSchema,
} from '../../../src/validations/orders/checkout.validation.js';

const response = () => ({
  status: vi.fn().mockReturnThis(),
  json: vi.fn().mockReturnThis(),
});

describe('checkout controller contracts', () => {
  it('passes the validated payment method and exact If-Match cart identity to review', async () => {
    const identity = { cartId: '10000000-0000-4000-8000-000000000001', version: 4 };
    const customerId = 'customer-id';
    const service = {
      cart: { parseVersion: vi.fn(() => identity) },
      review: vi.fn().mockResolvedValue({ state: 'not_ready', blockingIssues: [] }),
    };
    const controller = createCheckoutController({
      service,
      schemas: { checkoutReviewSchema },
    });
    const res = response();
    await controller.review(
      {
        body: {},
        auth: { user: { _id: customerId } },
        get: vi.fn(() => '"10000000-0000-4000-8000-000000000001:4"'),
      },
      res,
      vi.fn(),
    );
    expect(service.review).toHaveBeenCalledWith(customerId, identity);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('requires the durable purchase idempotency key and forwards the exact confirmation', async () => {
    const customerId = 'customer-id';
    const confirmation = {
      confirmationId: '10000000-0000-4000-8000-000000000001',
      confirmationToken: 'A'.repeat(43),
    };
    const service = {
      submit: vi.fn().mockResolvedValue({ outcome: 'accepted', orderId: 'order-id' }),
    };
    const controller = createCheckoutController({ service, schemas: { purchaseSubmissionSchema } });
    const res = response();
    await controller.submit(
      {
        body: confirmation,
        auth: { user: { _id: customerId } },
        get: vi.fn(() => 'durable-submit-key-0001'),
      },
      res,
      vi.fn(),
    );
    expect(service.submit).toHaveBeenCalledWith(
      customerId,
      'durable-submit-key-0001',
      confirmation,
    );
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('rejects unknown request fields and malformed purchase identities', () => {
    expect(checkoutReviewSchema.safeParse({ paymentMethod: 'cod', amountPaise: 10 }).success).toBe(
      false,
    );
    expect(
      purchaseSubmissionSchema.safeParse({ confirmationId: 'not-a-uuid', confirmationToken: 'x' })
        .success,
    ).toBe(false);
    expect(purchaseParamsSchema.safeParse({ orderId: 'order-1' }).success).toBe(false);
  });
});
