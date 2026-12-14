import { DELIVERY_SLOTS, ORDERING_POLICIES } from './catalog.constants.js';

export const BUSINESS_TIME_ZONE = 'Asia/Kolkata';
export const MENU_PLANNING_HORIZON_DAYS = 90;
export const ORDERING_OPEN_MINUTES = 15 * 60;
export const BREAKFAST_CLOSE_MINUTES = 21 * 60;
export const ORDERING_CLOSE_MINUTES = 24 * 60;
export const STATUS_WARNING_MINUTES = 30;
export const SCHEDULING_LIMITS = Object.freeze({
  offeringsPerMenu: 30,
  dateMenuRangeDays: 31,
  page: 500_000,
  pageSize: 100,
  reasonLength: 240,
  customerMessageLength: 160,
});

export const MEAL_PERIODS = Object.freeze(['breakfast', 'lunch', 'dinner']);
export const WEEKLY_PACKAGE_LIMITS = Object.freeze({
  name: 100,
  description: 1000,
  pricePaise: 10000000,
});
export const SPECIAL_DAY_LIMITS = Object.freeze({
  name: 100,
  description: 2000,
  offerings: 100,
  variantsPerOffering: 50,
  totalVariants: 500,
  deliveryDates: 31,
  deliveryPlanningDays: 90,
  visibilityDays: 366,
  displayOrder: 1000,
});
export const SPECIAL_DAY_PRESENTATION_STYLES = Object.freeze([
  'default',
  'festive',
  'seasonal',
  'celebration',
]);
export const WEEKLY_PACKAGE_REASON_CODES = Object.freeze([
  'PACKAGE_NOT_CONFIGURED',
  'PACKAGE_INACTIVE',
  'PACKAGE_UNAVAILABLE',
  'BOOKING_NOT_OPEN',
  'BOOKING_CLOSED',
  'WRONG_BOOKING_DAY',
  'INCOMPLETE_WEEKLY_MENU',
  'OPERATIONAL_CLOSURE',
  'NO_ELIGIBLE_MEAL',
  'INVALID_SELECTED_MEAL',
  'STALE_DELIVERY_WEEK',
  'ADVANCE_BOOKING_NOT_SUPPORTED',
  'NO_ELIGIBLE_OFFERINGS',
  'EVENT_NOT_AVAILABLE',
]);
export const SCHEDULING_POLICIES = ORDERING_POLICIES;
export const SCHEDULING_SLOTS = DELIVERY_SLOTS;
export const DELIVERY_SLOT_LOCAL_WINDOWS = Object.freeze({
  morning: Object.freeze({ start: '07:00:00', end: '09:00:00' }),
  noon: Object.freeze({ start: '12:00:00', end: '14:00:00' }),
  evening: Object.freeze({ start: '16:30:00', end: '18:30:00' }),
});

export const ORDERING_REASON_CODES = Object.freeze({
  INVALID_DELIVERY_DATE: 'INVALID_DELIVERY_DATE',
  DELIVERY_DATE_NOT_NEXT_DAY: 'DELIVERY_DATE_NOT_NEXT_DAY',
  ORDERING_NOT_OPEN: 'ORDERING_NOT_OPEN',
  ORDERING_CLOSED: 'ORDERING_CLOSED',
  BREAKFAST_ORDERING_CLOSED: 'BREAKFAST_ORDERING_CLOSED',
  MORNING_SLOT_UNAVAILABLE: 'MORNING_SLOT_UNAVAILABLE',
  WEEKEND_MEAL_UNAVAILABLE: 'WEEKEND_MEAL_UNAVAILABLE',
  KITCHEN_CLOSED: 'KITCHEN_CLOSED',
  NEW_ORDERS_SUSPENDED: 'NEW_ORDERS_SUSPENDED',
  MEAL_PERIOD_CLOSED: 'MEAL_PERIOD_CLOSED',
  CATEGORY_ORDERING_CLOSED: 'CATEGORY_ORDERING_CLOSED',
  PRODUCT_UNAVAILABLE: 'PRODUCT_UNAVAILABLE',
  VARIANT_UNAVAILABLE: 'VARIANT_UNAVAILABLE',
  MEAL_MENU_UNAVAILABLE: 'MEAL_MENU_UNAVAILABLE',
  DELIVERY_DATE_CLOSED: 'DELIVERY_DATE_CLOSED',
  DELIVERY_SLOT_CLOSED: 'DELIVERY_SLOT_CLOSED',
  NO_ELIGIBLE_DELIVERY_SLOTS: 'NO_ELIGIBLE_DELIVERY_SLOTS',
  ELIGIBILITY_INPUTS_UNRESOLVED: 'ELIGIBILITY_INPUTS_UNRESOLVED',
  CUSTOMER_NOT_VISIBLE: 'CUSTOMER_NOT_VISIBLE',
  CATALOG_REFERENCE_INELIGIBLE: 'CATALOG_REFERENCE_INELIGIBLE',
  SEASONAL_UNAVAILABLE: 'SEASONAL_UNAVAILABLE',
});

