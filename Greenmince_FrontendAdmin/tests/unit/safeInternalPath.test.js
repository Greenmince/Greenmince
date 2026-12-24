import { describe, expect, it } from 'vitest';
import { safeInternalPath } from '../../src/routing/safeInternalPath.js';

describe('safe internal authentication return path', () => {
  it('preserves valid internal path, query, and fragment', () => {
    expect(safeInternalPath('/catalog/products?status=active#list')).toBe(
      '/catalog/products?status=active#list',
    );
  });

  it.each(['https://attacker.invalid', '//attacker.invalid', '/\\attacker.invalid', 'catalog'])(
    'rejects unsafe destination %s',
    (destination) => {
      expect(safeInternalPath(destination)).toBeNull();
    },
  );
});
