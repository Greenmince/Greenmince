import battersImage from '../assets/images/categories/category-batters.webp';
import breakfastImage from '../assets/images/categories/category-breakfast.webp';
import cutFruitsImage from '../assets/images/categories/category-cut-fruits.webp';
import cutVegetablesImage from '../assets/images/categories/category-cut-vegetables.webp';
import dinnerImage from '../assets/images/categories/category-dinner.webp';
import kidsZoneImage from '../assets/images/categories/category-kids-zone.webp';
import lunchImage from '../assets/images/categories/category-lunch.webp';
import preparedIngredientsImage from '../assets/images/categories/category-prepared-ingredients.webp';
import readyToCookImage from '../assets/images/categories/category-ready-to-cook.webp';
import saladsImage from '../assets/images/categories/category-salads.webp';

const localCategoryImages = new Map([
  ['cut-vegetables', cutVegetablesImage],
  ['cut-fruits', cutFruitsImage],
  ['prepared-ingredients', preparedIngredientsImage],
  ['batters', battersImage],
  ['salads', saladsImage],
  ['ready-to-cook', readyToCookImage],
  ['breakfast', breakfastImage],
  ['lunch', lunchImage],
  ['dinner', dinnerImage],
  ['kids-zone', kidsZoneImage],
]);

export function getLocalCategoryImage(slug) {
  if (typeof slug !== 'string') return null;
  return localCategoryImages.get(slug) ?? null;
}
