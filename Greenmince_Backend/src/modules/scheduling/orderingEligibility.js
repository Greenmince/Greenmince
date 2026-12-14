import {
  BREAKFAST_CLOSE_MINUTES,
  MEAL_PERIODS,
  ORDERING_CLOSE_MINUTES,
  ORDERING_OPEN_MINUTES,
  ORDERING_REASON_CODES,
  ORDERING_REASON_MESSAGES,
  ORDERING_REASON_PRECEDENCE,
  SCHEDULING_POLICIES,
  SCHEDULING_SLOTS,
  STATUS_WARNING_MINUTES,
  ORDERING_WARNING_CODES,
  ORDERING_WARNING_MESSAGES,
} from '../../constants/scheduling.constants.js';
import {
  addBusinessDays,
  assertBusinessDate,
  getBusinessDateTime,
  getBusinessWeekday,
  getDailyOrderingBoundaries,
  getDeliverySlotBoundaries,
  getNextBusinessDate,
  getUpcomingOrderingBoundaries,
} from '../../utils/scheduling/businessTime.js';

const fixedSlotByPolicy = Object.freeze({ breakfast: 'morning', lunch: 'noon', dinner: 'evening' });
const slotOrder = new Map(SCHEDULING_SLOTS.map((slot, index) => [slot, index]));

function assertUniqueSlots(slots, label) {
  if (
    !Array.isArray(slots) ||
    slots.some((slot) => !SCHEDULING_SLOTS.includes(slot)) ||
    new Set(slots).size !== slots.length
  ) {
    throw new TypeError(`${label} must contain unique supported delivery slots.`);
  }
}

export function normalizeWeekendMealExceptions(exceptions) {
  if (!Array.isArray(exceptions)) throw new TypeError('Weekend exceptions must be an array.');
  const seen = new Set();
  return exceptions.map((exception) => {
    if (
      !exception ||
      typeof exception !== 'object' ||
      Array.isArray(exception) ||
      !MEAL_PERIODS.includes(exception.mealPeriod) ||
      typeof exception.enabled !== 'boolean'
    ) {
      throw new TypeError('Weekend exception has an unsupported shape.');
    }
    assertBusinessDate(exception.deliveryDate, 'weekend exception deliveryDate');
    const weekday = getBusinessWeekday(exception.deliveryDate);
    if (weekday !== 0 && weekday !== 6) {
      throw new TypeError('Weekend meal exceptions must target Saturday or Sunday.');
    }
    const key = `${exception.deliveryDate}:${exception.mealPeriod}`;
    if (seen.has(key))
      throw new TypeError('Weekend exceptions cannot duplicate a date and meal period.');
    seen.add(key);
    return {
      deliveryDate: exception.deliveryDate,
      mealPeriod: exception.mealPeriod,
      enabled: exception.enabled,
    };
  });
}

function resolveConfiguredSlots(product) {
  const policy = product.orderingPolicy ?? 'regular';
  if (!SCHEDULING_POLICIES.includes(policy))
    throw new TypeError('Unsupported product ordering policy.');
  const configured = product.allowedDeliverySlots ?? SCHEDULING_SLOTS;
  assertUniqueSlots(configured, 'Configured slots');
  if (!configured.length) throw new TypeError('At least one configured delivery slot is required.');
  const fixed = fixedSlotByPolicy[policy];
  if (fixed && (configured.length !== 1 || configured[0] !== fixed)) {
    throw new TypeError('Ordering policy and configured delivery slots are incompatible.');
  }
  return {
    policy,
    configuredSlots: [...configured].sort((a, b) => slotOrder.get(a) - slotOrder.get(b)),
  };
}

function normalizedOperationalState(operational) {
  if (!operational || typeof operational !== 'object' || Array.isArray(operational)) {
    return { resolved: false };
  }
  if (operational.resolved !== true) return { resolved: false };
  const supportedFields = new Set([
    'resolved',
    'kitchenOperating',
    'newOrderAcceptance',
    'mealPeriodAcceptance',
    'deliveryDateClosures',
    'deliverySlotClosures',
    'scopedRestrictions',
  ]);
  if (Object.keys(operational).some((key) => !supportedFields.has(key))) {
    throw new TypeError('Operational snapshot contains unsupported fields.');
  }
  const requiredBooleans = ['kitchenOperating', 'newOrderAcceptance'];
  if (requiredBooleans.some((field) => typeof operational[field] !== 'boolean')) {
    return { resolved: false };
  }
  const dateClosures = operational.deliveryDateClosures;
  const slotClosures = operational.deliverySlotClosures;
  const scopedRestrictions = operational.scopedRestrictions ?? [];
  if (
    !Array.isArray(dateClosures) ||
    !Array.isArray(slotClosures) ||
    !Array.isArray(scopedRestrictions)
  ) {
    return { resolved: false };
  }
  dateClosures.forEach((date) => assertBusinessDate(date, 'deliveryDateClosure'));
  slotClosures.forEach((closure) => {
    if (!closure || typeof closure !== 'object' || Array.isArray(closure)) {
      throw new TypeError('Invalid delivery slot closure.');
    }
    assertBusinessDate(closure.deliveryDate, 'deliverySlotClosure deliveryDate');
    if (!SCHEDULING_SLOTS.includes(closure.slot))
      throw new TypeError('Invalid delivery slot closure.');
  });
  scopedRestrictions.forEach((restriction) => {
    const scopes = [
      'meal_period',
      'category',
      'product',
      'variant',
      'delivery_date',
      'delivery_slot',
      'meals_date',
      'regular_date',
      'date_category',
      'date_product',
      'date_variant',
    ];
    if (
      !restriction ||
      typeof restriction !== 'object' ||
      Array.isArray(restriction) ||
      !scopes.includes(restriction.scope) ||
      typeof restriction.enabled !== 'boolean'
    )
      throw new TypeError('Invalid scoped operational restriction.');
    if (restriction.scope === 'meal_period' && !MEAL_PERIODS.includes(restriction.mealPeriod)) {
      throw new TypeError('Invalid meal-period restriction.');
    }
    if (restriction.scope === 'meal_period' && restriction.deliveryDate !== undefined) {
      assertBusinessDate(restriction.deliveryDate, 'meal-period restriction deliveryDate');
    }
    if (
      ['category', 'product', 'variant', 'date_category', 'date_product', 'date_variant'].includes(
        restriction.scope,
      ) &&
      typeof restriction.targetId !== 'string'
    ) {
      throw new TypeError('Scoped catalog restrictions require a target identifier.');
    }
    if (['delivery_date', 'delivery_slot'].includes(restriction.scope)) {
      assertBusinessDate(restriction.deliveryDate, 'scoped restriction deliveryDate');
    }
    if (
      ['date_category', 'date_product', 'date_variant', 'meals_date', 'regular_date'].includes(
        restriction.scope,
      )
    ) {
      assertBusinessDate(restriction.deliveryDate, 'scoped restriction deliveryDate');
    }
    if (restriction.scope === 'delivery_slot' && !SCHEDULING_SLOTS.includes(restriction.slot)) {
      throw new TypeError('Scoped slot restriction requires a supported slot.');
    }
  });
  if (
    operational.mealPeriodAcceptance !== undefined &&
    (!operational.mealPeriodAcceptance ||
      MEAL_PERIODS.some((period) => typeof operational.mealPeriodAcceptance[period] !== 'boolean'))
  ) {
    return { resolved: false };
  }
  return { resolved: true, value: { ...operational, scopedRestrictions } };
}

