import { describe, expect, it } from 'vitest';
import { formatBusinessDate } from '../../../src/utils/businessDate.js';
import { formatPaiseAsInr } from '../../../src/utils/currency.js';
import { resolveSafeMediaUrl } from '../../../src/utils/media.js';
import { apiBaseUrl } from '../../../src/config/env.js';

describe('homepage display helpers', () => {
  it('formats integer paise as INR and leaves unknown values unrepresented', () => {
    expect(formatPaiseAsInr(4500)).toBe('₹45');
    expect(formatPaiseAsInr(4599)).toBe('₹45.99');
    expect(formatPaiseAsInr(null)).toBeNull();
    expect(formatPaiseAsInr(45.5)).toBeNull();
  });

  it('formats date-only values without shifting the business date', () => {
    expect(formatBusinessDate('2030-01-04')).toMatch(/4 Jan 2030/);
    expect(formatBusinessDate('not-a-date')).toBeNull();
  });

  it('accepts only safe same-origin media URLs and falls back for unsupported assets', () => {
    const assetUrl = `${apiBaseUrl}/assets/1`;
    expect(resolveSafeMediaUrl({ url: assetUrl })).toBe(assetUrl);
    expect(resolveSafeMediaUrl({ url: 'https://evil.example/image.jpg' })).toBeNull();
    expect(resolveSafeMediaUrl({ assetId: 'not-a-public-url' })).toBeNull();
  });
});
