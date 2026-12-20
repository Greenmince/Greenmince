import { describe, expect, it, vi } from 'vitest';
import {
  addBusinessDays,
  assertPlanningDateRange,
  businessDateTimeToUtc,
  getBusinessDateTime,
  getDeliverySlotBoundaries,
  getBusinessWeekday,
  getNextBusinessDate,
  getWeeklyPackageWeek,
  getWeeklyPackageBookingState,
  isBusinessDate,
  isWithinPlanningHorizon,
} from '../../../src/utils/scheduling/businessTime.js';
import {
  createOrderingEligibilityEvaluator,
  evaluateHomepageAvailability,
  evaluateOrderingEligibility,
  normalizeWeekendMealExceptions,
} from '../../../src/modules/scheduling/orderingEligibility.js';

const activeCategory = (overrides = {}) => ({ status: 'active', archivedAt: null, ...overrides });
const activeProduct = (
  policy = 'regular',
  slots = ['morning', 'noon', 'evening'],
  overrides = {},
) => ({
  _id: 'product-1',
  status: 'active',
  archivedAt: null,
  orderingPolicy: policy,
  allowedDeliverySlots: slots,
  orderAcceptanceEnabled: true,
  ...overrides,
});
const activeVariant = (overrides = {}) => ({
  id: 'variant-1',
  status: 'active',
  archivedAt: null,
  orderAcceptanceEnabled: true,
  ...overrides,
});
const openOperations = (overrides = {}) => ({
  resolved: true,
  kitchenOperating: true,
  newOrderAcceptance: true,
  mealPeriodAcceptance: { breakfast: true, lunch: true, dinner: true },
  deliveryDateClosures: [],
  deliverySlotClosures: [],
  ...overrides,
});
const menu = {
  resolved: true,
  published: true,
  eligible: true,
  mealPeriod: 'breakfast',
  deliveryDate: '2026-05-11',
  productId: 'product-1',
  variantId: 'variant-1',
};
const evaluateAt = ({
  instant = '2026-05-10T09:30:00.000Z',
  deliveryDate = '2026-05-11',
  policy = 'regular',
  slots = ['morning', 'noon', 'evening'],
  product = activeProduct(policy, slots),
  variant = activeVariant(),
  primaryCategoryPath = [activeCategory()],
  promotionalPlacements = [],
  operational = openOperations(),
  weekendMealExceptions = [],
  selectedSlot,
  menuSelection = menu,
} = {}) =>
  evaluateOrderingEligibility({
    now: new Date(instant),
    deliveryDate,
    product,
    variant,
    primaryCategoryPath,
    promotionalPlacements,
    operational,
    weekendMealExceptions,
    menu:
      menuSelection === menu
        ? {
            ...menu,
            deliveryDate: getNextBusinessDate(new Date(instant)),
            mealPeriod: policy,
          }
        : menuSelection,
    selectedSlot,
  });

