import {
  BUSINESS_TIME_ZONE,
  DELIVERY_SLOT_LOCAL_WINDOWS,
  MENU_PLANNING_HORIZON_DAYS,
  SCHEDULING_SLOTS,
} from '../../constants/scheduling.constants.js';

const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/u;
const timeZoneFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function utcDateFromParts(year, month, day) {
  const value = new Date(0);
  value.setUTCHours(0, 0, 0, 0);
  value.setUTCFullYear(year, month - 1, day);
  return value;
}

export function isBusinessDate(value) {
  if (typeof value !== 'string') return false;
  const match = datePattern.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = utcDateFromParts(year, month, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day
  );
}

export function assertBusinessDate(value, field = 'business date') {
  if (!isBusinessDate(value)) throw new TypeError(`${field} must be a valid YYYY-MM-DD date.`);
  return value;
}

export function getBusinessDateTime(instant) {
  if (!(instant instanceof Date) || !Number.isFinite(instant.getTime())) {
    throw new TypeError('A valid UTC Date instant is required.');
  }
  const parts = Object.fromEntries(
    timeZoneFormatter
      .formatToParts(instant)
      .filter(({ type }) => type !== 'literal')
      .map(({ type, value }) => [type, Number(value)]),
  );
  const businessDate = `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
  return {
    businessDate,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
    millisecond: instant.getUTCMilliseconds(),
    minuteOfDay: parts.hour * 60 + parts.minute,
  };
}

export function getNextBusinessDate(instant) {
  return addBusinessDays(getBusinessDateTime(instant).businessDate, 1);
}

export function addBusinessDays(businessDate, days) {
  assertBusinessDate(businessDate);
  if (!Number.isSafeInteger(days) || Math.abs(days) > 365_000) {
    throw new TypeError('Calendar-day offset must be a supported safe integer.');
  }
  const [year, month, day] = businessDate.split('-').map(Number);
  const result = utcDateFromParts(year, month, day);
  result.setUTCDate(result.getUTCDate() + days);
  if (
    !Number.isFinite(result.getTime()) ||
    result.getUTCFullYear() < 1 ||
    result.getUTCFullYear() > 9999
  ) {
    throw new TypeError('Calendar-day arithmetic exceeded the supported date range.');
  }
  return `${String(result.getUTCFullYear()).padStart(4, '0')}-${String(result.getUTCMonth() + 1).padStart(2, '0')}-${String(result.getUTCDate()).padStart(2, '0')}`;
}

export function getBusinessWeekday(businessDate) {
  assertBusinessDate(businessDate);
  const [year, month, day] = businessDate.split('-').map(Number);
  return utcDateFromParts(year, month, day).getUTCDay();
}

// Returns the next Monday-Friday delivery block associated with the upcoming Sunday booking.
// On Sunday after the selected period's cutoff, discovery advances to the next booking Sunday.
export function getWeeklyPackageWeek(instant, mealPeriod, { discovery = false } = {}) {
  if (!(instant instanceof Date) || !Number.isFinite(instant.getTime()))
    throw new TypeError('A valid UTC Date instant is required.');
  if (!['breakfast', 'lunch', 'dinner'].includes(mealPeriod))
    throw new TypeError('Unsupported meal period.');
  const clock = getBusinessDateTime(instant);
  const weekday = getBusinessWeekday(clock.businessDate);
  let daysUntilSunday = (7 - weekday) % 7;
  if (
    weekday === 0 &&
    discovery &&
    clock.minuteOfDay >= (mealPeriod === 'breakfast' ? 21 * 60 : 24 * 60)
  )
    daysUntilSunday = 7;
  if (weekday !== 0 && daysUntilSunday === 0) daysUntilSunday = 7;
  const sunday = addBusinessDays(clock.businessDate, daysUntilSunday);
  const monday = addBusinessDays(sunday, 1);
  return {
    bookingSunday: sunday,
    deliveryDates: Array.from({ length: 5 }, (_, index) => addBusinessDays(monday, index)),
  };
}

export function getWeeklyPackageBookingState(instant, mealPeriod) {
  const clock = getBusinessDateTime(instant);
  const weekday = getBusinessWeekday(clock.businessDate);
  if (weekday === 1 && clock.minuteOfDay === 0 && clock.second === 0 && clock.millisecond === 0)
    return 'closed';
  if (weekday !== 0) return 'wrong_booking_day';
  if (clock.minuteOfDay < 15 * 60) return 'not_open';
  if (clock.minuteOfDay >= (mealPeriod === 'breakfast' ? 21 * 60 : 24 * 60)) return 'closed';
  return 'open';
}

export function businessDateTimeToUtc(businessDate, time) {
  assertBusinessDate(businessDate);
  if (typeof time !== 'string' || !/^\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/u.test(time)) {
    throw new TypeError('Business time must use HH:mm:ss or HH:mm:ss.SSS.');
  }
  const [clock, millisecondsText = '000'] = time.split('.');
  const [hour, minute, second] = clock.split(':').map(Number);
  const millisecond = Number(millisecondsText);
  if (hour > 23 || minute > 59 || second > 59 || millisecond > 999) {
    throw new TypeError('Business time is outside the supported clock range.');
  }
  const [year, month, day] = businessDate.split('-').map(Number);
  const utc = utcDateFromParts(year, month, day);
  utc.setUTCHours(hour, minute, second, millisecond);
  // Asia/Kolkata has a fixed UTC+05:30 offset; no date-time dependency or host timezone is involved.
  return new Date(utc.getTime() - 330 * 60_000);
}

export function getDeliverySlotBoundaries(deliveryDate, slot) {
  assertBusinessDate(deliveryDate, 'deliveryDate');
  if (!SCHEDULING_SLOTS.includes(slot)) {
    throw new TypeError('Delivery slot must be a supported slot.');
  }
  const { start, end } = DELIVERY_SLOT_LOCAL_WINDOWS[slot];
  return {
    slot,
    startsAt: businessDateTimeToUtc(deliveryDate, start).toISOString(),
    endsAt: businessDateTimeToUtc(deliveryDate, end).toISOString(),
    endExclusive: true,
  };
}

export function isWithinPlanningHorizon(
  businessDate,
  instant,
  horizonDays = MENU_PLANNING_HORIZON_DAYS,
) {
  assertBusinessDate(businessDate);
  if (!(instant instanceof Date) || !Number.isFinite(instant.getTime())) {
    throw new TypeError('A valid UTC Date instant is required.');
  }
  if (!Number.isSafeInteger(horizonDays) || horizonDays < 1 || horizonDays > 366) {
    throw new TypeError('Planning horizon must be a supported positive day count.');
  }
  const firstDate = getBusinessDateTime(instant).businessDate;
  const lastInclusiveDate = addBusinessDays(firstDate, horizonDays);
  return businessDate >= firstDate && businessDate <= lastInclusiveDate;
}

// Menu authoring permits the current date for inspection and dates through today + 90 days.
// Future menu writes are further restricted to tomorrow through that inclusive upper bound.
export function isWithinMenuPlanningHorizon(businessDate, instant) {
  return isWithinPlanningHorizon(businessDate, instant, MENU_PLANNING_HORIZON_DAYS);
}

export function isFutureMenuDate(businessDate, instant) {
  assertBusinessDate(businessDate);
  if (!(instant instanceof Date) || !Number.isFinite(instant.getTime())) {
    throw new TypeError('A valid UTC instant is required.');
  }
  const today = getBusinessDateTime(instant).businessDate;
  return businessDate > today && businessDate <= addBusinessDays(today, 90);
}

export function assertPlanningDateRange({ startDate, endDate, instant, horizonDays }) {
  assertBusinessDate(startDate, 'startDate');
  assertBusinessDate(endDate, 'endDate');
  if (endDate < startDate) throw new TypeError('endDate must not precede startDate.');
  if (
    !isWithinPlanningHorizon(startDate, instant, horizonDays) ||
    !isWithinPlanningHorizon(endDate, instant, horizonDays)
  ) {
    throw new RangeError('Planning dates must fall within the inclusive 90-day horizon.');
  }
  return { startDate, endDate };
}

export function getDailyOrderingBoundaries(businessDate) {
  assertBusinessDate(businessDate);
  const nextDate = addBusinessDays(businessDate, 1);
  return {
    generalOpensAt: businessDateTimeToUtc(businessDate, '15:00:00').toISOString(),
    breakfastClosesAt: businessDateTimeToUtc(businessDate, '21:00:00').toISOString(),
    generalClosesAt: businessDateTimeToUtc(nextDate, '00:00:00').toISOString(),
  };
}

export function getUpcomingOrderingBoundaries(instant) {
  const { businessDate } = getBusinessDateTime(instant);
  const today = getDailyOrderingBoundaries(businessDate);
  const tomorrow = getDailyOrderingBoundaries(addBusinessDays(businessDate, 1));
  const candidates = {
    generalOpensAt: today.generalOpensAt,
    breakfastClosesAt: today.breakfastClosesAt,
    generalClosesAt: today.generalClosesAt,
    nextGeneralOpensAt: tomorrow.generalOpensAt,
    nextBreakfastClosesAt: tomorrow.breakfastClosesAt,
    nextGeneralClosesAt: tomorrow.generalClosesAt,
  };
  return Object.fromEntries(
    Object.entries(candidates).filter(
      ([, timestamp]) => Date.parse(timestamp) >= instant.getTime(),
    ),
  );
}