function normalizeCatalogState({ product, variant, primaryCategoryPath, promotionalPlacements }) {
  if (!product || typeof product !== 'object' || Array.isArray(product)) return { resolved: false };
  if (!variant || typeof variant !== 'object' || Array.isArray(variant)) return { resolved: false };
  if (
    !Array.isArray(primaryCategoryPath) ||
    primaryCategoryPath.length < 1 ||
    primaryCategoryPath.length > 2
  ) {
    return { resolved: false };
  }
  if (promotionalPlacements !== undefined && !Array.isArray(promotionalPlacements)) {
    return { resolved: false };
  }
  const validRecord = (record) =>
    record &&
    typeof record === 'object' &&
    !Array.isArray(record) &&
    ['active', 'inactive'].includes(record.status) &&
    (record.archivedAt === undefined ||
      record.archivedAt === null ||
      (record.archivedAt instanceof Date && Number.isFinite(record.archivedAt.getTime()))) &&
    (record.orderAcceptanceEnabled === undefined ||
      typeof record.orderAcceptanceEnabled === 'boolean');
  if (!validRecord(product) || !validRecord(variant)) {
    throw new TypeError('Product and variant catalog snapshots have an unsupported shape.');
  }
  if (
    primaryCategoryPath.some(
      (category) =>
        !validRecord(category) ||
        (category.customerVisible !== undefined && typeof category.customerVisible !== 'boolean'),
    )
  ) {
    throw new TypeError('Primary category path has an unsupported shape.');
  }
  if (
    promotionalPlacements?.some(
      (placement) =>
        !placement ||
        typeof placement !== 'object' ||
        Array.isArray(placement) ||
        !Array.isArray(placement.categoryPath) ||
        placement.categoryPath.some(
          (category) =>
            !validRecord(category) ||
            (category.customerVisible !== undefined &&
              typeof category.customerVisible !== 'boolean'),
        ),
    )
  ) {
    throw new TypeError('Promotional category placement has an unsupported shape.');
  }
  const { policy, configuredSlots } = resolveConfiguredSlots(product);
  if (product.type === 'meal' && policy === 'regular') return { resolved: false };
  const archived = (record) => record.archivedAt !== null && record.archivedAt !== undefined;
  const productLifecycleEligible = product.status === 'active' && !archived(product);
  const variantLifecycleEligible = variant.status === 'active' && !archived(variant);
  const referenceEligible = primaryCategoryPath.every(
    (category) => category && category.status === 'active' && !archived(category),
  );
  const lifecycleEligible = productLifecycleEligible && variantLifecycleEligible;
  const customerVisible =
    primaryCategoryPath.every((category) => category.customerVisible !== false) ||
    (promotionalPlacements ?? []).some(
      (placement) =>
        Array.isArray(placement.categoryPath) &&
        placement.categoryPath.length > 0 &&
        placement.categoryPath.every(
          (category) =>
            category &&
            category.status === 'active' &&
            !archived(category) &&
            category.customerVisible !== false,
        ),
    );
  const categoryOrderingOpen = primaryCategoryPath.every(
    (category) => category.orderAcceptanceEnabled !== false,
  );
  const staticProductAvailable = product.orderAcceptanceEnabled !== false;
  const staticVariantAvailable = variant.orderAcceptanceEnabled !== false;
  return {
    resolved: true,
    value: {
      policy,
      configuredSlots,
      lifecycleEligible,
      productLifecycleEligible,
      variantLifecycleEligible,
      referenceEligible,
      customerVisible,
      categoryOrderingOpen,
      staticProductAvailable,
      staticVariantAvailable,
      product,
      variant,
      primaryCategoryPath,
    },
  };
}

function isWeekend(businessDate) {
  const weekday = getBusinessWeekday(businessDate);
  return weekday === 0 || weekday === 6;
}

function orderingWindowState(policy, clock) {
  const minute = clock.minuteOfDay;
  const isBreakfast = policy === 'breakfast';
  if (minute === 0 && clock.second === 0 && clock.millisecond === 0) return 'closed';
  if (minute < ORDERING_OPEN_MINUTES) return 'not_open';
  if (isBreakfast && minute >= BREAKFAST_CLOSE_MINUTES) return 'breakfast_closed';
  if (minute >= ORDERING_CLOSE_MINUTES) return 'closed';
  return 'open';
}

