import PurchaseSnapshotBucket, {
  PRODUCTS_PER_BUCKET,
  MAX_SNAPSHOT_PRODUCTS,
} from '../../../src/models/PurchaseSnapshotBucket.js';
import {
  ORDER_BSON_MAX_BYTES,
  FULFILLMENT_BSON_MAX_BYTES,
  RECOVERY_BSON_MAX_BYTES,
  MAX_ORDER_LINES,
  MAX_ORDER_FULFILLMENTS,
  MAX_FULFILLMENT_ITEMS,
  MAX_FULFILLMENT_SOURCES,
} from '../../../src/constants/order.constants.js';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import {
  capacitySourcesForFulfillments,
  expandProductionDemand,
  prepareOrderFoundation,
} from '../../../src/modules/orders/orderPreparation.js';
import {
  deriveParentOrderStatus,
  parentOrderStatusLabel,
} from '../../../src/modules/orders/orderPersistence.service.js';
import {
  assertPurchaseItemSnapshotMatchesProduct,
  expandPurchaseSnapshots,
} from '../../../src/modules/orders/purchaseSnapshots.js';
import { digestCartValue } from '../../../src/utils/cart/cartSelection.js';

const productId = new mongoose.Types.ObjectId();
const ingredientId = new mongoose.Types.ObjectId();
const variantId = randomUUID();
const dates = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
const addressId = randomUUID();
const product = {
  productId,
  variantId,
  productName: 'Fresh greens',
  variantName: 'Pack',
  sellingAmount: '250',
  sellingUnit: 'g',
  sellingBaseQuantity: 250_000,
  sellingBaseUnit: 'mg',
  dietaryClassification: 'vegetarian',
  compositionRevision: 'revision-1',
  ingredients: [{ ingredientId, name: 'Spinach', baseUnit: 'mg', quantityBaseUnits: 125_000 }],
};
const address = {
  addressId,
  type: 'home',
  recipientName: 'Customer',
  recipientMobile: '+919876543210',
  houseBuilding: '1 Green Road',
  street: '',
  area: 'Central',
  landmark: '',
  city: 'Pune',
  pinCode: '411001',
  state: 'Maharashtra',
  country: 'India',
  latitude: 18.52,
  longitude: 73.85,
  deliveryInstructions: '',
};

