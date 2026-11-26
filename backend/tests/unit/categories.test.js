// U1 (Phase 13): the shared category list.
const { STORE_CATEGORIES, ALL_CATEGORIES, isUserCategory } = require('../../src/lib/categories');

test('eight categories in the fixed order, stores keep the first five', () => {
  expect(ALL_CATEGORIES).toEqual(['Supermarket', 'Food', 'Pharmacy', 'Clothing', 'Electronics', 'Services', 'Bills', 'Other']);
  expect(STORE_CATEGORIES).toEqual(ALL_CATEGORIES.slice(0, 5));
});

test('isUserCategory is an exact match (A5)', () => {
  for (const c of ALL_CATEGORIES) expect(isUserCategory(c)).toBe(true);
  for (const c of ['other', ' Bills', 'Bills ', 'constructor', '__proto__', 'toString', '', null, undefined, 5, {}]) {
    expect(isUserCategory(c)).toBe(false);
  }
});