function menuState(menu, product, variant, deliveryDate, mealPeriod) {
  if (!menu || typeof menu !== 'object' || Array.isArray(menu) || menu.resolved !== true) {
    return 'unresolved';
  }
  if (
    typeof menu.published !== 'boolean' ||
    typeof menu.eligible !== 'boolean' ||
    typeof menu.productId !== 'string' ||
    typeof menu.variantId !== 'string' ||
    typeof menu.deliveryDate !== 'string' ||
    !MEAL_PERIODS.includes(menu.mealPeriod)
  ) {
    return 'unresolved';
  }
  if (
    menu.published !== true ||
    menu.eligible !== true ||
    menu.deliveryDate !== deliveryDate ||
    menu.mealPeriod !== mealPeriod ||
    menu.productId !== String(product._id ?? product.id ?? '') ||
    menu.variantId !== String(variant.id ?? '')
  ) {
    return 'ineligible';
  }
  return 'eligible';
}

function orderedReasonCodes(reasons) {
  const unique = new Set(reasons);
  return ORDERING_REASON_PRECEDENCE.filter((code) => unique.has(code));
}

function safeMessage(reasonCode) {
  return (
    ORDERING_REASON_MESSAGES[reasonCode] ?? ORDERING_REASON_MESSAGES.ELIGIBILITY_INPUTS_UNRESOLVED
  );
}

function makeResult({
  now,
  businessDate,
  targetDeliveryDate,
  window,
  catalog,
  operational,
  mealPeriod,
  menuEligibility,
  policy,
  reasons,
  eligibleSlots,
  configuredSlots,
  selectedSlot,
  clock,
}) {
  const reasonCodes = orderedReasonCodes(reasons);
  const reasonCode = reasonCodes[0] ?? null;
  const selectedSlotEligible = selectedSlot === undefined || eligibleSlots.includes(selectedSlot);
  const eligible = reasonCodes.length === 0 && eligibleSlots.length > 0 && selectedSlotEligible;
  return {
    eligible,
    reasonCode: reasonCode ?? (eligible ? null : ORDERING_REASON_CODES.NO_ELIGIBLE_DELIVERY_SLOTS),
    reasonCodes: reasonCode
      ? reasonCodes
      : eligible
        ? []
        : [ORDERING_REASON_CODES.NO_ELIGIBLE_DELIVERY_SLOTS],
    message: reasonCode
      ? safeMessage(reasonCode)
      : eligible
        ? null
        : safeMessage('NO_ELIGIBLE_DELIVERY_SLOTS'),
    evaluatedAt: now.toISOString(),
    businessDate,
    targetDeliveryDate,
    orderingWindow: window,
    catalog: {
      resolved: catalog.resolved,
      lifecycleEligible: catalog.value?.lifecycleEligible ?? null,
      productLifecycleEligible: catalog.value?.productLifecycleEligible ?? null,
      variantLifecycleEligible: catalog.value?.variantLifecycleEligible ?? null,
      referenceEligible: catalog.value?.referenceEligible ?? null,
      customerVisible: catalog.value?.customerVisible ?? null,
      staticProductAvailable: catalog.value?.staticProductAvailable ?? null,
      staticVariantAvailable: catalog.value?.staticVariantAvailable ?? null,
      primaryCategoryOrderingOpen: catalog.value?.categoryOrderingOpen ?? null,
    },
    operational: {
      resolved: operational.resolved,
      kitchenOperating: operational.value?.kitchenOperating ?? null,
      newOrderAcceptance: operational.value?.newOrderAcceptance ?? null,
      mealPeriodAcceptance: mealPeriod
        ? (operational.value?.mealPeriodAcceptance?.[mealPeriod] ?? null)
        : 'not_applicable',
      deliveryDateClosed: operational.value
        ? operational.value.deliveryDateClosures.includes(targetDeliveryDate) ||
          operational.value.scopedRestrictions.some(
            (restriction) =>
              !restriction.enabled &&
              restriction.scope === 'delivery_date' &&
              restriction.deliveryDate === targetDeliveryDate,
          )
        : null,
      closedSlots: operational.value
        ? SCHEDULING_SLOTS.filter(
            (slot) =>
              operational.value.deliverySlotClosures.some(
                (closure) => closure.deliveryDate === targetDeliveryDate && closure.slot === slot,
              ) ||
              operational.value.scopedRestrictions.some(
                (restriction) =>
                  !restriction.enabled &&
                  restriction.scope === 'delivery_slot' &&
                  restriction.deliveryDate === targetDeliveryDate &&
                  restriction.slot === slot,
              ),
          )
        : null,
    },
    mealPeriod,
    orderingPolicy: policy,
    menuEligibility,
    configuredSlots,
    currentlyEligibleSlots: eligibleSlots,
    deliverySlotWindows: Object.fromEntries(
      eligibleSlots.map((slot) => [slot, getDeliverySlotBoundaries(targetDeliveryDate, slot)]),
    ),
    selectedSlot: selectedSlot ?? null,
    selectedSlotEligible,
    unavailableSlotReasons: {
      ...(clock.minuteOfDay >= BREAKFAST_CLOSE_MINUTES && configuredSlots.includes('morning')
        ? { morning: ORDERING_REASON_CODES.MORNING_SLOT_UNAVAILABLE }
        : {}),
      ...(operational.value?.deliverySlotClosures
        ?.filter((closure) => closure.deliveryDate === targetDeliveryDate)
        .reduce((reasonsBySlot, closure) => {
          reasonsBySlot[closure.slot] = ORDERING_REASON_CODES.DELIVERY_SLOT_CLOSED;
          return reasonsBySlot;
        }, {}) ?? {}),
    },
    status: {
      automaticOrdering: window.state,
      effectiveOrdering: eligible ? 'eligible' : 'unavailable',
      morningCutoffReached: clock.minuteOfDay >= BREAKFAST_CLOSE_MINUTES,
    },
    advisory: true,
    capacityReserved: false,
  };
}

