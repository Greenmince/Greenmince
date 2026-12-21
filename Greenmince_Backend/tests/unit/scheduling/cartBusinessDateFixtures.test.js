import { describe, expect, it } from 'vitest';
import { getBusinessDateTime } from '../../../src/utils/scheduling/businessTime.js';
import {
  getNextWeekendBusinessDates,
  getNextWeeklyBusinessFixture,
} from '../../fixtures/scheduling/cartBusinessDateFixtures.js';

describe('cart business integration date fixtures', () => {
  it('anchors weekly fixtures to the next eligible Sunday and its Monday-Friday delivery week', () => {
    const fixture = getNextWeeklyBusinessFixture(new Date('2026-12-21T00:00:00.000Z'));

    expect(fixture.bookingSunday).toBe('2026-12-27');
    expect(fixture.deliveryDates).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
    ]);
    expect(getBusinessDateTime(fixture.clock).businessDate).toBe(fixture.bookingSunday);
    expect(getBusinessDateTime(fixture.clock).minuteOfDay).toBe(15 * 60);
  });

  it('always returns future Saturday and Sunday dates, including when run on Saturday', () => {
    expect(getNextWeekendBusinessDates(new Date('2026-12-21T00:00:00.000Z'))).toEqual({
      saturday: '2026-12-26',
      sunday: '2026-12-27',
    });
    expect(getNextWeekendBusinessDates(new Date('2026-12-26T00:00:00.000Z'))).toEqual({
      saturday: '2027-01-02',
      sunday: '2027-01-03',
    });
  });
});
