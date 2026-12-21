import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import AuditLog from '../../../src/models/AuditLog.js';
import Cart from '../../../src/models/Cart.js';
import User from '../../../src/models/User.js';
import CheckoutConfirmation from '../../../src/models/CheckoutConfirmation.js';
import { CancellationConfirmation } from '../../../src/models/Cancellation.js';
import PaymentPolicy from '../../../src/models/PaymentPolicy.js';
import PurchaseSubmission from '../../../src/models/PurchaseSubmission.js';
import Order from '../../../src/models/Order.js';
import { createCheckoutService } from '../../../src/modules/orders/checkout.service.js';
import { createCartService } from '../../../src/modules/cart/cart.service.js';
import { digestCartLine } from '../../../src/utils/cart/cartSelection.js';
import { withCatalogTransaction } from '../../../src/utils/catalog/catalogTransactions.js';
import {
  assertRequiredAuthDatabase,
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
} from '../../fixtures/auth/testDatabase.js';

const enabled = Boolean(process.env.AUTH_TEST_MONGODB_URI);
assertRequiredAuthDatabase();
const suite = enabled ? describe : describe.skip;

suite('persisted checkout transaction foundation', () => {
  beforeAll(async () => {
    await connectTestDatabase();
    await Promise.all(
      [AuditLog, Cart, CheckoutConfirmation, PaymentPolicy, PurchaseSubmission, Order].map(
        (model) => model.init(),
      ),
    );
  });
  afterEach(async () => clearTestDatabase());
  afterAll(async () => disconnectTestDatabase());

  it('creates and versions payment policy atomically with a durable administrator audit', async () => {
    const actorId = new mongoose.Types.ObjectId();
    const service = createCheckoutService({
      cartService: {},
      deliveryService: {},
      transaction: withCatalogTransaction,
    });
    const initial = await service.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      actorId,
      'request-checkout-policy',
    );
    expect(initial).toMatchObject({
      configured: true,
      onlineEnabled: true,
      version: 1,
    });
    expect(await AuditLog.countDocuments({ eventName: 'admin.payment_policy.updated' })).toBe(1);

    await expect(
      service.updatePaymentPolicy(
        { expectedVersion: 0, onlineEnabled: false },
        actorId,
        'request-stale-policy',
      ),
    ).rejects.toMatchObject({ code: 'PAYMENT_POLICY_VERSION_CONFLICT' });
    expect(await PaymentPolicy.findById('primary').lean()).toMatchObject({
      __v: 1,
      onlineEnabled: true,
    });
  });

  it('serializes competing policy updates against the same expected version', async () => {
    const actorId = new mongoose.Types.ObjectId();
    const service = createCheckoutService({
      cartService: {},
      deliveryService: {},
      transaction: withCatalogTransaction,
    });
    await service.updatePaymentPolicy(
      { expectedVersion: 0, onlineEnabled: true },
      actorId,
      'request-policy-start',
    );
    const updates = await Promise.allSettled(
      [false, true].map((onlineEnabled, index) =>
        service.updatePaymentPolicy(
          {
            expectedVersion: 1,
            onlineEnabled,
          },
          actorId,
          `request-policy-race-${index}`,
        ),
      ),
    );
    expect(updates.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    expect(updates.filter((row) => row.status === 'rejected')).toHaveLength(1);
    expect(await PaymentPolicy.findById('primary').lean()).toMatchObject({ __v: 2 });
    expect(await AuditLog.countDocuments({ eventName: 'admin.payment_policy.updated' })).toBe(2);
  });

  it('creates database-enforced confirmation, submission and recovery indexes', async () => {
    await Promise.all(
      [Cart, CheckoutConfirmation, CancellationConfirmation, PurchaseSubmission, Order].map(
        async (model) => {
          await model.createCollection();
          await model.createIndexes();
        },
      ),
    );
    const [
      cartIndexes,
      confirmationIndexes,
      cancellationConfirmationIndexes,
      submissionIndexes,
      orderIndexes,
    ] = await Promise.all([
      Cart.collection.indexes(),
      CheckoutConfirmation.collection.indexes(),
      CancellationConfirmation.collection.indexes(),
      PurchaseSubmission.collection.indexes(),
      Order.collection.indexes(),
    ]);
    expect(cartIndexes.find((index) => index.name === 'cart_inactivity_ttl')).toMatchObject({
      expireAfterSeconds: 0,
      partialFilterExpression: { purchaseProtection: null },
    });
    expect(confirmationIndexes.find((index) => index.name === 'confirmationId_1')?.unique).toBe(
      true,
    );
    expect(confirmationIndexes.find((index) => index.name === 'tokenDigest_1')?.unique).toBe(true);
    expect(
      confirmationIndexes.find((index) => index.name === 'checkout_confirmation_expiry_ttl'),
    ).toMatchObject({ expireAfterSeconds: 0 });
    expect(
      cancellationConfirmationIndexes.find(
        (index) => index.name === 'cancellation_confirmation_expiry_ttl',
      ),
    ).toMatchObject({ expireAfterSeconds: 0 });
    expect(
      submissionIndexes.find((index) => index.name === 'purchase_submission_customer_key_unique')
        ?.unique,
    ).toBe(true);
    expect(
      submissionIndexes.find((index) => index.name === 'purchase_submission_confirmation_unique')
        ?.unique,
    ).toBe(true);
    expect(
      submissionIndexes.find((index) => index.name === 'purchase_submission_order_unique')?.unique,
    ).toBe(true);
    expect(
      orderIndexes.find((index) => index.name === 'orders_customer_history_keyset')?.key,
    ).toEqual({
      customerId: 1,
      createdAt: -1,
      orderId: -1,
    });
  });

  it('retains exact protected cart selections after logical cart expiry', async () => {
    const customerId = new mongoose.Types.ObjectId();
    const now = new Date('2026-12-15T12:00:00.000Z');
    const line = {
      lineId: '10000000-0000-4000-8000-000000000001',
      type: 'daily',
      productId: new mongoose.Types.ObjectId(),
      variantId: '20000000-0000-4000-8000-000000000001',
      deliveryDate: '2026-12-16',
      slot: 'morning',
      quantity: 2,
      commercial: {
        name: 'Protected greens',
        variantName: 'Pack',
        pricePaise: 1000,
        quantityAmount: 1,
        quantityUnit: 'each',
        dietaryClassification: 'vegan',
        ingredients: [],
        allergenStatus: 'unknown',
        allergens: [],
        revision: 'source-revision',
      },
      issues: [],
      commercialHistory: [],
      acknowledgedAt: new Date(now.getTime() - 60_000),
    };
    const cartId = '30000000-0000-4000-8000-000000000001';
    const orderId = '40000000-0000-4000-8000-000000000001';
    await Cart.create({
      cartId,
      customerId,
      lines: [line],
      expiresAt: new Date(now.getTime() - 1),
      purchaseProtection: {
        orderId,
        cartId,
        originalVersion: 0,
        lines: [{ lineId: line.lineId, quantity: line.quantity, digest: digestCartLine(line) }],
        protectedAt: new Date(now.getTime() - 60_000),
      },
    });
    const cartService = createCartService({ clock: () => now });
    await expect(
      cartService.clear(customerId, { cartId, version: 0 }, 'clear-pending-cart-0001'),
    ).rejects.toMatchObject({ code: 'CART_SELECTION_PROTECTED' });
    const persisted = await Cart.findOne({ customerId }).lean();
    expect(persisted.lines).toHaveLength(1);
    expect(persisted.purchaseProtection.orderId).toBe(orderId);
  });

  it('reviews a nonempty cart with blocking issues without reserving or consuming it', async () => {
    const customer = await User.create({
      name: 'Checkout customer',
      email: 'checkout-customer@example.test',
      emailNormalized: 'checkout-customer@example.test',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 0,
      authMethods: { google: { subject: 'checkout-review-test' } },
    });
    const cartId = '50000000-0000-4000-8000-000000000001';
    const line = {
      lineId: '60000000-0000-4000-8000-000000000001',
      type: 'daily',
      productId: new mongoose.Types.ObjectId(),
      variantId: '70000000-0000-4000-8000-000000000001',
      deliveryDate: '2026-12-16',
      slot: 'morning',
      quantity: 1,
      commercial: {
        name: 'Review greens',
        variantName: 'Pack',
        pricePaise: 1000,
        quantityAmount: 1,
        quantityUnit: 'each',
        dietaryClassification: 'vegan',
        ingredients: [],
        allergenStatus: 'unknown',
        allergens: [],
        revision: 'review-revision',
      },
      commercialHistory: [],
      acknowledgedAt: new Date(),
      issues: [],
    };
    await Cart.create({
      cartId,
      customerId: customer._id,
      lines: [line],
      expiresAt: new Date(Date.now() + 60_000),
    });
    const service = createCheckoutService({
      cartService: {
        readiness: vi.fn().mockResolvedValue({
          lines: [{ lineId: line.lineId, currentPricePaise: 1000, validation: { issues: [] } }],
          address: null,
          validationComplete: true,
        }),
        parseVersion: () => null,
      },
      deliveryService: {},
    });
    const review = await service.review(customer._id, { cartId, version: 0 }, 'cod');
    expect(review).toMatchObject({ state: 'not_ready', capacityReserved: false });
    expect(review.blockingIssues.map((item) => item.code)).toContain('ADDRESS_REQUIRED');
    expect(await Cart.findOne({ customerId: customer._id }).lean()).toMatchObject({
      cartId,
      __v: 0,
      purchaseProtection: null,
    });
    expect(await mongoose.model('Order').countDocuments()).toBe(0);
    expect(await mongoose.model('CapacityAllocation').countDocuments()).toBe(0);
  });
});