describe('order preparation and production demand', () => {
  it('groups compatible daily, weekly and combo product snapshots by physical date and slot', () => {
    const lines = [
      {
        lineId: randomUUID(),
        type: 'daily',
        sourceId: String(productId),
        sourceRevision: 'daily-r1',
        quantity: 2,
        unitPricePaise: 1000,
        displayName: 'Daily pack',
        deliveryDate: dates[0],
        slot: 'morning',
        product,
      },
      {
        lineId: randomUUID(),
        type: 'weekly',
        sourceId: randomUUID(),
        sourceRevision: 'weekly-r1',
        quantity: 2,
        unitPricePaise: 35_003,
        displayName: 'Weekly breakfast',
        deliveryWeek: dates[0],
        mealPeriod: 'breakfast',
        selections: dates.map((deliveryDate) => ({
          deliveryDate,
          slot: 'morning',
          unitsPerOffer: 1,
          product,
        })),
      },
      {
        lineId: randomUUID(),
        type: 'combo',
        sourceId: randomUUID(),
        sourceRevision: 'combo-r1',
        quantity: 1,
        unitPricePaise: 1500,
        displayName: 'Green combo',
        deliveryDate: dates[0],
        slot: 'morning',
        components: [{ componentId: randomUUID(), quantityPerOffer: 3, product }],
      },
    ];
    const prepared = prepareOrderFoundation({
      lines,
      address,
      customer: {
        customerId: new mongoose.Types.ObjectId(),
        name: 'Customer',
        email: 'customer@example.test',
      },
      cartSelection: {
        operationId: randomUUID(),
        cartId: randomUUID(),
        version: 4,
        selectionDigest: 'a'.repeat(64),
      },
      paymentMethod: 'online',
      deliveryFeeStatus: 'verified',
      deliveryFees: Object.fromEntries(
        dates.map((deliveryDate) => [`${deliveryDate}:morning`, 125]),
      ),
      taxTreatment: 'configured',
    });
    const preparedItem = prepared.fulfillments[0].items[0];
    expect(preparedItem).not.toHaveProperty('dietaryClassification');
    expect(() => assertPurchaseItemSnapshotMatchesProduct(product, preparedItem)).not.toThrow();
    expect(() =>
      assertPurchaseItemSnapshotMatchesProduct(product, {
        ...preparedItem,
        variantName: 'Conflicting historical label',
      }),
    ).toThrow(expect.objectContaining({ code: 'PURCHASE_SNAPSHOT_INCONSISTENT', statusCode: 409 }));
    expect(() =>
      assertPurchaseItemSnapshotMatchesProduct(product, {
        ...preparedItem,
        ingredients: preparedItem.ingredients.map((ingredient) => ({
          ...ingredient,
          totalQuantityBaseUnits: ingredient.totalQuantityBaseUnits + 1,
        })),
      }),
    ).toThrow(expect.objectContaining({ code: 'PURCHASE_SNAPSHOT_INCONSISTENT', statusCode: 409 }));
    expect(prepared.fulfillments).toHaveLength(5);
    expect(prepared.fulfillments.map((item) => item.suffix)).toEqual([
      'F01',
      'F02',
      'F03',
      'F04',
      'F05',
    ]);
    expect(prepared.fulfillments[0].items).toHaveLength(1);
    expect(prepared.fulfillments[0].items[0].quantity).toBe(7);
    expect(prepared.fulfillments[0].commercialLineIds).toHaveLength(3);
    expect(prepared.fulfillments[0].financialAllocation.merchandisePaise).toBe(17_502);
    expect(prepared.fulfillments[0].financialAllocation.codDuePaise).toBe(0);
    expect(prepared.demand.variantDemand.map((item) => item.quantity)).toEqual([7, 2, 2, 2, 2]);
    expect(prepared.demand.ingredientDemand[0].quantityBaseUnits).toBe(875_000);
    expect(prepared.financial.acceptanceReady).toBe(true);
    expect(prepared.order.status).toBe('pending_payment');
  });

  it('aggregates same variant demand across slots and rejects unsafe multiplication', () => {
    const dailyLine = (slot, quantity) => ({
      lineId: randomUUID(),
      type: 'daily',
      quantity,
      unitPricePaise: 100,
      displayName: 'Greens',
      sourceId: String(productId),
      sourceRevision: 'r1',
      deliveryDate: dates[0],
      slot,
      product,
    });
    const { variantDemand, ingredientDemand } = expandProductionDemand([
      dailyLine('morning', 2),
      dailyLine('evening', 3),
    ]);
    expect(variantDemand).toEqual([
      { productId: String(productId), variantId, deliveryDate: dates[0], quantity: 5 },
    ]);
    expect(ingredientDemand[0].quantityBaseUnits).toBe(625_000);
    expect(() =>
      expandProductionDemand([
        {
          ...dailyLine('morning', 100),
          product: {
            ...product,
            ingredients: [
              { ...product.ingredients[0], quantityBaseUnits: Number.MAX_SAFE_INTEGER },
            ],
          },
        },
      ]),
    ).toThrow();
  });

  it('rejects duplicate ingredient identities before creating financial or fulfillment snapshots', () => {
    const duplicated = product.ingredients[0];
    expect(() =>
      prepareOrderFoundation({
        lines: [
          {
            lineId: randomUUID(),
            type: 'daily',
            sourceId: randomUUID(),
            sourceRevision: 'daily-r1',
            quantity: 1,
            unitPricePaise: 500,
            displayName: 'Daily pack',
            deliveryDate: dates[0],
            slot: 'morning',
            product: { ...product, ingredients: [duplicated, duplicated] },
          },
        ],
        address,
        customer: {
          customerId: new mongoose.Types.ObjectId(),
          name: 'Customer',
          email: 'customer@example.test',
        },
        cartSelection: {
          operationId: randomUUID(),
          cartId: randomUUID(),
          version: 1,
          selectionDigest: 'a'.repeat(64),
        },
        paymentMethod: 'online',
        deliveryFeeStatus: 'verified',
        deliveryFees: { [`${dates[0]}:morning`]: 0 },
        taxTreatment: 'configured',
      }),
    ).toThrow(/unique/u);
  });

  it('rejects invalid order bounds, weekly dates and cart versions before persistence', () => {
    const daily = {
      lineId: randomUUID(),
      type: 'daily',
      sourceId: randomUUID(),
      sourceRevision: 'daily-r1',
      quantity: 1,
      unitPricePaise: 500,
      displayName: 'Daily pack',
      deliveryDate: dates[0],
      slot: 'morning',
      product,
    };
    const common = {
      address,
      customer: {
        customerId: new mongoose.Types.ObjectId(),
        name: 'Customer',
        email: 'customer@example.test',
      },
      cartSelection: {
        operationId: randomUUID(),
        cartId: randomUUID(),
        version: -1,
        selectionDigest: 'a'.repeat(64),
      },
      paymentMethod: 'online',
      deliveryFeeStatus: 'verified',
      deliveryFees: { [`${dates[0]}:morning`]: 0 },
      taxTreatment: 'configured',
    };
    expect(() => prepareOrderFoundation({ ...common, lines: [daily] })).toThrow(
      /Cart version is invalid/u,
    );
    expect(() => prepareOrderFoundation({ ...common, lines: [] })).toThrow(/supported bound/u);
    expect(() =>
      prepareOrderFoundation({
        ...common,
        cartSelection: { ...common.cartSelection, version: 0 },
        lines: [
          {
            ...daily,
            lineId: randomUUID(),
            type: 'weekly',
            packageId: randomUUID(),
            deliveryWeek: dates[0],
            mealPeriod: 'breakfast',
            selections: dates.map((deliveryDate, index) => ({
              deliveryDate: index === 4 ? '2026-12-19' : deliveryDate,
              slot: 'morning',
              unitsPerOffer: 1,
              product,
            })),
          },
        ],
      }),
    ).toThrow(/exact Monday-to-Friday configuration/u);
  });

  it('derives the approved parent status set from accepted fulfillment state', () => {
    expect(deriveParentOrderStatus({ purchaseOutcome: 'pending_payment' })).toBe('pending_payment');
    expect(deriveParentOrderStatus({ purchaseOutcome: 'failed' })).toBe('failed');
    expect(deriveParentOrderStatus({ purchaseOutcome: 'expired' })).toBe('expired');
    expect(deriveParentOrderStatus({ fulfillments: [{ status: 'scheduled' }] })).toBe('confirmed');
    expect(
      deriveParentOrderStatus({ fulfillments: [{ status: 'preparing' }, { status: 'scheduled' }] }),
    ).toBe('in_progress');
    expect(deriveParentOrderStatus({ fulfillments: [{ status: 'delivery_failed' }] })).toBe(
      'in_progress',
    );
    expect(
      deriveParentOrderStatus({
        fulfillments: [{ status: 'delivered' }, { status: 'closed_unfulfilled' }],
      }),
    ).toBe('partially_completed');
    expect(
      deriveParentOrderStatus({ fulfillments: [{ status: 'delivered' }, { status: 'cancelled' }] }),
    ).toBe('partially_completed');
    expect(deriveParentOrderStatus({ fulfillments: [{ status: 'delivered' }] })).toBe('completed');
    expect(deriveParentOrderStatus({ fulfillments: [{ status: 'cancelled' }] })).toBe('cancelled');
    expect(deriveParentOrderStatus({ fulfillments: [{ status: 'closed_unfulfilled' }] })).toBe(
      'closed_unfulfilled',
    );
    expect(() => deriveParentOrderStatus({ fulfillments: [{ status: 'voided' }] })).toThrow(
      /invalid fulfillment status/u,
    );
    expect(parentOrderStatusLabel('in_progress')).toBe('In Progress');
  });

  it('preserves capacity demand attribution for each physical fulfillment and delivery date', () => {
    const first = randomUUID();
    const second = randomUUID();
    expect(
      capacitySourcesForFulfillments([
        {
          fulfillmentId: first,
          deliveryDate: dates[0],
          items: [{ productId, variantId, quantity: 2 }],
        },
        {
          fulfillmentId: second,
          deliveryDate: dates[0],
          items: [{ productId, variantId, quantity: 3 }],
        },
      ]),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          productId: String(productId),
          variantId,
          deliveryDate: dates[0],
          fulfillmentId: first,
          quantity: 2,
        }),
        expect.objectContaining({
          productId: String(productId),
          variantId,
          deliveryDate: dates[0],
          fulfillmentId: second,
          quantity: 3,
        }),
      ]),
    );
  });

  it('coalesces repeated item rows within one fulfillment without merging its source identity', () => {
    const fulfillmentId = randomUUID();
    const result = capacitySourcesForFulfillments([
      {
        fulfillmentId,
        deliveryDate: dates[0],
        items: [
          { productId, variantId, quantity: 2 },
          { productId, variantId, quantity: 3 },
        ],
      },
    ]);

    expect(result).toEqual([
      {
        productId: String(productId),
        variantId,
        deliveryDate: dates[0],
        fulfillmentId,
        quantity: 5,
      },
    ]);
  });
});