export function evaluateOrderingEligibility({
  now,
  deliveryDate,
  product,
  variant,
  primaryCategoryPath,
  promotionalPlacements = [],
  operational,
  weekendMealExceptions = [],
  menu,
  selectedSlot,
  evaluationMode = 'daily',
}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError('A trusted valid UTC evaluation instant is required.');
  }
  if (selectedSlot !== undefined && !SCHEDULING_SLOTS.includes(selectedSlot)) {
    throw new TypeError('Selected delivery slot is unsupported.');
  }
  const clock = getBusinessDateTime(now);
  const businessDate = clock.businessDate;
  const targetDeliveryDate = getNextBusinessDate(now);
  const catalog = normalizeCatalogState({
    product,
    variant,
    primaryCategoryPath,
    promotionalPlacements,
  });
  const ops = normalizedOperationalState(operational);
  const exceptions = normalizeWeekendMealExceptions(weekendMealExceptions);
  const policy = catalog.value?.policy ?? product?.orderingPolicy ?? 'regular';
  if (!SCHEDULING_POLICIES.includes(policy))
    throw new TypeError('Unsupported product ordering policy.');
  const { configuredSlots = [] } = catalog.value ?? {};
  const mealPeriod = policy === 'regular' ? null : policy;
  const boundaries = getDailyOrderingBoundaries(businessDate);
  const weeklyEvaluation = evaluationMode === 'weekly-package';
  if (!['daily', 'weekly-package'].includes(evaluationMode))
    throw new TypeError('Unsupported eligibility evaluation mode.');
  const windowState = weeklyEvaluation ? 'open' : orderingWindowState(policy, clock);
  const window = {
    state: windowState,
    opensAt: boundaries.generalOpensAt,
    closesAt: policy === 'breakfast' ? boundaries.breakfastClosesAt : boundaries.generalClosesAt,
    breakfastClosesAt: boundaries.breakfastClosesAt,
    generalClosesAt: boundaries.generalClosesAt,
  };
  const reasons = [];
  let menuEligibility = mealPeriod ? 'unresolved' : 'not_required';
  if (!catalog.resolved || !ops.resolved)
    reasons.push(ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED);
  let requestedDateValid = true;
  if (!deliveryDate || !isSafeBusinessDate(deliveryDate)) {
    reasons.push(ORDERING_REASON_CODES.INVALID_DELIVERY_DATE);
    requestedDateValid = false;
  } else if (!weeklyEvaluation && deliveryDate !== targetDeliveryDate) {
    reasons.push(ORDERING_REASON_CODES.DELIVERY_DATE_NOT_NEXT_DAY);
  }
  if (windowState === 'not_open') reasons.push(ORDERING_REASON_CODES.ORDERING_NOT_OPEN);
  if (windowState === 'closed') reasons.push(ORDERING_REASON_CODES.ORDERING_CLOSED);
  if (windowState === 'breakfast_closed')
    reasons.push(ORDERING_REASON_CODES.BREAKFAST_ORDERING_CLOSED);

  const value = catalog.value;
  if (value) {
    if (!value.productLifecycleEligible) reasons.push(ORDERING_REASON_CODES.PRODUCT_UNAVAILABLE);
    if (!value.variantLifecycleEligible) reasons.push(ORDERING_REASON_CODES.VARIANT_UNAVAILABLE);
    if (!value.referenceEligible) reasons.push(ORDERING_REASON_CODES.CATALOG_REFERENCE_INELIGIBLE);
    if (!value.customerVisible) reasons.push(ORDERING_REASON_CODES.CUSTOMER_NOT_VISIBLE);
    if (!value.categoryOrderingOpen) reasons.push(ORDERING_REASON_CODES.CATEGORY_ORDERING_CLOSED);
    if (!value.staticProductAvailable) reasons.push(ORDERING_REASON_CODES.PRODUCT_UNAVAILABLE);
    if (!value.staticVariantAvailable) reasons.push(ORDERING_REASON_CODES.VARIANT_UNAVAILABLE);
  }

  const seasonalAvailability = product?.seasonalAvailability;
  if (requestedDateValid && seasonalAvailability !== undefined && seasonalAvailability !== null) {
    if (
      typeof seasonalAvailability.startDate !== 'string' ||
      typeof seasonalAvailability.endDate !== 'string' ||
      !isSafeBusinessDate(seasonalAvailability.startDate) ||
      !isSafeBusinessDate(seasonalAvailability.endDate) ||
      seasonalAvailability.startDate > seasonalAvailability.endDate
    ) {
      reasons.push(ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED);
    } else if (
      deliveryDate < seasonalAvailability.startDate ||
      deliveryDate > seasonalAvailability.endDate
    ) {
      reasons.push(ORDERING_REASON_CODES.SEASONAL_UNAVAILABLE);
    }
  }

  const op = ops.value;
  if (op) {
    if (!op.kitchenOperating) reasons.push(ORDERING_REASON_CODES.KITCHEN_CLOSED);
    if (!op.newOrderAcceptance) reasons.push(ORDERING_REASON_CODES.NEW_ORDERS_SUSPENDED);
    if (mealPeriod && !op.mealPeriodAcceptance) {
      reasons.push(ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED);
    } else if (mealPeriod && op.mealPeriodAcceptance[mealPeriod] === false) {
      reasons.push(ORDERING_REASON_CODES.MEAL_PERIOD_CLOSED);
    }
    if (requestedDateValid && op.deliveryDateClosures.includes(deliveryDate)) {
      reasons.push(ORDERING_REASON_CODES.DELIVERY_DATE_CLOSED);
    }
    const restrictions = op.scopedRestrictions ?? [];
    if (
      mealPeriod &&
      restrictions.some(
        (restriction) =>
          !restriction.enabled &&
          restriction.scope === 'meal_period' &&
          restriction.mealPeriod === mealPeriod &&
          (restriction.deliveryDate === undefined || restriction.deliveryDate === deliveryDate),
      )
    )
      reasons.push(ORDERING_REASON_CODES.MEAL_PERIOD_CLOSED);
    if (
      restrictions.some(
        (restriction) =>
          !restriction.enabled &&
          restriction.scope === 'category' &&
          primaryCategoryPath.some(
            (category) => String(category._id ?? category.id) === restriction.targetId,
          ),
      )
    )
      reasons.push(ORDERING_REASON_CODES.CATEGORY_ORDERING_CLOSED);
    if (
      requestedDateValid &&
      restrictions.some(
        (restriction) =>
          !restriction.enabled &&
          restriction.scope === 'date_category' &&
          restriction.deliveryDate === deliveryDate &&
          primaryCategoryPath.some(
            (category) => String(category._id ?? category.id) === restriction.targetId,
          ),
      )
    )
      reasons.push(ORDERING_REASON_CODES.CATEGORY_ORDERING_CLOSED);
    if (
      restrictions.some(
        (restriction) =>
          !restriction.enabled &&
          ['product', 'date_product'].includes(restriction.scope) &&
          (restriction.scope !== 'date_product' || restriction.deliveryDate === deliveryDate) &&
          String(product?._id ?? product?.id ?? '') === restriction.targetId,
      )
    )
      reasons.push(ORDERING_REASON_CODES.PRODUCT_UNAVAILABLE);
    if (
      restrictions.some(
        (restriction) =>
          !restriction.enabled &&
          ['variant', 'date_variant'].includes(restriction.scope) &&
          (restriction.scope !== 'date_variant' || restriction.deliveryDate === deliveryDate) &&
          String(variant?.id ?? '') === restriction.targetId,
      )
    )
      reasons.push(ORDERING_REASON_CODES.VARIANT_UNAVAILABLE);
    if (
      requestedDateValid &&
      restrictions.some(
        (restriction) =>
          !restriction.enabled &&
          (restriction.scope === 'delivery_date' ||
            (restriction.scope === 'meals_date' && Boolean(mealPeriod)) ||
            (restriction.scope === 'regular_date' && !mealPeriod)) &&
          restriction.deliveryDate === deliveryDate,
      )
    )
      reasons.push(ORDERING_REASON_CODES.DELIVERY_DATE_CLOSED);
  }

  if (mealPeriod && requestedDateValid) {
    if (isWeekend(deliveryDate)) {
      const exception = exceptions.find(
        (item) => item.deliveryDate === deliveryDate && item.mealPeriod === mealPeriod,
      );
      if (!exception?.enabled) reasons.push(ORDERING_REASON_CODES.WEEKEND_MEAL_UNAVAILABLE);
    }
    const selectionState = menuState(menu, product ?? {}, variant ?? {}, deliveryDate, mealPeriod);
    menuEligibility = selectionState;
    if (selectionState === 'unresolved')
      reasons.push(ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED);
    else if (selectionState !== 'eligible')
      reasons.push(ORDERING_REASON_CODES.MEAL_MENU_UNAVAILABLE);
  }

  let candidateSlots = value?.configuredSlots ?? [];
  if (
    windowState === 'not_open' ||
    windowState === 'closed' ||
    windowState === 'breakfast_closed'
  ) {
    candidateSlots = [];
  }
  const morningCutoffRemovesSlot =
    !weeklyEvaluation &&
    clock.minuteOfDay >= BREAKFAST_CLOSE_MINUTES &&
    candidateSlots.includes('morning');
  if (!weeklyEvaluation && clock.minuteOfDay >= BREAKFAST_CLOSE_MINUTES) {
    if (selectedSlot === 'morning' && candidateSlots.includes('morning'))
      reasons.push(ORDERING_REASON_CODES.MORNING_SLOT_UNAVAILABLE);
    candidateSlots = candidateSlots.filter((slot) => slot !== 'morning');
  }
  if (mealPeriod)
    candidateSlots = candidateSlots.filter((slot) => slot === fixedSlotByPolicy[mealPeriod]);
  if (op && requestedDateValid) {
    candidateSlots = candidateSlots.filter(
      (slot) =>
        !op.deliverySlotClosures.some(
          (closure) => closure.deliveryDate === deliveryDate && closure.slot === slot,
        ) &&
        !(op.scopedRestrictions ?? []).some(
          (restriction) =>
            !restriction.enabled &&
            restriction.scope === 'delivery_slot' &&
            restriction.deliveryDate === deliveryDate &&
            restriction.slot === slot,
        ),
    );
    const configuredSlotClosed = configuredSlots.some(
      (slot) =>
        op.deliverySlotClosures.some(
          (closure) => closure.deliveryDate === deliveryDate && closure.slot === slot,
        ) ||
        (op.scopedRestrictions ?? []).some(
          (restriction) =>
            !restriction.enabled &&
            restriction.scope === 'delivery_slot' &&
            restriction.deliveryDate === deliveryDate &&
            restriction.slot === slot,
        ),
    );
    if (configuredSlotClosed && !candidateSlots.length) {
      reasons.push(ORDERING_REASON_CODES.DELIVERY_SLOT_CLOSED);
    }
  }
  candidateSlots = [...new Set(candidateSlots)].sort((a, b) => slotOrder.get(a) - slotOrder.get(b));

  if (selectedSlot && !candidateSlots.includes(selectedSlot)) {
    const closedSlot =
      (requestedDateValid &&
        op?.deliverySlotClosures.some(
          (closure) => closure.deliveryDate === deliveryDate && closure.slot === selectedSlot,
        )) ||
      op?.scopedRestrictions?.some(
        (restriction) =>
          !restriction.enabled &&
          restriction.scope === 'delivery_slot' &&
          restriction.deliveryDate === deliveryDate &&
          restriction.slot === selectedSlot,
      );
    if (closedSlot) reasons.push(ORDERING_REASON_CODES.DELIVERY_SLOT_CLOSED);
    else if (
      !weeklyEvaluation &&
      selectedSlot === 'morning' &&
      clock.minuteOfDay >= BREAKFAST_CLOSE_MINUTES
    ) {
      reasons.push(ORDERING_REASON_CODES.MORNING_SLOT_UNAVAILABLE);
    } else reasons.push(ORDERING_REASON_CODES.NO_ELIGIBLE_DELIVERY_SLOTS);
  }
  if (
    !candidateSlots.length &&
    !reasons.includes(ORDERING_REASON_CODES.NO_ELIGIBLE_DELIVERY_SLOTS)
  ) {
    if (morningCutoffRemovesSlot) reasons.push(ORDERING_REASON_CODES.MORNING_SLOT_UNAVAILABLE);
    reasons.push(ORDERING_REASON_CODES.NO_ELIGIBLE_DELIVERY_SLOTS);
  }

  // A blocked global rule suppresses all slot claims; slot candidates remain diagnostic only when
  // the block does not affect the slot set itself (for example an unpublished menu).
  const globalBlock = reasons.some((reason) =>
    [
      ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED,
      ORDERING_REASON_CODES.INVALID_DELIVERY_DATE,
      ORDERING_REASON_CODES.DELIVERY_DATE_NOT_NEXT_DAY,
      ORDERING_REASON_CODES.ORDERING_NOT_OPEN,
      ORDERING_REASON_CODES.ORDERING_CLOSED,
      ORDERING_REASON_CODES.BREAKFAST_ORDERING_CLOSED,
      ORDERING_REASON_CODES.WEEKEND_MEAL_UNAVAILABLE,
      ORDERING_REASON_CODES.KITCHEN_CLOSED,
      ORDERING_REASON_CODES.NEW_ORDERS_SUSPENDED,
      ORDERING_REASON_CODES.MEAL_PERIOD_CLOSED,
      ORDERING_REASON_CODES.CATEGORY_ORDERING_CLOSED,
      ORDERING_REASON_CODES.PRODUCT_UNAVAILABLE,
      ORDERING_REASON_CODES.VARIANT_UNAVAILABLE,
      ORDERING_REASON_CODES.MEAL_MENU_UNAVAILABLE,
      ORDERING_REASON_CODES.DELIVERY_DATE_CLOSED,
      ORDERING_REASON_CODES.CUSTOMER_NOT_VISIBLE,
      ORDERING_REASON_CODES.CATALOG_REFERENCE_INELIGIBLE,
      ORDERING_REASON_CODES.SEASONAL_UNAVAILABLE,
    ].includes(reason),
  );
  const effectiveSlots = globalBlock ? [] : candidateSlots;
  const withoutNoSlot = reasons.filter(
    (reason) => reason !== ORDERING_REASON_CODES.NO_ELIGIBLE_DELIVERY_SLOTS,
  );
  if (!effectiveSlots.length && !withoutNoSlot.length)
    withoutNoSlot.push(ORDERING_REASON_CODES.NO_ELIGIBLE_DELIVERY_SLOTS);
  const finalReasons = withoutNoSlot.length ? withoutNoSlot : reasons;
  return makeResult({
    now,
    businessDate,
    targetDeliveryDate,
    window,
    catalog,
    operational: ops,
    mealPeriod,
    menuEligibility,
    policy,
    reasons: finalReasons,
    eligibleSlots: effectiveSlots,
    configuredSlots,
    selectedSlot,
    clock,
  });
}

