import { describe, expect, it } from 'vitest';
import { getLocalCategoryImage } from '../../../src/utils/categoryImages.js';

const approvedImages = [
  ['cut-vegetables', 'category-cut-vegetables.webp'],
  ['cut-fruits', 'category-cut-fruits.webp'],
  ['prepared-ingredients', 'category-prepared-ingredients.webp'],
  ['batters', 'category-batters.webp'],
  ['salads', 'category-salads.webp'],
  ['ready-to-cook', 'category-ready-to-cook.webp'],
  ['breakfast', 'category-breakfast.webp'],
  ['lunch', 'category-lunch.webp'],
  ['dinner', 'category-dinner.webp'],
  ['kids-zone', 'category-kids-zone.webp'],
];

describe('temporary local category image map', () => {
  it.each(approvedImages)('maps only the approved slug %s', (slug, fileName) => {
    expect(getLocalCategoryImage(slug)).toContain(fileName);
  });

  it.each([
    'unknown-category',
    'cut-fruit',
    'Cut-Fruits',
    'cut-fruits-extra',
    '__proto__',
    'constructor',
    'toString',
    'hasOwnProperty',
    '',
    null,
    undefined,
    12,
    {},
  ])('returns no local image for an unapproved slug: %s', (slug) => {
    expect(getLocalCategoryImage(slug)).toBeNull();
  });
});
