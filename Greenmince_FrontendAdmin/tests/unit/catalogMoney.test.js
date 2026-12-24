import { describe, expect, it } from 'vitest';
import { formatPaise, inrToPaise } from '../../src/features/catalog/money.js';

describe('catalog INR and paise conversion', () => {
  it.each([
    ['0.01', 1],
    ['1', 100],
    ['12.3', 1230],
    ['100000', 10_000_000],
  ])('converts %s exactly to integer paise', (value, expected) => {
    expect(inrToPaise(value)).toBe(expected);
  });

  it.each(['', '0', '-1', '1.001', '01.00', '1e2', ' 2.00', '100000.01'])(
    'rejects unsupported INR value %s',
    (value) => {
      expect(inrToPaise(value)).toBeNull();
    },
  );

  it('formats supported paise as INR and preserves unknown prices', () => {
    expect(formatPaise(12345)).toContain('123.45');
    expect(formatPaise(null)).toBe('Price unavailable');
  });
});