export const ORDERING_REASON_MESSAGES = Object.freeze({
  INVALID_DELIVERY_DATE: 'Choose a valid delivery date.',
  DELIVERY_DATE_NOT_NEXT_DAY: 'Regular orders are available for the next delivery day only.',
  ORDERING_NOT_OPEN: 'Ordering opens at 3:00 PM.',
  ORDERING_CLOSED: 'Ordering is closed for this delivery day.',
  BREAKFAST_ORDERING_CLOSED: 'Breakfast ordering is closed for this delivery day.',
  MORNING_SLOT_UNAVAILABLE: 'The morning delivery slot is no longer available.',
  WEEKEND_MEAL_UNAVAILABLE: 'Meals are not available for this weekend delivery date.',
  KITCHEN_CLOSED: 'The kitchen is currently closed.',
  NEW_ORDERS_SUSPENDED: 'New orders are temporarily paused.',
  MEAL_PERIOD_CLOSED: 'This meal period is temporarily unavailable.',
  CATEGORY_ORDERING_CLOSED: 'This item is temporarily unavailable for ordering.',
  PRODUCT_UNAVAILABLE: 'This product is temporarily unavailable.',
  VARIANT_UNAVAILABLE: 'This selling option is temporarily unavailable.',
  MEAL_MENU_UNAVAILABLE: 'A published meal selection is not available for this date.',
  DELIVERY_DATE_CLOSED: 'Delivery is unavailable for this date.',
  DELIVERY_SLOT_CLOSED: 'This delivery slot is unavailable.',
  NO_ELIGIBLE_DELIVERY_SLOTS: 'No delivery slots are currently available.',
  ELIGIBILITY_INPUTS_UNRESOLVED: 'Availability could not be confirmed. Please try again.',
  CUSTOMER_NOT_VISIBLE: 'This item is not currently available in the catalog.',
  CATALOG_REFERENCE_INELIGIBLE: 'This item is not currently available.',
  SEASONAL_UNAVAILABLE: 'This item is outside its seasonal availability period.',
});

export const ORDERING_REASON_PRECEDENCE = Object.freeze(Object.keys(ORDERING_REASON_CODES));

export const ORDERING_WARNING_CODES = Object.freeze({
  OPENING_SOON: 'ORDERING_OPENING_SOON',
  BREAKFAST_CLOSING_SOON: 'BREAKFAST_CLOSING_SOON',
  MORNING_CUTOFF_SOON: 'MORNING_SLOT_CUTOFF_SOON',
  CLOSING_SOON: 'ORDERING_CLOSING_SOON',
});

export const ORDERING_WARNING_MESSAGES = Object.freeze({
  ORDERING_OPENING_SOON: 'Ordering opens in 30 minutes.',
  BREAKFAST_CLOSING_SOON: 'Breakfast ordering closes in 30 minutes.',
  MORNING_SLOT_CUTOFF_SOON: 'The morning delivery option closes in 30 minutes.',
  ORDERING_CLOSING_SOON: 'Ordering closes in 30 minutes.',
});