describe('bounded purchase composition storage', () => {
  it('resolves a valid requested weekly date from a larger bucket-backed purchase and rejects bad selected refs', async () => {
    const orderId = randomUUID();
    const customerId = new mongoose.Types.ObjectId();
    const lineId = randomUUID();
    const compositionKey = digestCartValue(product);
    const productRef = `0.${digestCartValue({ orderId, compositionKey })}`;
    const order = {
      orderId,
      customerId,
      termsSnapshot: {
        compositionVersion: 2,
        lines: [
          {
            lineId,
            type: 'weekly',
            quantity: 2,
            selections: dates.map((deliveryDate) => ({
              deliveryDate,
              slot: 'morning',
              unitsPerOffer: 1,
              productRef,
            })),
          },
        ],
      },
    };
    const fulfillment = {
      orderId,
      customerId,
      compositionVersion: 2,
      deliveryDate: dates[0],
      slot: 'morning',
      items: [
        {
          productId,
          variantId,
          productRef,
          compositionKey,
          quantity: 2,
          sources: [{ lineId, offerType: 'weekly', units: 2 }],
        },
      ],
    };
    const query = {
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      session: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([{ orderId, customerId, bucket: 0, products: [product] }]),
    };
    const find = vi.spyOn(PurchaseSnapshotBucket, 'find').mockReturnValue(query);
    try {
      await expect(expandPurchaseSnapshots(order, [fulfillment], null)).rejects.toMatchObject({
        code: 'PURCHASE_SNAPSHOT_INCONSISTENT',
        statusCode: 409,
      });
      const expanded = await expandPurchaseSnapshots(order, [fulfillment], null, {
        allowPartialFulfillments: true,
        deliveryDateRange: { from: dates[0], to: dates[0] },
      });
      expect(expanded.fulfillments[0].items[0]).toMatchObject({
        productName: product.productName,
        dietaryClassification: product.dietaryClassification,
        quantity: 2,
      });
      await expect(
        expandPurchaseSnapshots(
          order,
          [
            {
              ...fulfillment,
              items: [{ ...fulfillment.items[0], productRef: `0.${'f'.repeat(64)}` }],
            },
          ],
          null,
          {
            allowPartialFulfillments: true,
            deliveryDateRange: { from: dates[0], to: dates[0] },
          },
        ),
      ).rejects.toMatchObject({ code: 'PURCHASE_SNAPSHOT_INCONSISTENT', statusCode: 409 });
      query.lean.mockResolvedValue([
        {
          orderId,
          customerId,
          bucket: 0,
          products: [
            product,
            { ...product, productId: new mongoose.Types.ObjectId(), variantId: randomUUID() },
          ],
        },
      ]);
      await expect(
        expandPurchaseSnapshots(order, [fulfillment], null, {
          allowPartialFulfillments: true,
          deliveryDateRange: { from: dates[0], to: dates[0] },
        }),
      ).rejects.toMatchObject({ code: 'PURCHASE_SNAPSHOT_INCONSISTENT', statusCode: 409 });
      await expect(
        expandPurchaseSnapshots(order, [], null, {
          allowPartialFulfillments: true,
          deliveryDateRange: { from: dates[0], to: dates[0] },
        }),
      ).rejects.toMatchObject({ code: 'PURCHASE_SNAPSHOT_INCONSISTENT', statusCode: 409 });
    } finally {
      find.mockRestore();
    }
  });

  it('bounds independent maximum UTF-8 fields and cardinalities with BSON serialization', async () => {
    const id = randomUUID();
    const oid = new mongoose.Types.ObjectId();
    const wide = (count) => String.fromCodePoint(0x7c73).repeat(count);
    const max = Number.MAX_SAFE_INTEGER;
    const ref = '124.' + 'f'.repeat(64);
    const bytes = (value) => mongoose.mongo.BSON.serialize(value).byteLength;
    const many = (n, value) =>
      Array.from({ length: n }, () =>
        value !== null && typeof value === 'object'
          ? mongoose.mongo.BSON.deserialize(mongoose.mongo.BSON.serialize(value))
          : value,
      );
    const component = { componentId: id, quantityPerOffer: max, productRef: ref };
    const selection = {
      deliveryDate: dates[0],
      slot: 'morning',
      unitsPerOffer: max,
      productRef: ref,
    };
    const dailyAllocation = {
      _id: oid,
      deliveryDate: dates[0],
      quantity: max,
      merchandisePaise: max,
      unitMerchandisePaise: max,
    };
    // Count all optional line types simultaneously: no valid checkout can exceed this row.
    const line = {
      lineId: id,
      type: 'weekly',
      sourceId: wide(36),
      sourceRevision: wide(80),
      quantity: max,
      unitPricePaise: max,
      lineTotalPaise: max,
      deliveryDate: dates[0],
      deliveryWeek: dates[0],
      slot: 'morning',
      mealPeriod: 'breakfast',
      displayName: wide(120),
      productRef: ref,
      selections: many(5, selection),
      components: many(20, component),
      weeklyDailyAllocations: many(5, dailyAllocation),
    };
    const allocation = {
      fulfillmentId: id,
      suffix: 'F500',
      deliveryDate: dates[0],
      slot: 'morning',
      merchandisePaise: max,
      deliveryFeePaise: max,
      codDuePaise: max,
    };
    // Covers document wrappers, recipient/address, all scalar state, 40 milestones and versioning.
    const metadataAllowance = 64 * 1024;
    const orderBound =
      metadataAllowance +
      bytes({
        lines: many(MAX_ORDER_LINES, line),
        lineIds: many(MAX_ORDER_LINES, id),
        fulfillmentAllocations: many(MAX_ORDER_FULFILLMENTS, allocation),
      });
    const item = {
      productId: oid,
      variantId: id,
      productRef: ref,
      compositionKey: 'f'.repeat(64),
      quantity: max,
      ingredients: [],
      sources: [],
    };
    const source = { lineId: id, componentId: id, offerType: 'weekly', units: max };
    // Each source occurs once in its physical group. Six bytes cover the BSON type and index cstring through index 1999.
    const fulfillmentBound =
      metadataAllowance +
      bytes({
        items: many(MAX_FULFILLMENT_ITEMS, item),
        commercialLineIds: many(MAX_ORDER_LINES, id),
      }) +
      MAX_FULFILLMENT_SOURCES * (bytes(source) + 6);
    const largestProduct = {
      productId: oid,
      variantId: id,
      productName: wide(120),
      variantName: wide(80),
      sellingAmount: wide(24),
      sellingUnit: 'serving',
      sellingBaseQuantity: max,
      sellingBaseUnit: 'serving',
      dietaryClassification: 'non_vegetarian',
      allergenStatus: 'unknown',
      allergens: many(30, wide(80)),
      compositionRevision: wide(80),
      ingredients: many(50, {
        ingredientId: oid,
        name: wide(100),
        baseUnit: 'each',
        quantityBaseUnits: max,
      }),
    };
    const bucket = new PurchaseSnapshotBucket({
      orderId: id,
      customerId: oid,
      bucket: 124,
      products: many(PRODUCTS_PER_BUCKET, largestProduct),
      __v: 0,
    });
    await bucket.validate();
    const bucketBound = bytes(bucket.toObject());
    console.info(
      'STEP26_6C_BSON_ENVELOPE',
      JSON.stringify({ orderBound, fulfillmentBound, bucketBound }),
    );
    expect(MAX_SNAPSHOT_PRODUCTS).toBe(2000);
    expect(orderBound).toBeLessThan(ORDER_BSON_MAX_BYTES);
    expect(fulfillmentBound).toBeLessThan(FULFILLMENT_BSON_MAX_BYTES);
    expect(bucketBound).toBeLessThan(RECOVERY_BSON_MAX_BYTES);
  });
  it('groups 2,000 distinct variant sources for a single delivery without splitting the group or its fee', () => {
    const lines = Array.from({ length: 100 }, () => ({
      lineId: randomUUID(),
      type: 'combo',
      sourceId: randomUUID(),
      sourceRevision: 'r1',
      quantity: 10,
      unitPricePaise: 5000,
      displayName: 'Combo',
      deliveryDate: dates[0],
      slot: 'noon',
      components: Array.from({ length: 20 }, () => ({
        componentId: randomUUID(),
        quantityPerOffer: 1,
        product: { ...product, productId: new mongoose.Types.ObjectId(), variantId: randomUUID() },
      })),
    }));
    const result = prepareOrderFoundation({
      lines,
      address,
      customer: {
        customerId: new mongoose.Types.ObjectId(),
        name: 'Customer',
        email: 'customer@example.test',
      },
      cartSelection: {
        operationId: randomUUID(),
        cartId: randomUUID(),
        version: 0,
        selectionDigest: 'f'.repeat(64),
      },
      paymentMethod: 'online',
      deliveryFeeStatus: 'verified',
      deliveryFees: { [dates[0] + ':noon']: 2500 },
      taxTreatment: 'configured',
    });
    expect(result.fulfillments).toHaveLength(1);
    expect(result.fulfillments[0].items).toHaveLength(2000);
    expect(result.financial.totalPaise).toBe(5002500);
    expect(result.demand.variantDemand).toHaveLength(2000);
  });
});
