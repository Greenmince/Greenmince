import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import {
  customerPurchaseLineView,
  expandPurchaseSnapshots,
} from '../../../src/modules/orders/purchaseSnapshots.js';
import Order from '../../../src/models/Order.js';
import { digestCartValue } from '../../../src/utils/cart/cartSelection.js';

const product = {
  productName: 'Historical greens',
  variantName: '500 g pack',
  sellingAmount: '500',
  sellingUnit: 'g',
  dietaryClassification: 'vegetarian',
  allergenStatus: 'unknown',
  allergens: [],
  productId: 'private-product-id',
  productRef: 'private-snapshot-reference',
  ingredients: [{ ingredientId: 'private-ingredient' }],
};

describe('customer purchase line view', () => {
  it('preserves fields from a hydrated Mongoose purchase line before building customer detail', async () => {
    const orderId = randomUUID();
    const customerId = new mongoose.Types.ObjectId();
    const productId = new mongoose.Types.ObjectId();
    const variantId = randomUUID();
    const productSnapshot = {
      productId,
      variantId,
      productName: 'Historical greens',
      variantName: '500 g pack',
      sellingAmount: '500',
      sellingUnit: 'g',
      sellingBaseQuantity: 500_000,
      sellingBaseUnit: 'mg',
      dietaryClassification: 'vegetarian',
      allergenStatus: 'unknown',
      allergens: [],
      compositionRevision: 'original-composition',
      ingredients: [],
    };
    const compositionKey = digestCartValue(productSnapshot);
    const productRef = `0.${digestCartValue({ orderId, compositionKey })}`;
    const lineId = randomUUID();
    const order = new Order({
      orderId,
      customerId,
      termsSnapshot: {
        compositionVersion: 2,
        lines: [
          {
            lineId,
            type: 'daily',
            sourceId: randomUUID(),
            sourceRevision: 'original-price-revision',
            quantity: 2,
            unitPricePaise: 1250,
            lineTotalPaise: 2500,
            displayName: 'Historical daily item',
            deliveryDate: '2026-12-22',
            slot: 'morning',
            productRef,
          },
        ],
      },
    });
    const spreadLine = { ...order.termsSnapshot.lines[0] };
    expect(spreadLine).not.toHaveProperty('lineId');
    expect(spreadLine).not.toHaveProperty('quantity');

    const expanded = await expandPurchaseSnapshots(
      order,
      [
        {
          orderId,
          customerId,
          compositionVersion: 2,
          deliveryDate: '2026-12-22',
          slot: 'morning',
          items: [
            {
              productId,
              variantId,
              productRef,
              quantity: 2,
              compositionKey,
              sources: [{ lineId, offerType: 'daily', units: 2 }],
            },
          ],
        },
      ],
      null,
      {
        snapshotBuckets: [{ orderId, customerId, bucket: 0, products: [productSnapshot] }],
      },
    );
    const line = expanded.lines[0];

    expect(line).toMatchObject({ quantity: 2, unitPricePaise: 1250, lineTotalPaise: 2500 });
    expect(customerPurchaseLineView(line)).toMatchObject({
      originalQuantity: 2,
      lineTotalPaise: 2500,
      product: { productName: 'Historical greens' },
    });
  });

  it('returns daily historical commercial details without internal snapshot fields', () => {
    const view = customerPurchaseLineView({
      lineId: 'daily-line',
      type: 'daily',
      displayName: 'Historical daily item',
      quantity: 2,
      unitPricePaise: 1250,
      lineTotalPaise: 2500,
      deliveryDate: '2026-12-22',
      slot: 'morning',
      sourceId: 'private-source-id',
      product,
    });

    expect(view).toMatchObject({
      lineId: 'daily-line',
      type: 'daily',
      originalQuantity: 2,
      cancelledQuantity: 0,
      remainingQuantity: 2,
      unitPricePaise: 1250,
      lineTotalPaise: 2500,
      deliveryDate: '2026-12-22',
      slot: 'morning',
      product: { productName: 'Historical greens', variantName: '500 g pack' },
    });
    expect(JSON.stringify(view)).not.toMatch(/private-|ingredients|productId|productRef|sourceId/u);
  });

  it('preserves weekly package price and exact per-date allocation independently', () => {
    const dates = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'];
    const view = customerPurchaseLineView(
      {
        lineId: 'weekly-line',
        type: 'weekly',
        displayName: 'Historical weekly package',
        quantity: 2,
        unitPricePaise: 5000,
        lineTotalPaise: 10000,
        deliveryWeek: '2026-12-21',
        mealPeriod: 'lunch',
        selections: dates.map((deliveryDate) => ({
          deliveryDate,
          slot: 'noon',
          unitsPerOffer: 1,
          product,
        })),
        weeklyDailyAllocations: dates.map((deliveryDate, index) => ({
          deliveryDate,
          unitMerchandisePaise: [1000, 1000, 1000, 1000, 1000][index],
          merchandisePaise: [2000, 2000, 2000, 2000, 2000][index],
        })),
      },
      {
        cancelledQuantity: 1,
        remainingByDate: dates.map((deliveryDate) => ({ deliveryDate, quantity: 1 })),
      },
    );

    expect(view.lineTotalPaise).toBe(10000);
    expect(view.dailyAllocations.reduce((sum, row) => sum + row.merchandisePaise, 0)).toBe(10000);
    expect(view.remainingByDate).toHaveLength(5);
    expect(view).not.toHaveProperty('sourceId');
  });

  it('preserves independently priced combo components without component prices', () => {
    const view = customerPurchaseLineView({
      lineId: 'combo-line',
      type: 'combo',
      displayName: 'Historical family combo',
      quantity: 1,
      unitPricePaise: 3200,
      lineTotalPaise: 3200,
      deliveryDate: '2026-12-22',
      slot: 'evening',
      components: [{ quantityPerOffer: 2, product }],
    });

    expect(view).toMatchObject({ type: 'combo', unitPricePaise: 3200, lineTotalPaise: 3200 });
    expect(view.components[0]).toEqual({
      quantityPerOffer: 2,
      product: expect.objectContaining({ productName: 'Historical greens' }),
    });
    expect(view.components[0]).not.toHaveProperty('unitPricePaise');
    expect(JSON.stringify(view)).not.toMatch(/private-|ingredients|productId|productRef/u);
  });

  it('fails closed when cancellation or weekly allocation cannot reconcile to the immutable line', () => {
    const line = {
      lineId: 'weekly-line',
      type: 'weekly',
      displayName: 'Historical weekly package',
      quantity: 1,
      unitPricePaise: 5000,
      lineTotalPaise: 5000,
      deliveryWeek: '2026-12-21',
      mealPeriod: 'lunch',
      selections: ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'].map(
        (deliveryDate) => ({ deliveryDate, slot: 'noon', unitsPerOffer: 1, product }),
      ),
      weeklyDailyAllocations: [
        {
          deliveryDate: '2026-12-21',
          unitMerchandisePaise: 1000,
          merchandisePaise: 1000,
        },
        {
          deliveryDate: '2026-12-22',
          unitMerchandisePaise: 1000,
          merchandisePaise: 1000,
        },
        {
          deliveryDate: '2026-12-23',
          unitMerchandisePaise: 1000,
          merchandisePaise: 1000,
        },
        {
          deliveryDate: '2026-12-24',
          unitMerchandisePaise: 1000,
          merchandisePaise: 1000,
        },
        {
          deliveryDate: '2026-12-25',
          unitMerchandisePaise: 1000,
          merchandisePaise: 999,
        },
      ],
    };

    expect(() => customerPurchaseLineView(line)).toThrow(
      expect.objectContaining({ code: 'PURCHASE_SNAPSHOT_INCONSISTENT', statusCode: 409 }),
    );
    expect(() =>
      customerPurchaseLineView({ ...line, type: 'daily' }, { cancelledQuantity: 2 }),
    ).toThrow(expect.objectContaining({ code: 'PURCHASE_SNAPSHOT_INCONSISTENT', statusCode: 409 }));
  });
});