function isSafeBusinessDate(value) {
  try {
    assertBusinessDate(value);
    return true;
  } catch {
    return false;
  }
}

export function createOrderingEligibilityEvaluator({ clock = () => new Date() } = {}) {
  if (typeof clock !== 'function') throw new TypeError('Evaluator clock must be a function.');
  return {
    evaluate(input) {
      const now = clock();
      if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        throw new TypeError('Evaluator clock must return a valid Date instant.');
      }
      return evaluateOrderingEligibility({ ...input, now });
    },
  };
}

function globalOperationalBlock(operational) {
  const normalized = normalizedOperationalState(operational);
  if (!normalized.resolved) {
    return {
      resolved: false,
      kitchenOperating: null,
      newOrderAcceptance: null,
      mealPeriodAcceptance: null,
      deliveryDateClosures: [],
      deliverySlotClosures: [],
      scopedRestrictions: [],
    };
  }
  return {
    resolved: true,
    kitchenOperating: normalized.value.kitchenOperating,
    newOrderAcceptance: normalized.value.newOrderAcceptance,
    mealPeriodAcceptance: normalized.value.mealPeriodAcceptance ?? null,
    deliveryDateClosures: normalized.value.deliveryDateClosures,
    deliverySlotClosures: normalized.value.deliverySlotClosures,
    scopedRestrictions: normalized.value.scopedRestrictions,
  };
}

