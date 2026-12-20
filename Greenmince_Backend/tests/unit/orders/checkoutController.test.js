import { describe, expect, it, vi } from 'vitest';
import { createCheckoutController } from '../../../src/controllers/orders/checkout.controller.js';
import { createCheckoutService } from '../../../src/modules/orders/checkout.service.js';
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

  it('rejects malformed purchase confirmation before any checkout persistence work', async () => {
    const transaction = vi.fn();
    const service = createCheckoutService({
      cartService: {},
      deliveryService: {},
      transaction,
    });

    await expect(
      service.submit('507f1f77bcf86cd799439011', 'submission-key-0001', {
        confirmationId: 'not-a-uuid',
        confirmationToken: 'synthetic-token',
      }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFIRMATION_INVALID', statusCode: 400 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects unverified or malformed payment evidence before opening finalization transaction', async () => {
    const transaction = vi.fn();
    const beforeFinalizationTransaction = vi.fn();
    const service = createCheckoutService({
      cartService: {},
      deliveryService: {},
      transaction,
      beforeFinalizationTransaction,
    });

    await expect(
      service.finalizeOnline(
        '10000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001',
        {
          verified: false,
          amountPaise: 100,
          currency: 'INR',
          capturedAt: new Date('2026-12-20T10:00:00.000Z'),
          verifiedAt: new Date('2026-12-20T10:00:01.000Z'),
        },
      ),
    ).rejects.toMatchObject({ code: 'PAYMENT_EVIDENCE_INVALID', statusCode: 400 });
    expect(beforeFinalizationTransaction).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });
});
