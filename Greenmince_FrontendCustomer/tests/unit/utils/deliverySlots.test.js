import { describe, expect, it } from 'vitest';
import {
  DELIVERY_SLOT_OPTIONS,
  formatDeliverySlot,
  formatDeliverySlotWindow,
  getDeliverySlotPresentation,
  isSupportedDeliverySlot,
} from '../../../src/utils/deliverySlots.js';
import { formatBusinessDate, isBusinessDateString } from '../../../src/utils/businessDate.js';

describe('delivery slot presentation', () => {
  it.each([
    ['morning', 'Morning (7:00 AM – 9:00 AM IST)'],
    ['noon', 'Noon (12:00 PM – 2:00 PM IST)'],
    ['evening', 'Evening (4:30 PM – 6:30 PM IST)'],
  ])('maps backend identifier %s to its approved display label', (slotId, label) => {
    expect(formatDeliverySlot(slotId)).toBe(label);
    expect(isSupportedDeliverySlot(slotId)).toBe(true);
    expect(DELIVERY_SLOT_OPTIONS.find((option) => option.id === slotId)?.id).toBe(slotId);
  });

  it('uses backend UTC slot windows and formats them in Asia/Kolkata', () => {
    expect(
      formatDeliverySlotWindow('morning', {
        startsAt: '2030-01-01T01:30:00.000Z',
        endsAt: '2030-01-01T03:30:00.000Z',
      }),
    ).toBe('Morning (7:00 AM – 9:00 AM IST)');
  });

  it('does not invent timings for unknown or malformed backend identifiers', () => {
    expect(isSupportedDeliverySlot('late_night')).toBe(false);
    expect(getDeliverySlotPresentation('late_night')).toEqual({
      id: null,
      name: 'Unknown delivery slot',
      timeRange: null,
      label: 'Unknown delivery slot',
      supported: false,
    });
    expect(
      formatDeliverySlotWindow('late_night', {
        startsAt: '2030-01-01T18:30:00.000Z',
        endsAt: '2030-01-01T20:30:00.000Z',
      }),
    ).toBe('Unknown delivery slot');
    expect(formatDeliverySlot('')).toBe('Unknown delivery slot');
  });
});

describe('IST business-date helpers', () => {
  it('validates Gregorian date-only values without using the host timezone', () => {
    expect(isBusinessDateString('2030-01-01')).toBe(true);
    expect(isBusinessDateString('2030-02-30')).toBe(false);
    expect(isBusinessDateString('2032-02-29')).toBe(true);
    expect(isBusinessDateString('2031-02-29')).toBe(false);
    expect(formatBusinessDate('2030-01-01')).toBe('1 Jan 2030');
    expect(formatBusinessDate('2030-02-30')).toBeNull();
  });
});