export function evaluateHomepageAvailability({
  now,
  operational,
  weekendMealExceptions = [],
  mealAvailability,
}) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError('A trusted valid UTC evaluation instant is required.');
  }
  const clock = getBusinessDateTime(now);
  const businessDate = clock.businessDate;
  const targetDeliveryDate = addBusinessDays(businessDate, 1);
  const minute = clock.minuteOfDay;
  const state = globalOperationalBlock(operational);
  const mealEligibilityResolved =
    mealAvailability?.resolved === true &&
    MEAL_PERIODS.every((period) => typeof mealAvailability[period] === 'boolean');
  const boundaries = getDailyOrderingBoundaries(businessDate);
  const automaticGeneralOpen = minute >= ORDERING_OPEN_MINUTES && minute < ORDERING_CLOSE_MINUTES;
  const automaticBreakfastOpen =
    minute >= ORDERING_OPEN_MINUTES && minute < BREAKFAST_CLOSE_MINUTES;
  const targetDateClosed =
    state.deliveryDateClosures.includes(targetDeliveryDate) ||
    state.scopedRestrictions.some(
      (restriction) =>
        !restriction.enabled &&
        restriction.scope === 'delivery_date' &&
        restriction.deliveryDate === targetDeliveryDate,
    );
  const breakfastClosedByOperation =
    state.mealPeriodAcceptance?.breakfast === false ||
    state.scopedRestrictions.some(
      (restriction) =>
        !restriction.enabled &&
        ((restriction.scope === 'meal_period' &&
          restriction.mealPeriod === 'breakfast' &&
          (restriction.deliveryDate === undefined ||
            restriction.deliveryDate === targetDeliveryDate)) ||
          (restriction.scope === 'meal_date' &&
            restriction.mealPeriod === 'breakfast' &&
            restriction.deliveryDate === targetDeliveryDate) ||
          (restriction.scope === 'meals_date' && restriction.deliveryDate === targetDeliveryDate)),
    );
  const targetMorningSlotClosed =
    state.deliverySlotClosures?.some(
      (closure) => closure.deliveryDate === targetDeliveryDate && closure.slot === 'morning',
    ) ||
    state.scopedRestrictions.some(
      (restriction) =>
        !restriction.enabled &&
        restriction.scope === 'delivery_slot' &&
        restriction.deliveryDate === targetDeliveryDate &&
        restriction.slot === 'morning',
    );
  const allDeliverySlotsClosed = SCHEDULING_SLOTS.every(
    (slot) =>
      state.deliverySlotClosures?.some(
        (closure) => closure.deliveryDate === targetDeliveryDate && closure.slot === slot,
      ) ||
      state.scopedRestrictions.some(
        (restriction) =>
          !restriction.enabled &&
          restriction.scope === 'delivery_slot' &&
          restriction.deliveryDate === targetDeliveryDate &&
          restriction.slot === slot,
      ),
  );
  const regularProductsClosed = state.scopedRestrictions.some(
    (restriction) =>
      !restriction.enabled &&
      restriction.scope === 'regular_date' &&
      restriction.deliveryDate === targetDeliveryDate,
  );
  const mealPeriodsClosed = MEAL_PERIODS.every(
    (period) =>
      state.mealPeriodAcceptance?.[period] === false ||
      state.scopedRestrictions.some(
        (restriction) =>
          !restriction.enabled &&
          ((restriction.scope === 'meal_period' &&
            restriction.mealPeriod === period &&
            (restriction.deliveryDate === undefined ||
              restriction.deliveryDate === targetDeliveryDate)) ||
            (restriction.scope === 'meal_date' &&
              restriction.mealPeriod === period &&
              restriction.deliveryDate === targetDeliveryDate) ||
            (restriction.scope === 'meals_date' &&
              restriction.deliveryDate === targetDeliveryDate)),
      ),
  );
  const allProductClassesClosed = regularProductsClosed && mealPeriodsClosed;
  const exceptionList = normalizeWeekendMealExceptions(weekendMealExceptions);
  const weekendMealAvailability = {};
  for (const mealPeriod of MEAL_PERIODS) {
    if (!isWeekend(targetDeliveryDate)) {
      weekendMealAvailability[mealPeriod] = 'weekday_default_applies_menu_required';
    } else {
      const allowed = exceptionList.some(
        (exception) =>
          exception.deliveryDate === targetDeliveryDate &&
          exception.mealPeriod === mealPeriod &&
          exception.enabled,
      );
      weekendMealAvailability[mealPeriod] = allowed
        ? 'weekend_exception_enabled_menu_and_other_eligibility_required'
        : 'unavailable_by_default';
    }
  }
  const operationsAllowOrdering =
    state.resolved &&
    state.kitchenOperating &&
    state.newOrderAcceptance &&
    !targetDateClosed &&
    !allDeliverySlotsClosed &&
    !allProductClassesClosed;
  const upcoming = getUpcomingOrderingBoundaries(now);
  const inWarning = (start, end) => minute >= start && minute < end;
  const warnings = {
    orderingOpeningSoon:
      operationsAllowOrdering &&
      inWarning(ORDERING_OPEN_MINUTES - STATUS_WARNING_MINUTES, ORDERING_OPEN_MINUTES),
    breakfastClosingSoon:
      operationsAllowOrdering &&
      state.mealPeriodAcceptance?.breakfast === true &&
      !breakfastClosedByOperation &&
      !targetMorningSlotClosed &&
      weekendMealAvailability.breakfast !== 'unavailable_by_default' &&
      mealEligibilityResolved &&
      mealAvailability.breakfast &&
      inWarning(BREAKFAST_CLOSE_MINUTES - STATUS_WARNING_MINUTES, BREAKFAST_CLOSE_MINUTES),
    morningSlotCutoffSoon:
      operationsAllowOrdering &&
      !targetMorningSlotClosed &&
      inWarning(BREAKFAST_CLOSE_MINUTES - STATUS_WARNING_MINUTES, BREAKFAST_CLOSE_MINUTES),
    orderingClosingSoon:
      operationsAllowOrdering &&
      inWarning(ORDERING_CLOSE_MINUTES - STATUS_WARNING_MINUTES, ORDERING_CLOSE_MINUTES),
  };
  let automaticState = 'closed';
  if (automaticGeneralOpen) automaticState = 'open';
  else if (
    minute < ORDERING_OPEN_MINUTES &&
    !(minute === 0 && clock.second === 0 && clock.millisecond === 0)
  )
    automaticState = 'not_open';
  const effectiveState =
    automaticState !== 'open'
      ? automaticState
      : !state.resolved
        ? 'unresolved'
        : !state.kitchenOperating
          ? 'kitchen_closed'
          : !state.newOrderAcceptance
            ? 'new_orders_suspended'
            : targetDateClosed
              ? 'delivery_date_closed'
              : allDeliverySlotsClosed
                ? 'delivery_slots_closed'
                : allProductClassesClosed
                  ? 'delivery_date_closed'
                  : automaticState;
  const warningCodes = [
    warnings.orderingOpeningSoon && ORDERING_WARNING_CODES.OPENING_SOON,
    warnings.breakfastClosingSoon && ORDERING_WARNING_CODES.BREAKFAST_CLOSING_SOON,
    warnings.morningSlotCutoffSoon && ORDERING_WARNING_CODES.MORNING_CUTOFF_SOON,
    warnings.orderingClosingSoon && ORDERING_WARNING_CODES.CLOSING_SOON,
  ].filter(Boolean);
  const warningMessages = warningCodes.map((code) => ORDERING_WARNING_MESSAGES[code]);
  const breakfastEffectiveState =
    !state.resolved || !state.kitchenOperating || !state.newOrderAcceptance
      ? 'operationally_unavailable'
      : targetDateClosed || breakfastClosedByOperation
        ? 'closed_by_operation'
        : !automaticBreakfastOpen
          ? minute >= BREAKFAST_CLOSE_MINUTES
            ? 'closed'
            : 'not_open'
          : mealEligibilityResolved
            ? mealAvailability.breakfast
              ? 'eligible_now'
              : 'unavailable_by_other_eligibility'
            : 'menu_and_catalog_unresolved';
  const morningAutomaticState =
    automaticGeneralOpen && minute < BREAKFAST_CLOSE_MINUTES
      ? 'clock_eligible'
      : minute >= BREAKFAST_CLOSE_MINUTES
        ? 'unavailable_after_cutoff'
        : 'not_open';
  const morningEffectiveState =
    !state.resolved || !state.kitchenOperating || !state.newOrderAcceptance
      ? 'operationally_unavailable'
      : targetDateClosed || targetMorningSlotClosed
        ? 'closed_by_operation'
        : morningAutomaticState;
  const effectiveOrderingReasonCode =
    effectiveState === 'not_open'
      ? ORDERING_REASON_CODES.ORDERING_NOT_OPEN
      : effectiveState === 'closed'
        ? ORDERING_REASON_CODES.ORDERING_CLOSED
        : effectiveState === 'unresolved'
          ? ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED
          : effectiveState === 'kitchen_closed'
            ? ORDERING_REASON_CODES.KITCHEN_CLOSED
            : effectiveState === 'new_orders_suspended'
              ? ORDERING_REASON_CODES.NEW_ORDERS_SUSPENDED
              : effectiveState === 'delivery_date_closed'
                ? ORDERING_REASON_CODES.DELIVERY_DATE_CLOSED
                : effectiveState === 'delivery_slots_closed'
                  ? ORDERING_REASON_CODES.NO_ELIGIBLE_DELIVERY_SLOTS
                  : null;
  const breakfastWeekendClosed = weekendMealAvailability.breakfast === 'unavailable_by_default';
  const breakfastReasonCode = !automaticBreakfastOpen
    ? minute >= BREAKFAST_CLOSE_MINUTES
      ? ORDERING_REASON_CODES.BREAKFAST_ORDERING_CLOSED
      : automaticState === 'closed'
        ? ORDERING_REASON_CODES.ORDERING_CLOSED
        : ORDERING_REASON_CODES.ORDERING_NOT_OPEN
    : !state.resolved
      ? ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED
      : !state.kitchenOperating
        ? ORDERING_REASON_CODES.KITCHEN_CLOSED
        : !state.newOrderAcceptance
          ? ORDERING_REASON_CODES.NEW_ORDERS_SUSPENDED
          : targetDateClosed
            ? ORDERING_REASON_CODES.DELIVERY_DATE_CLOSED
            : breakfastClosedByOperation
              ? ORDERING_REASON_CODES.MEAL_PERIOD_CLOSED
              : breakfastWeekendClosed
                ? ORDERING_REASON_CODES.WEEKEND_MEAL_UNAVAILABLE
                : targetMorningSlotClosed
                  ? ORDERING_REASON_CODES.DELIVERY_SLOT_CLOSED
                  : !mealEligibilityResolved
                    ? ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED
                    : !mealAvailability.breakfast
                      ? ORDERING_REASON_CODES.MEAL_MENU_UNAVAILABLE
                      : null;
  const morningReasonCode =
    morningAutomaticState === 'unavailable_after_cutoff'
      ? ORDERING_REASON_CODES.MORNING_SLOT_UNAVAILABLE
      : morningAutomaticState === 'not_open'
        ? automaticState === 'closed'
          ? ORDERING_REASON_CODES.ORDERING_CLOSED
          : ORDERING_REASON_CODES.ORDERING_NOT_OPEN
        : !state.resolved
          ? ORDERING_REASON_CODES.ELIGIBILITY_INPUTS_UNRESOLVED
          : !state.kitchenOperating
            ? ORDERING_REASON_CODES.KITCHEN_CLOSED
            : !state.newOrderAcceptance
              ? ORDERING_REASON_CODES.NEW_ORDERS_SUSPENDED
              : targetDateClosed
                ? ORDERING_REASON_CODES.DELIVERY_DATE_CLOSED
                : targetMorningSlotClosed
                  ? ORDERING_REASON_CODES.DELIVERY_SLOT_CLOSED
                  : null;
  return {
    evaluatedAt: now.toISOString(),
    businessDate,
    targetDeliveryDate,
    timeZone: 'Asia/Kolkata',
    kitchen: state.resolved ? (state.kitchenOperating ? 'open' : 'closed') : 'unresolved',
    newOrderAcceptance: state.resolved
      ? state.newOrderAcceptance
        ? 'accepting'
        : 'suspended'
      : 'unresolved',
    automaticOrdering: {
      state: automaticState,
      opensAt: boundaries.generalOpensAt,
      closesAt: boundaries.generalClosesAt,
    },
    effectiveOrdering: {
      state: effectiveState,
      orderableNow: effectiveState === 'open',
      reasonCode: effectiveOrderingReasonCode,
      message: effectiveOrderingReasonCode ? safeMessage(effectiveOrderingReasonCode) : null,
    },
    breakfast: {
      state:
        breakfastWeekendClosed && automaticBreakfastOpen
          ? 'weekend_unavailable_by_default'
          : breakfastEffectiveState,
      reasonCode: breakfastReasonCode,
      message: breakfastReasonCode ? safeMessage(breakfastReasonCode) : null,
      automaticState: automaticBreakfastOpen
        ? 'open'
        : minute >= BREAKFAST_CLOSE_MINUTES
          ? 'closed'
          : 'not_open',
      closesAt: boundaries.breakfastClosesAt,
      menuAndDateEligibilityEvaluated: mealEligibilityResolved,
    },
    morningSlot: {
      state: morningEffectiveState,
      reasonCode: morningReasonCode,
      message: morningReasonCode ? safeMessage(morningReasonCode) : null,
      automaticState: morningAutomaticState,
      cutoffAt: boundaries.breakfastClosesAt,
    },
    warnings,
    warningCodes,
    warningMessages,
    weekendMealAvailability,
    upcomingBoundaries: upcoming,
    advisory: true,
    capacityReserved: false,
  };
}
