import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Cart from '../../../src/models/Cart.js';
import { createCartService } from '../../../src/modules/cart/cart.service.js';

const customerId = '507f1f77bcf86cd799439011';
const cartId = '10000000-0000-4000-8000-000000000001';
const requestId = 'cart-request-00000001';
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

describe('cart service mutation replay boundaries', () => {
  afterEach(() => vi.restoreAllMocks());

  it('replays an exact activity mutation before checking a stale version and never saves again', async () => {
    const now = new Date('2026-12-20T10:00:00.000Z');
    const cart = new Cart({
      customerId,
      cartId,
      __v: 4,
      lines: [],
      requests: [
        {
          key: requestId,
          fingerprint: fingerprint({ operation: 'record-customer-cart-activity' }),
          resultLineId: 'cart',
          version: 4,
          createdAt: now,
        },
      ],
      expiresAt: new Date(now.getTime() + 60_000),
    });
    const save = vi.spyOn(cart, 'save').mockResolvedValue(cart);
    vi.spyOn(Cart, 'findOne').mockResolvedValue(cart);
    const service = createCartService({
      clock: () => now,
      schedulingService: { getStatus: async () => ({ warnings: [] }) },
      addressesService: {
        list: async () => ({ addresses: [], defaultAddressId: null, version: 0 }),
      },
    });

    const result = await service.recordActivity(customerId, { cartId, version: 3 }, requestId);

    expect(result).toMatchObject({ cartId, version: 4, lines: [] });
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects reuse of a cart mutation key with different content before changing cart state', async () => {
    const now = new Date('2026-12-20T10:00:00.000Z');
    const cart = new Cart({
      customerId,
      cartId,
      __v: 4,
      lines: [],
      requests: [
        {
          key: requestId,
          fingerprint: fingerprint({ operation: 'record-customer-cart-activity' }),
          resultLineId: 'cart',
          version: 4,
          createdAt: now,
        },
      ],
      expiresAt: new Date(now.getTime() + 60_000),
    });
    const save = vi.spyOn(cart, 'save').mockResolvedValue(cart);
    vi.spyOn(Cart, 'findOne').mockResolvedValue(cart);
    const service = createCartService({
      clock: () => now,
      schedulingService: { getStatus: async () => ({ warnings: [] }) },
      addressesService: {
        list: async () => ({ addresses: [], defaultAddressId: null, version: 0 }),
      },
    });

    await expect(
      service.clear(customerId, { cartId, version: 4 }, requestId),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED', statusCode: 409 });
    expect(cart.lines).toEqual([]);
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects a stale generation-bound version for a new mutation without changing the cart', async () => {
    const now = new Date('2026-12-20T10:00:00.000Z');
    const cart = new Cart({
      customerId,
      cartId,
      __v: 4,
      lines: [],
      requests: [],
      expiresAt: new Date(now.getTime() + 60_000),
    });
    const save = vi.spyOn(cart, 'save').mockResolvedValue(cart);
    vi.spyOn(Cart, 'findOne').mockResolvedValue(cart);
    const service = createCartService({ clock: () => now });

    await expect(
      service.recordActivity(customerId, { cartId, version: 3 }, 'cart-request-new-00001'),
    ).rejects.toMatchObject({ code: 'CART_VERSION_CONFLICT', statusCode: 409 });
    expect(cart.__v).toBe(4);
    expect(cart.requests).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
  });
});
