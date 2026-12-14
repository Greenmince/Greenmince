import { describe, expect, it } from 'vitest';
import { specialDayCreateSchema } from '../../../src/validations/specialDays/specialDays.validation.js';

const valid = {
  slug: 'winter-table-2026',
  name: 'Autumn Table',
  description: 'Seasonal collection',
  visibilityStartAt: '2026-12-19T00:00:00Z',
  visibilityEndAt: '2026-12-21T00:00:00Z',
  deliveryDates: ['2026-12-20'],
  offerings: [
    { productId: '0123456789abcdef01234567', variantIds: ['01234567-89ab-4def-8123-456789abcdef'] },
  ],
};
describe('Special Day validation', () => {
  it('accepts arbitrary event names and draft defaults', () => {
    expect(specialDayCreateSchema.parse(valid)).toMatchObject({
      name: 'Autumn Table',
      status: 'draft',
      available: true,
    });
  });
  it('rejects duplicate dates, invalid date and unknown fields', () => {
    expect(
      specialDayCreateSchema.safeParse({ ...valid, deliveryDates: ['2026-02-30'] }).success,
    ).toBe(false);
    expect(specialDayCreateSchema.safeParse({ ...valid, extra: 'no' }).success).toBe(false);
    expect(
      specialDayCreateSchema.safeParse({ ...valid, deliveryDates: ['2026-12-20', '2026-12-20'] })
        .success,
    ).toBe(false);
  });
  it('rejects an invalid interval and duplicate variants', () => {
    expect(
      specialDayCreateSchema.safeParse({ ...valid, visibilityEndAt: valid.visibilityStartAt })
        .success,
    ).toBe(false);
    expect(
      specialDayCreateSchema.safeParse({
        ...valid,
        offerings: [
          {
            ...valid.offerings[0],
            variantIds: [...valid.offerings[0].variantIds, ...valid.offerings[0].variantIds],
          },
        ],
      }).success,
    ).toBe(false);
  });
});