describe('Asia/Kolkata business time utilities', () => {
  it('calculates weekly package dates and Sunday booking boundaries in Asia/Kolkata', () => {
    const beforeOpen = new Date('2026-05-10T09:29:59.999Z');
    const opens = new Date('2026-05-10T09:30:00.000Z');
    const beforeBreakfastClose = new Date('2026-05-10T15:29:59.999Z');
    const breakfastCloses = new Date('2026-05-10T15:30:00.000Z');
    const midnight = new Date('2026-05-10T18:30:00.000Z');
    expect(getWeeklyPackageWeek(opens, 'lunch')).toEqual({
      bookingSunday: '2026-05-10',
      deliveryDates: ['2026-05-11', '2026-05-12', '2026-05-13', '2026-05-14', '2026-05-15'],
    });
    expect(getWeeklyPackageBookingState(beforeOpen, 'lunch')).toBe('not_open');
    expect(getWeeklyPackageBookingState(opens, 'lunch')).toBe('open');
    expect(getWeeklyPackageBookingState(beforeBreakfastClose, 'breakfast')).toBe('open');
    expect(getWeeklyPackageBookingState(breakfastCloses, 'breakfast')).toBe('closed');
    expect(
      getWeeklyPackageWeek(breakfastCloses, 'breakfast', { discovery: true }).bookingSunday,
    ).toBe('2026-05-17');
    expect(getWeeklyPackageBookingState(midnight, 'lunch')).toBe('closed');
    expect(getWeeklyPackageBookingState(new Date('2026-05-11T18:30:00.001Z'), 'lunch')).toBe(
      'wrong_booking_day',
    );
    expect(
      getWeeklyPackageWeek(new Date('2026-12-27T09:30:00.000Z'), 'lunch').deliveryDates,
    ).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
    expect(
      getWeeklyPackageWeek(new Date('2024-02-25T09:30:00.000Z'), 'lunch').deliveryDates,
    ).toEqual(['2024-02-26', '2024-02-27', '2024-02-28', '2024-02-29', '2024-03-01']);
    expect(
      getWeeklyPackageWeek(new Date('2026-05-16T12:00:00.000Z'), 'lunch', {
        discovery: true,
      }).bookingSunday,
    ).toBe('2026-05-17');
  });

  it('keeps ordinary daily cutoff enforcement while weekly meal checks ignore that daily window', () => {
    const instant = new Date('2026-05-10T16:30:00.000Z'); // Sunday 22:00 IST
    const input = {
      now: instant,
      deliveryDate: '2026-05-11',
      product: activeProduct('breakfast', ['morning'], { type: 'meal' }),
      variant: activeVariant(),
      primaryCategoryPath: [activeCategory()],
      operational: openOperations(),
      menu: {
        resolved: true,
        published: true,
        eligible: true,
        mealPeriod: 'breakfast',
        deliveryDate: '2026-05-11',
        productId: 'product-1',
        variantId: 'variant-1',
      },
      selectedSlot: 'morning',
    };
    expect(evaluateOrderingEligibility(input).eligible).toBe(false);
    expect(
      evaluateOrderingEligibility({ ...input, evaluationMode: 'weekly-package' }).eligible,
    ).toBe(true);
  });

  it('converts UTC instants into the business date across UTC date transitions', () => {
    expect(getBusinessDateTime(new Date('2026-05-10T18:29:59.999Z'))).toMatchObject({
      businessDate: '2026-05-10',
      hour: 23,
      minute: 59,
      second: 59,
      millisecond: 999,
    });
    expect(getBusinessDateTime(new Date('2026-05-10T18:30:00.000Z'))).toMatchObject({
      businessDate: '2026-05-11',
      hour: 0,
      minute: 0,
      second: 0,
      millisecond: 0,
    });
    expect(businessDateTimeToUtc('2026-05-11', '00:00:00.000').toISOString()).toBe(
      '2026-05-10T18:30:00.000Z',
    );
  });

  it('validates Gregorian dates and handles leap, month-end, year-end, and weekday arithmetic', () => {
    expect(isBusinessDate('2024-02-29')).toBe(true);
    expect(isBusinessDate('2025-02-29')).toBe(false);
    expect(isBusinessDate('2026-13-01')).toBe(false);
    expect(isBusinessDate('2026-2-01')).toBe(false);
    expect(addBusinessDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addBusinessDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addBusinessDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(getBusinessWeekday('2026-05-10')).toBe(0);
    expect(getNextBusinessDate(new Date('2026-05-10T18:30:00.000Z'))).toBe('2026-05-12');
    expect(() => addBusinessDays('2026-02-30', 1)).toThrow(TypeError);
    expect(() => businessDateTimeToUtc('2026-05-11', '24:00:00')).toThrow(TypeError);
  });

  it('uses a consistent inclusive 90-day horizon and inclusive range endpoints', () => {
    const now = new Date('2026-05-10T08:00:00.000Z'); // Business date May 10.
    expect(isWithinPlanningHorizon('2026-05-10', now)).toBe(true);
    expect(isWithinPlanningHorizon('2026-08-08', now)).toBe(true);
    expect(isWithinPlanningHorizon('2026-08-09', now)).toBe(false);
    expect(() =>
      assertPlanningDateRange({ startDate: '2026-05-10', endDate: '2026-08-08', instant: now }),
    ).not.toThrow();
    expect(() =>
      assertPlanningDateRange({ startDate: '2026-05-10', endDate: '2026-08-09', instant: now }),
    ).toThrow(RangeError);
  });

  it('converts delivery slot windows to UTC with exclusive ends', () => {
    expect(getDeliverySlotBoundaries('2026-05-11', 'morning')).toEqual({
      slot: 'morning',
      startsAt: '2026-05-11T01:30:00.000Z',
      endsAt: '2026-05-11T03:30:00.000Z',
      endExclusive: true,
    });
    expect(getDeliverySlotBoundaries('2026-05-11', 'noon').startsAt).toBe(
      '2026-05-11T06:30:00.000Z',
    );
    expect(getDeliverySlotBoundaries('2026-05-11', 'evening').startsAt).toBe(
      '2026-05-11T11:00:00.000Z',
    );
    expect(() => getDeliverySlotBoundaries('2026-02-30', 'morning')).toThrow(TypeError);
    expect(() => getDeliverySlotBoundaries('2026-05-11', 'overnight')).toThrow(TypeError);
  });

  it('does not depend on the host timezone', () => {
    const previous = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(getBusinessDateTime(new Date('2026-05-10T18:30:00.000Z')).businessDate).toBe(
        '2026-05-11',
      );
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});

describe('automatic ordering and slot eligibility', () => {
  it.each([
    ['2026-05-10T09:29:59.999Z', 'ORDERING_NOT_OPEN'],
    ['2026-05-10T09:30:00.000Z', null],
    ['2026-05-10T15:29:59.999Z', null],
    ['2026-05-10T15:30:00.000Z', null],
    ['2026-05-10T18:29:59.999Z', null],
    ['2026-05-10T18:30:00.000Z', 'ORDERING_CLOSED'],
  ])('applies general boundaries at %s', (instant, expectedReason) => {
    const target = getNextBusinessDate(new Date(instant));
    const result = evaluateAt({ instant, deliveryDate: target, slots: ['noon', 'evening'] });
    if (expectedReason) expect(result.reasonCodes).toContain(expectedReason);
    else expect(result.eligible).toBe(true);
  });

  it.each([
    ['2026-05-10T15:29:59.999Z', null],
    ['2026-05-10T15:30:00.000Z', 'BREAKFAST_ORDERING_CLOSED'],
    ['2026-05-10T15:59:59.999Z', 'BREAKFAST_ORDERING_CLOSED'],
    ['2026-05-10T16:00:00.000Z', 'BREAKFAST_ORDERING_CLOSED'],
  ])('closes breakfast at 21:00 inclusive for %s', (instant, expectedReason) => {
    const result = evaluateAt({
      instant,
      policy: 'breakfast',
      slots: ['morning'],
      deliveryDate: getNextBusinessDate(new Date(instant)),
    });
    if (expectedReason) expect(result.reasonCodes).toContain(expectedReason);
    else expect(result.eligible).toBe(true);
  });

  it('closes exactly at midnight and does not roll a requested delivery date forward', () => {
    const result = evaluateAt({
      instant: '2026-05-10T18:30:00.000Z',
      deliveryDate: '2026-05-11',
    });
    expect(result.businessDate).toBe('2026-05-11');
    expect(result.targetDeliveryDate).toBe('2026-05-12');
    expect(result.reasonCodes).toContain('ORDERING_CLOSED');
    expect(result.reasonCodes).toContain('DELIVERY_DATE_NOT_NEXT_DAY');
    expect(result.currentlyEligibleSlots).toEqual([]);
  });

  it('keeps policy slots bounded, ordered, and distinct from current slot eligibility', () => {
    for (const subset of [
      ['morning'],
      ['noon'],
      ['evening'],
      ['morning', 'noon'],
      ['morning', 'evening'],
      ['noon', 'evening'],
      ['morning', 'noon', 'evening'],
    ]) {
      const result = evaluateAt({ slots: subset, selectedSlot: subset[0] });
      expect(result.configuredSlots).toEqual(
        ['morning', 'noon', 'evening'].filter((slot) => subset.includes(slot)),
      );
      expect(result.currentlyEligibleSlots).toEqual(result.configuredSlots);
      expect(result.deliverySlotWindows[subset[0]]).toEqual(
        getDeliverySlotBoundaries('2026-05-11', subset[0]),
      );
      expect(result.selectedSlotEligible).toBe(true);
    }
    const late = evaluateAt({ instant: '2026-05-10T15:30:00.000Z', slots: ['morning', 'evening'] });
    expect(late.configuredSlots).toEqual(['morning', 'evening']);
    expect(late.currentlyEligibleSlots).toEqual(['evening']);
    expect(late.eligible).toBe(true);
    expect(late.reasonCodes).toEqual([]);
    expect(late.unavailableSlotReasons.morning).toBe('MORNING_SLOT_UNAVAILABLE');
    expect(
      evaluateAt({
        instant: '2026-05-10T15:30:00.000Z',
        slots: ['morning', 'evening'],
        selectedSlot: 'morning',
      }).reasonCodes,
    ).toContain('MORNING_SLOT_UNAVAILABLE');
    expect(
      evaluateAt({ instant: '2026-05-10T15:30:00.000Z', slots: ['morning'] }).reasonCodes,
    ).toContain('MORNING_SLOT_UNAVAILABLE');
    expect(evaluateAt({ selectedSlot: 'evening' }).eligible).toBe(true);
    expect(evaluateAt({ selectedSlot: 'noon', slots: ['evening'] })).toMatchObject({
      eligible: false,
      selectedSlotEligible: false,
    });
  });

  it.each([
    ['lunch', ['noon']],
    ['dinner', ['evening']],
  ])('enforces the fixed %s slot', (policy, slots) => {
    expect(evaluateAt({ policy, slots, menuSelection: menu }).eligible).toBe(true);
    expect(() => evaluateAt({ policy, slots: ['morning'] })).toThrow(TypeError);
  });

  it('rejects unsupported policies, selected slots, and duplicate configured slots', () => {
    expect(() => evaluateAt({ product: activeProduct('brunch', ['morning']) })).toThrow(TypeError);
    expect(() => evaluateAt({ selectedSlot: 'late_night' })).toThrow(TypeError);
    expect(() => evaluateAt({ product: activeProduct('regular', ['noon', 'noon']) })).toThrow(
      TypeError,
    );
    expect(
      evaluateAt({ product: activeProduct('regular', ['morning'], { type: 'meal' }) }).reasonCodes,
    ).toContain('ELIGIBILITY_INPUTS_UNRESOLVED');
  });

  it('uses Step 22.2 compatibility defaults for legacy catalog fields', () => {
    expect(
      evaluateAt({
        product: { _id: 'product-1', status: 'active', archivedAt: null },
        variant: { id: 'variant-1', status: 'active', archivedAt: null },
        primaryCategoryPath: [{ status: 'active', archivedAt: null }],
      }),
    ).toMatchObject({
      eligible: true,
      configuredSlots: ['morning', 'noon', 'evening'],
      catalog: {
        staticProductAvailable: true,
        staticVariantAvailable: true,
        primaryCategoryOrderingOpen: true,
      },
    });
  });

  it('uses a trusted injected clock once per evaluation', () => {
    const clock = vi.fn(() => new Date('2026-05-10T09:30:00.000Z'));
    const evaluator = createOrderingEligibilityEvaluator({ clock });
    expect(
      evaluator.evaluate({
        deliveryDate: '2026-05-11',
        product: activeProduct(),
        variant: activeVariant(),
        primaryCategoryPath: [activeCategory()],
        operational: openOperations(),
      }).evaluatedAt,
    ).toBe('2026-05-10T09:30:00.000Z');
    expect(clock).toHaveBeenCalledTimes(1);
  });
});

describe('delivery dates, catalog restrictions, and operational state', () => {
  it('applies seasonal inclusive boundaries to delivery dates', () => {
    const inSeason = evaluateAt({
      product: activeProduct('breakfast', ['morning'], {
        seasonalAvailability: { startDate: '2026-05-11', endDate: '2026-05-11' },
      }),
      policy: 'breakfast',
      slots: ['morning'],
    });
    const outOfSeason = evaluateAt({
      product: activeProduct('breakfast', ['morning'], {
        seasonalAvailability: { startDate: '2026-05-12', endDate: '2026-05-20' },
      }),
      policy: 'breakfast',
      slots: ['morning'],
    });
    expect(inSeason.eligible).toBe(true);
    expect(outOfSeason.reasonCodes).toContain('SEASONAL_UNAVAILABLE');
  });
  it('applies meal weekdays from delivery date and scopes weekend exceptions to one period', () => {
    const fridayForSaturday = evaluateAt({
      instant: '2026-05-15T09:30:00.000Z',
      deliveryDate: '2026-05-16',
      policy: 'lunch',
      slots: ['noon'],
    });
    expect(fridayForSaturday.reasonCodes).toContain('WEEKEND_MEAL_UNAVAILABLE');
    const saturdayForSunday = evaluateAt({
      instant: '2026-05-16T09:30:00.000Z',
      deliveryDate: '2026-05-17',
      policy: 'dinner',
      slots: ['evening'],
    });
    expect(saturdayForSunday.reasonCodes).toContain('WEEKEND_MEAL_UNAVAILABLE');
    const sundayForMonday = evaluateAt({
      instant: '2026-05-17T09:30:00.000Z',
      deliveryDate: '2026-05-18',
      policy: 'breakfast',
      slots: ['morning'],
    });
    expect(sundayForMonday.eligible).toBe(true);
    const saturdayLunchException = evaluateAt({
      instant: '2026-05-15T09:30:00.000Z',
      deliveryDate: '2026-05-16',
      policy: 'lunch',
      slots: ['noon'],
      weekendMealExceptions: [{ deliveryDate: '2026-05-16', mealPeriod: 'lunch', enabled: true }],
    });
    expect(saturdayLunchException.eligible).toBe(true);
    expect(
      evaluateAt({
        instant: '2026-05-15T09:30:00.000Z',
        deliveryDate: '2026-05-16',
        policy: 'breakfast',
        slots: ['morning'],
        weekendMealExceptions: [{ deliveryDate: '2026-05-16', mealPeriod: 'lunch', enabled: true }],
      }).reasonCodes,
    ).toContain('WEEKEND_MEAL_UNAVAILABLE');
  });

  it('requires a resolved published meal selection matching the product and variant', () => {
    expect(
      evaluateAt({ policy: 'breakfast', slots: ['morning'], menuSelection: null }).reasonCodes,
    ).toContain('ELIGIBILITY_INPUTS_UNRESOLVED');
    expect(
      evaluateAt({
        policy: 'breakfast',
        slots: ['morning'],
        menuSelection: { ...menu, published: false },
      }).reasonCodes,
    ).toContain('MEAL_MENU_UNAVAILABLE');
    expect(
      evaluateAt({
        policy: 'breakfast',
        slots: ['morning'],
        menuSelection: { ...menu, variantId: 'other' },
      }).reasonCodes,
    ).toContain('MEAL_MENU_UNAVAILABLE');
    expect(
      evaluateAt({
        policy: 'breakfast',
        slots: ['morning'],
        menuSelection: { ...menu, deliveryDate: '2026-05-12' },
      }).reasonCodes,
    ).toContain('MEAL_MENU_UNAVAILABLE');
    expect(
      evaluateAt({
        policy: 'breakfast',
        slots: ['morning'],
        menuSelection: { ...menu, mealPeriod: 'dinner' },
      }).reasonCodes,
    ).toContain('MEAL_MENU_UNAVAILABLE');
  });

  it('requires resolved operational inputs and never lets a reopen bypass the clock', () => {
    expect(evaluateAt({ operational: null }).reasonCodes).toContain(
      'ELIGIBILITY_INPUTS_UNRESOLVED',
    );
    expect(
      evaluateAt({ operational: openOperations({ kitchenOperating: false }) }).reasonCodes,
    ).toContain('KITCHEN_CLOSED');
    expect(
      evaluateAt({ operational: openOperations({ newOrderAcceptance: false }) }).reasonCodes,
    ).toContain('NEW_ORDERS_SUSPENDED');
    expect(
      evaluateAt({
        operational: openOperations({
          mealPeriodAcceptance: { breakfast: false, lunch: true, dinner: true },
        }),
        policy: 'breakfast',
        slots: ['morning'],
      }).reasonCodes,
    ).toContain('MEAL_PERIOD_CLOSED');
    expect(
      evaluateAt({
        instant: '2026-05-10T08:00:00.000Z',
        operational: openOperations(),
      }).reasonCodes,
    ).toContain('ORDERING_NOT_OPEN');
  });

  it('fails closed when a resolved operational snapshot omits one meal-period decision', () => {
    const result = evaluateAt({
      policy: 'breakfast',
      slots: ['morning'],
      operational: openOperations({ mealPeriodAcceptance: { breakfast: true, lunch: true } }),
    });

    expect(result).toMatchObject({ eligible: false, operational: { resolved: false } });
    expect(result.reasonCodes).toContain('ELIGIBILITY_INPUTS_UNRESOLVED');
    expect(() =>
      evaluateAt({ operational: openOperations({ internalReason: 'do not expose' }) }),
    ).toThrow(TypeError);
  });

  it('applies primary ancestor and product/variant restrictions without promotional bypass', () => {
    const parentClosed = evaluateAt({
      primaryCategoryPath: [activeCategory(), activeCategory({ orderAcceptanceEnabled: false })],
    });
    expect(parentClosed.reasonCodes).toContain('CATEGORY_ORDERING_CLOSED');
    const promoClosed = evaluateAt({
      promotionalPlacements: [
        { categoryPath: [activeCategory({ orderAcceptanceEnabled: false })] },
      ],
    });
    expect(promoClosed.eligible).toBe(true);
    expect(
      evaluateAt({ product: activeProduct('regular', ['noon'], { orderAcceptanceEnabled: false }) })
        .reasonCodes,
    ).toContain('PRODUCT_UNAVAILABLE');
    expect(
      evaluateAt({ variant: activeVariant({ orderAcceptanceEnabled: false }) }).reasonCodes,
    ).toContain('VARIANT_UNAVAILABLE');
    expect(
      evaluateAt({
        primaryCategoryPath: [activeCategory({ customerVisible: false })],
        promotionalPlacements: [{ categoryPath: [activeCategory()] }],
      }).eligible,
    ).toBe(true);
  });

  it('applies date and slot closures and preserves simultaneous safe reason codes', () => {
    const closed = evaluateAt({
      operational: openOperations({
        kitchenOperating: false,
        newOrderAcceptance: false,
        deliveryDateClosures: ['2026-05-11'],
        deliverySlotClosures: [
          { deliveryDate: '2026-05-11', slot: 'morning' },
          { deliveryDate: '2026-05-11', slot: 'noon' },
          { deliveryDate: '2026-05-11', slot: 'evening' },
        ],
      }),
    });
    expect(closed.reasonCodes).toEqual([
      'KITCHEN_CLOSED',
      'NEW_ORDERS_SUSPENDED',
      'DELIVERY_DATE_CLOSED',
      'DELIVERY_SLOT_CLOSED',
    ]);
    expect(closed.currentlyEligibleSlots).toEqual([]);
    expect(closed).not.toHaveProperty('internalReason');
    expect(closed).not.toHaveProperty('composition');
  });

  it('applies persisted date-scoped meal and catalog closures without widening policy', () => {
    const lunch = evaluateAt({
      policy: 'lunch',
      slots: ['noon'],
      menuSelection: { ...menu, mealPeriod: 'lunch' },
      operational: openOperations({
        scopedRestrictions: [
          { scope: 'meal_period', mealPeriod: 'lunch', deliveryDate: '2026-05-11', enabled: false },
        ],
      }),
    });
    expect(lunch.reasonCodes).toContain('MEAL_PERIOD_CLOSED');
    const productClosed = evaluateAt({
      operational: openOperations({
        scopedRestrictions: [
          {
            scope: 'date_product',
            targetId: 'product-1',
            deliveryDate: '2026-05-11',
            enabled: false,
          },
        ],
      }),
    });
    expect(productClosed.reasonCodes).toContain('PRODUCT_UNAVAILABLE');
    const regularDateClosed = evaluateAt({
      operational: openOperations({
        scopedRestrictions: [{ scope: 'regular_date', deliveryDate: '2026-05-11', enabled: false }],
      }),
    });
    expect(regularDateClosed.reasonCodes).toContain('DELIVERY_DATE_CLOSED');
  });

  it('does not let date-specific weekend exceptions override closures or automatic cutoffs', () => {
    const exception = [{ deliveryDate: '2026-05-16', mealPeriod: 'lunch', enabled: true }];
    const closedKitchen = evaluateAt({
      instant: '2026-05-15T09:30:00.000Z',
      deliveryDate: '2026-05-16',
      policy: 'lunch',
      slots: ['noon'],
      weekendMealExceptions: exception,
      operational: openOperations({ kitchenOperating: false }),
    });
    expect(closedKitchen.reasonCodes).toContain('KITCHEN_CLOSED');
    expect(closedKitchen.eligible).toBe(false);
    const afterCutoff = evaluateAt({
      instant: '2026-05-15T18:30:00.000Z',
      deliveryDate: '2026-05-16',
      policy: 'lunch',
      slots: ['noon'],
      weekendMealExceptions: exception,
    });
    expect(afterCutoff.reasonCodes).toContain('ORDERING_CLOSED');
    expect(afterCutoff.eligible).toBe(false);
  });

  it('rejects invalid weekend exception shapes and date mismatches without substitution', () => {
    expect(() =>
      normalizeWeekendMealExceptions([
        { deliveryDate: '2026-05-18', mealPeriod: 'lunch', enabled: true },
      ]),
    ).toThrow(TypeError);
    expect(() =>
      normalizeWeekendMealExceptions([
        { deliveryDate: '2026-05-16', mealPeriod: 'lunch', enabled: true },
        { deliveryDate: '2026-05-16', mealPeriod: 'lunch', enabled: false },
      ]),
    ).toThrow(TypeError);
    expect(evaluateAt({ deliveryDate: '2026-05-12' }).reasonCodes).toContain(
      'DELIVERY_DATE_NOT_NEXT_DAY',
    );
    expect(evaluateAt({ deliveryDate: '2026-05-10' }).reasonCodes).toContain(
      'DELIVERY_DATE_NOT_NEXT_DAY',
    );
    expect(evaluateAt({ deliveryDate: '2026-02-30' }).reasonCodes).toContain(
      'INVALID_DELIVERY_DATE',
    );
  });
});

describe('homepage availability and cutoff warnings', () => {
  const statusAt = (instant, operational = openOperations(), mealAvailability) =>
    evaluateHomepageAvailability({ now: new Date(instant), operational, mealAvailability });

  it.each([
    ['2026-05-10T08:59:59.999Z', false, false, false], // 14:29:59.999 IST
    ['2026-05-10T09:00:00.000Z', true, false, false], // 14:30 IST
    ['2026-05-10T15:00:00.000Z', false, true, false], // 20:30 IST
    ['2026-05-10T18:00:00.000Z', false, false, true], // 23:30 IST
  ])('reports warning intervals at %s', (instant, opening, breakfastClose, generalClose) => {
    expect(
      statusAt(instant, openOperations(), {
        resolved: true,
        breakfast: true,
        lunch: true,
        dinner: true,
      }).warnings,
    ).toMatchObject({
      orderingOpeningSoon: opening,
      breakfastClosingSoon: breakfastClose,
      orderingClosingSoon: generalClose,
    });
  });

  it.each([
    ['2026-05-10T14:59:59.999Z', 'breakfastClosingSoon'], // 20:29:59.999 IST
    ['2026-05-10T17:59:59.999Z', 'orderingClosingSoon'], // 23:29:59.999 IST
  ])('does not report a close warning before its inclusive boundary at %s', (instant, warning) => {
    const status = statusAt(instant, openOperations(), {
      resolved: true,
      breakfast: true,
      lunch: true,
      dinner: true,
    });
    expect(status.warnings[warning]).toBe(false);
  });

  it('suppresses warnings under operational suspension and reports unresolved controls safely', () => {
    expect(
      statusAt('2026-05-10T09:00:00.000Z', openOperations({ kitchenOperating: false })).warnings,
    ).toEqual({
      orderingOpeningSoon: false,
      breakfastClosingSoon: false,
      morningSlotCutoffSoon: false,
      orderingClosingSoon: false,
    });
    expect(statusAt('2026-05-10T09:00:00.000Z', null).effectiveOrdering).toMatchObject({
      state: 'not_open',
      orderableNow: false,
      reasonCode: 'ORDERING_NOT_OPEN',
    });
    expect(statusAt('2026-05-10T09:00:00.000Z', null).kitchen).toBe('unresolved');
    const breakfastWarning = statusAt('2026-05-10T15:00:00.000Z', openOperations(), {
      resolved: true,
      breakfast: true,
      lunch: true,
      dinner: true,
    });
    expect(breakfastWarning.warningCodes).toContain('BREAKFAST_CLOSING_SOON');
    const closedSlots = statusAt(
      '2026-05-10T18:00:00.000Z',
      openOperations({
        deliverySlotClosures: [
          { deliveryDate: '2026-05-11', slot: 'morning' },
          { deliveryDate: '2026-05-11', slot: 'noon' },
          { deliveryDate: '2026-05-11', slot: 'evening' },
        ],
      }),
    );
    expect(closedSlots.warnings.orderingClosingSoon).toBe(false);
    expect(closedSlots.effectiveOrdering).toMatchObject({
      state: 'delivery_slots_closed',
      orderableNow: false,
      reasonCode: 'NO_ELIGIBLE_DELIVERY_SLOTS',
    });
  });

  it('returns safe date boundaries and does not claim meal availability without menus', () => {
    const status = statusAt('2026-05-10T09:30:00.000Z');
    expect(status).toMatchObject({
      businessDate: '2026-05-10',
      targetDeliveryDate: '2026-05-11',
      automaticOrdering: { state: 'open', opensAt: '2026-05-10T09:30:00.000Z' },
      breakfast: {
        state: 'menu_and_catalog_unresolved',
        menuAndDateEligibilityEvaluated: false,
      },
      advisory: true,
      capacityReserved: false,
    });
    expect(status.upcomingBoundaries).toHaveProperty('generalClosesAt');
    expect(status.weekendMealAvailability.breakfast).toBe('weekday_default_applies_menu_required');
  });

  it('reports weekend breakfast as unavailable by default and suppresses its closing warning', () => {
    const status = evaluateHomepageAvailability({
      now: new Date('2026-05-15T15:00:00.000Z'), // Friday 20:30 IST, Saturday delivery.
      operational: openOperations(),
      mealAvailability: { resolved: true, breakfast: true, lunch: true, dinner: true },
    });
    expect(status.weekendMealAvailability.breakfast).toBe('unavailable_by_default');
    expect(status.breakfast.state).toBe('weekend_unavailable_by_default');
    expect(status.breakfast.reasonCode).toBe('WEEKEND_MEAL_UNAVAILABLE');
    expect(status.warnings.breakfastClosingSoon).toBe(false);
  });
});
