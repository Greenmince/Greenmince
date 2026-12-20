import { describe, expect, it } from 'vitest';
import {
  allocateWeeklyPackage,
  calculateOrderFinancials,
  checkedAdd,
  checkedMultiply,
  checkedSubtract,
} from '../../../src/modules/orders/orderCalculations.js';

const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const dates = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];

describe('order integer-paise calculations', () => {
  it('allocates each package unit chronologically and multiplies afterward', () => {
    const allocations = allocateWeeklyPackage(35_003, dates, 2);
    expect(allocations.map((row) => row.unitMerchandisePaise)).toEqual([
      7001, 7001, 7001, 7000, 7000,
    ]);
    expect(allocations.map((row) => row.merchandisePaise)).toEqual([
      14002, 14002, 14002, 14000, 14000,
    ]);
    expect(allocations.reduce((sum, row) => sum + row.merchandisePaise, 0)).toBe(70_006);
  });

  it('reconciles daily, independent weekly and combo value over physical fulfillments', () => {
    const lines = [
      {
        lineId: id(1),
        type: 'daily',
        quantity: 2,
        unitPricePaise: 500,
        deliveryDate: dates[0],
        slot: 'morning',
      },
      {
        lineId: id(2),
        type: 'weekly',
        quantity: 1,
        unitPricePaise: 35_003,
        selections: dates.map((deliveryDate) => ({ deliveryDate, slot: 'morning' })),
      },
      {
        lineId: id(3),
        type: 'combo',
        quantity: 1,
        unitPricePaise: 1200,
        deliveryDate: dates[4],
        slot: 'evening',
      },
    ];
    const groups = [
      {
        fulfillmentId: id(10),
        suffix: 'F01',
        deliveryDate: dates[0],
        slot: 'morning',
        sources: [{ lineId: id(1) }, { lineId: id(2) }],
      },
      ...dates.slice(1, 4).map((deliveryDate, index) => ({
        fulfillmentId: id(11 + index),
        suffix: `F${String(index + 2).padStart(2, '0')}`,
        deliveryDate,
        slot: 'morning',
        sources: [{ lineId: id(2) }],
      })),
      {
        fulfillmentId: id(14),
        suffix: 'F05',
        deliveryDate: dates[4],
        slot: 'morning',
        sources: [{ lineId: id(2) }],
      },
      {
        fulfillmentId: id(15),
        suffix: 'F06',
        deliveryDate: dates[4],
        slot: 'evening',
        sources: [{ lineId: id(3) }],
      },
    ];
    const fees = Object.fromEntries(groups.map((group) => [group.fulfillmentId, 100]));
    const result = calculateOrderFinancials({
      lines,
      groups,
      deliveryFees: fees,
      paymentMethod: 'online',
      deliveryFeeStatus: 'verified',
      taxTreatment: 'configured',
    });
    expect(result.merchandiseSubtotalPaise).toBe(37_203);
    expect(result.deliveryTotalPaise).toBe(600);
    expect(result.totalPaise).toBe(37_803);
    expect(result.acceptanceReady).toBe(true);
    expect(result.fulfillmentAllocations.map((row) => row.merchandisePaise)).toEqual([
      8001, 7001, 7001, 7000, 7000, 1200,
    ]);
    expect(result.fulfillmentAllocations.every((row) => row.codDuePaise === 0)).toBe(true);
    expect(() =>
      calculateOrderFinancials({
        lines: [lines[0], lines[2]],
        groups,
        deliveryFees: {},
        paymentMethod: 'cod',
        deliveryFeeStatus: 'verified',
        taxTreatment: 'configured',
      }),
    ).toThrow(/online prepaid/u);
  });

  it('keeps unknown delivery fees unknown and distinguishes verified free delivery', () => {
    const lines = [
      {
        lineId: id(1),
        type: 'daily',
        quantity: 1,
        unitPricePaise: 500,
        deliveryDate: dates[0],
        slot: 'morning',
      },
    ];
    const groups = [
      {
        fulfillmentId: id(10),
        suffix: 'F01',
        deliveryDate: dates[0],
        slot: 'morning',
        sources: [{ lineId: id(1) }],
      },
    ];
    const unknown = calculateOrderFinancials({
      lines,
      groups,
      deliveryFeeStatus: 'unknown',
      paymentMethod: 'online',
    });
    expect(unknown).toMatchObject({
      deliveryTotalPaise: null,
      totalPaise: null,
      acceptanceReady: false,
    });
    expect(unknown.fulfillmentAllocations[0]).toMatchObject({
      deliveryFeePaise: null,
      codDuePaise: 0,
    });
    const free = calculateOrderFinancials({
      lines,
      groups,
      deliveryFeeStatus: 'verified',
      deliveryFees: { [id(10)]: 0 },
      paymentMethod: 'online',
      taxTreatment: 'configured',
    });
    expect(free).toMatchObject({ deliveryTotalPaise: 0, totalPaise: 500, acceptanceReady: true });
  });

  it('requires full online payment for any weekly package', () => {
    const weekly = {
      lineId: id(1),
      type: 'weekly',
      quantity: 1,
      unitPricePaise: 1000,
      selections: dates.map((deliveryDate) => ({ deliveryDate, slot: 'morning' })),
    };
    const groups = dates.map((deliveryDate, index) => ({
      fulfillmentId: id(20 + index),
      suffix: `F${String(index + 1).padStart(2, '0')}`,
      deliveryDate,
      slot: 'morning',
      sources: [{ lineId: id(1) }],
    }));
    expect(() =>
      calculateOrderFinancials({
        lines: [weekly],
        groups,
        deliveryFeeStatus: 'verified',
        deliveryFees: Object.fromEntries(groups.map((group) => [group.fulfillmentId, 0])),
        paymentMethod: 'cod',
      }),
    ).toThrow(/online prepaid/u);
  });

  it('rejects negative, fractional, unsafe and overflowing calculations', () => {
    expect(() => checkedAdd(Number.MAX_SAFE_INTEGER, 1)).toThrow(/safe integer/u);
    expect(() => checkedMultiply(Number.MAX_SAFE_INTEGER, 2)).toThrow(/safe integer/u);
    expect(() => checkedSubtract(1, 2)).toThrow(/negative/u);
    expect(() => checkedAdd(-1, 2)).toThrow(/nonnegative/u);
    expect(() => allocateWeeklyPackage(100, dates.slice(0, 4))).toThrow(/five/u);
    expect(() => checkedMultiply(1.5, 2)).toThrow(/safe nonnegative/u);
    expect(() => checkedAdd(Number.MAX_SAFE_INTEGER, 0)).not.toThrow();
    expect(() => allocateWeeklyPackage(35_003, dates, 11)).toThrow(/supported limit/u);
    expect(() => allocateWeeklyPackage(35_003, [dates[0], dates[0], ...dates.slice(2)])).toThrow(
      /unique/u,
    );
  });

  it('rejects incomplete verified fees and preserves unknown tax treatment as not ready', () => {
    const lines = [
      {
        lineId: id(1),
        type: 'daily',
        quantity: 1,
        unitPricePaise: 125,
        deliveryDate: dates[0],
        slot: 'morning',
      },
    ];
    const groups = [
      {
        fulfillmentId: id(10),
        suffix: 'F01',
        deliveryDate: dates[0],
        slot: 'morning',
        sources: [{ lineId: id(1) }],
      },
    ];
    expect(() =>
      calculateOrderFinancials({
        lines,
        groups,
        deliveryFeeStatus: 'verified',
        deliveryFees: {},
        paymentMethod: 'online',
        taxTreatment: 'configured',
      }),
    ).toThrow(/fee is missing/u);
    expect(
      calculateOrderFinancials({
        lines,
        groups,
        deliveryFeeStatus: 'verified',
        deliveryFees: { [id(10)]: 0 },
        paymentMethod: 'online',
        taxTreatment: 'unresolved',
      }),
    ).toMatchObject({
      merchandiseSubtotalPaise: 125,
      deliveryTotalPaise: 0,
      totalPaise: 125,
      acceptanceReady: false,
      taxTreatment: 'unresolved',
    });
    expect(() =>
      calculateOrderFinancials({
        lines,
        groups: [{ ...groups[0], suffix: '' }],
        deliveryFeeStatus: 'verified',
        deliveryFees: { [id(10)]: 0 },
        paymentMethod: 'online',
        taxTreatment: 'configured',
      }),
    ).toThrow(/identity is incomplete/u);
    expect(() =>
      calculateOrderFinancials({
        lines,
        groups: [{ ...groups[0], sources: [] }],
        deliveryFeeStatus: 'verified',
        deliveryFees: { [id(10)]: 0 },
        paymentMethod: 'online',
        taxTreatment: 'configured',
      }),
    ).toThrow(/must belong to one fulfillment/u);
  });

  it('rejects mismatched historical line values, schedule attribution and fee overflow', () => {
    const daily = {
      lineId: id(1),
      type: 'daily',
      quantity: 2,
      unitPricePaise: 500,
      lineTotalPaise: 999,
      deliveryDate: dates[0],
      slot: 'morning',
    };
    const group = {
      fulfillmentId: id(10),
      suffix: 'F01',
      deliveryDate: dates[0],
      slot: 'morning',
      sources: [{ lineId: id(1) }],
    };
    const validLine = { ...daily, lineTotalPaise: 1000 };
    const base = {
      lines: [validLine],
      groups: [group],
      deliveryFeeStatus: 'verified',
      deliveryFees: { [id(10)]: 0 },
      paymentMethod: 'online',
      taxTreatment: 'configured',
    };

    expect(() => calculateOrderFinancials({ ...base, lines: [daily] })).toThrow(
      /line total does not match/u,
    );
    expect(() =>
      calculateOrderFinancials({
        ...base,
        groups: [{ ...group, slot: 'evening' }],
      }),
    ).toThrow(/does not match its accepted schedule/u);
    expect(() =>
      calculateOrderFinancials({
        ...base,
        lines: [
          validLine,
          { ...validLine, lineId: id(2), deliveryDate: dates[1], slot: 'evening' },
        ],
        groups: [
          group,
          {
            ...group,
            fulfillmentId: id(11),
            suffix: 'F02',
            deliveryDate: dates[1],
            slot: 'evening',
            sources: [{ lineId: id(2) }],
          },
        ],
        deliveryFees: { [id(10)]: Number.MAX_SAFE_INTEGER, [id(11)]: 1 },
      }),
    ).toThrow(/safe integer/u);
  });
});
