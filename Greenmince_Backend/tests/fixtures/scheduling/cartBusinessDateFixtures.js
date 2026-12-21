import {
  addBusinessDays,
  businessDateTimeToUtc,
  getBusinessDateTime,
  getBusinessWeekday,
  getWeeklyPackageWeek,
} from '../../../src/utils/scheduling/businessTime.js';

export function getNextWeeklyBusinessFixture(instant = new Date()) {
  const week = getWeeklyPackageWeek(instant, 'lunch');
  return {
    ...week,
    clock: businessDateTimeToUtc(week.bookingSunday, '15:00:00'),
  };
}

export function getNextWeekendBusinessDates(instant = new Date()) {
  const today = getBusinessDateTime(instant).businessDate;
  const weekday = getBusinessWeekday(today);
  const daysUntilSaturday = (6 - weekday + 7) % 7 || 7;
  const saturday = addBusinessDays(today, daysUntilSaturday);
  return { saturday, sunday: addBusinessDays(saturday, 1) };
}
