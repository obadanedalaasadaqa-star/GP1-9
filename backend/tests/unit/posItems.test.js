// Phase 16, T12: pure POS validation (S11, S22, S24, S26).
const {
  parseItem, parseUsername, parseSpecialty, parseListQuery, encodeCursor, decodeCursor, escapeLike, parseRecipe, parseImageUrl, parseImport,
} = require('../../src/lib/posItems');
const { generateBusinessCode, BUSINESS_CODE_ALPHABET } = require('../../src/lib/storeKeys');
const { BUSINESS_CATEGORIES } = require('../../src/lib/categories');
const { EXACT } = require('../../src/lib/i18n/errorsAr');

const UUID = '3f2b8c1e-4a5d-4e6f-8a7b-9c0d1e2f3a4b';

describe('parseItem', () => {
  test('limits and limit + 1', () => {
    expect(parseItem({ name: 'x'.repeat(80), priceFils: 100_000_000 }).data).toBeDefined();
    expect(parseItem({ name: 'x'.repeat(81), priceFils: 1 }).error).toBeDefined();
    expect(parseItem({ name: 'A', priceFils: 100_000_001 }).error).toBeDefined();
    expect(parseItem({ name: 'A', priceFils: 0 }).data.priceFils).toBe(0);
    expect(parseItem({ name: 'A', priceFils: 1, taxRateBp: 10000 }).data.taxRateBp).toBe(10000);
    expect(parseItem({ name: 'A', priceFils: 1, taxRateBp: 10001 }).error).toBeDefined();
    expect(parseItem({ name: 'A', priceFils: 1, category: 'x'.repeat(40) }).data).toBeDefined();
    expect(parseItem({ name: 'A', priceFils: 1, category: 'x'.repeat(41) }).error).toBeDefined();
    expect(parseItem({ name: 'A', priceFils: 1, barcode: 'x'.repeat(64) }).data).toBeDefined();
    expect(parseItem({ name: 'A', priceFils: 1, barcode: 'x'.repeat(65) }).error).toBeDefined();
  });

  test('no floats or strings for money; bad bodies; kinds', () => {
    expect(parseItem({ name: 'A', priceFils: 1.5 }).error).toBeDefined();
    expect(parseItem({ name: 'A', priceFils: '1' }).error).toBeDefined();
    expect(parseItem([]).error).toBe('Invalid request.');
    expect(parseItem(null).error).toBe('Invalid request.');
    expect(parseItem({ name: 'A', priceFils: 1, kind: 'gift' }).error).toBe('Invalid request.');
    expect(parseItem({ name: 'A', priceFils: 1, kind: 'product' }).data).toBeDefined();
  });

  test('names are cleaned and bidi-stripped (S22); defaults; serialTracked forces trackStock', () => {
    const { data } = parseItem({ name: ' Milk‮\n 1L ', priceFils: 5, serialTracked: true, trackStock: false, extra: 1 });
    expect(data.name).toBe('Milk 1L');
    expect(data).toMatchObject({ trackStock: true, serialTracked: true, category: null, barcode: null, taxRateBp: null });
    expect(data.extra).toBeUndefined();
  });

  test('partial: empty → Nothing to change; active only on PATCH; trackStock false clears serials', () => {
    expect(parseItem({}, { partial: true }).error).toBe('Nothing to change.');
    expect(parseItem({ active: false }, { partial: true }).data).toEqual({ active: false });
    expect(parseItem({ name: 'A', priceFils: 1, active: false }).data.active).toBeUndefined();
    expect(parseItem({ trackStock: false }, { partial: true }).data).toEqual({ trackStock: false, serialTracked: false, lowStockQty: null });
    expect(parseItem({ active: 'no' }, { partial: true }).error).toBe('Invalid item settings.');
    expect(parseItem({ barcode: '' }, { partial: true }).data).toEqual({ barcode: null });
  });

  test('every error text has Arabic', () => {
    const bodies = [[], { priceFils: 1 }, { name: 'A', priceFils: -1 }, { name: 'A', priceFils: 1, taxRateBp: -1 },
      { name: 'A', priceFils: 1, barcode: 'a b' }, { name: 'A', priceFils: 1, category: 'x'.repeat(41) },
      { name: 'A', priceFils: 1, kind: 'x' }, { name: 'A', priceFils: 1, trackStock: 1 }];
    for (const b of bodies) expect(Object.hasOwn(EXACT, parseItem(b).error)).toBe(true);
    expect(Object.hasOwn(EXACT, parseItem({}, { partial: true }).error)).toBe(true);
  });
});

describe('parseUsername (S24)', () => {
  test.each([
    ['Ali.K', 'ali.k'], [' lina_h-2 ', 'lina_h-2'], ['abc', 'abc'], ['x'.repeat(30), 'x'.repeat(30)],
  ])('%p → %p', (input, out) => expect(parseUsername(input)).toBe(out));

  test.each([['ab'], ['x'.repeat(31)], ['li na'], ['علي'], ['аli'], [''], [null], [42]])('%p → null', (input) => {
    expect(parseUsername(input)).toBeNull();
  });
});

describe('parseSpecialty (S26)', () => {
  test('optional, cleaned, bidi-stripped, 40 max', () => {
    expect(parseSpecialty(undefined)).toEqual({ value: null });
    expect(parseSpecialty('')).toEqual({ value: null });
    expect(parseSpecialty('⁦Pet shop⁩')).toEqual({ value: 'Pet shop' });
    expect(parseSpecialty('x'.repeat(40)).value).toHaveLength(40);
    expect(parseSpecialty('x'.repeat(41)).error).toBe('Specialty must be up to 40 characters.');
    expect(parseSpecialty(7).error).toBeDefined();
  });
});

describe('generateBusinessCode and categories', () => {
  test('100 codes: 6 chars from the alphabet, no look-alikes', () => {
    expect(BUSINESS_CODE_ALPHABET).toHaveLength(30);
    for (let i = 0; i < 100; i++) expect(generateBusinessCode()).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(BUSINESS_CODE_ALPHABET).not.toMatch(/[01OILU]/);
  });

  test('BUSINESS_CATEGORIES: the seven, never Bills', () => {
    expect(BUSINESS_CATEGORIES).toEqual(['Supermarket', 'Food', 'Pharmacy', 'Clothing', 'Electronics', 'Services', 'Other']);
    expect(Object.isFrozen(BUSINESS_CATEGORIES)).toBe(true);
  });
});

describe('paging query and cursor', () => {
  test('defaults and the barcode lookup', () => {
    expect(parseListQuery({})).toEqual({ archived: false, q: null, limit: 50, cursor: null, barcode: null });
    expect(parseListQuery({ barcode: ' 628100 ', q: 'x', cursor: 'junk' })).toEqual({ barcode: '628100' });
    expect(parseListQuery({ barcode: '' }).error).toBe('Invalid barcode.');
    expect(parseListQuery({ q: '  ', archived: '1' })).toMatchObject({ q: null, archived: true });
  });

  test.each([[{ limit: '0' }], [{ limit: '101' }], [{ limit: 'abc' }], [{ limit: ['1', '2'] }], [{ cursor: 'garbage' }],
    [{ cursor: encodeCursor('A', 'not-a-uuid') }], [{ q: 'x'.repeat(81) }], [{ q: ['a', 'b'] }]])('%p → error', (q) => {
    expect(parseListQuery(q).error).toBeDefined();
  });

  test('cursor round trip; escapeLike', () => {
    expect(decodeCursor(encodeCursor('Milk %', UUID))).toEqual({ name: 'Milk %', id: UUID });
    expect(decodeCursor(Buffer.from('[1,2]').toString('base64url'))).toBeNull();
    expect(escapeLike('50%_a\\b')).toBe('50\\%\\_a\\\\b');
  });
});

describe('lowStockQty (Phase 19)', () => {
  test('a whole number from 0 to 1,000,000, or null', () => {
    expect(parseItem({ lowStockQty: 8 }, { partial: true }).data).toEqual({ lowStockQty: 8 });
    expect(parseItem({ lowStockQty: 0 }, { partial: true }).data).toEqual({ lowStockQty: 0 });
    expect(parseItem({ lowStockQty: null }, { partial: true }).data).toEqual({ lowStockQty: null });
    for (const bad of [-1, 1.5, 1_000_001, '5', NaN]) {
      expect(parseItem({ lowStockQty: bad }, { partial: true }).error).toMatch(/Low-stock level/);
    }
  });
  test('POST defaults to none, and no tracking clears the level', () => {
    expect(parseItem({ name: 'A', priceFils: 1 }).data.lowStockQty).toBeNull();
    expect(parseItem({ name: 'A', priceFils: 1, trackStock: false, lowStockQty: 5 }).data.lowStockQty).toBeNull();
    expect(parseItem({ trackStock: false, lowStockQty: 5 }, { partial: true }).data.lowStockQty).toBeNull();
  });
});

describe('menu items and recipes (Phase 20)', () => {
  const A = UUID;
  test('parseItem: menu_item forces no stock, PATCH refuses a kind', () => {
    expect(parseItem({ name: 'A', priceFils: 1, kind: 'menu_item', lowStockQty: 4 }).data)
      .toMatchObject({ kind: 'menu_item', trackStock: false, serialTracked: false, lowStockQty: null });
    expect(parseItem({ name: 'A', priceFils: 1 }).data.kind).toBe('product');
    for (const f of ['trackStock', 'serialTracked']) {
      expect(parseItem({ name: 'A', priceFils: 1, kind: 'menu_item', [f]: true }).error).toMatch(/Menu items don't keep stock/);
    }
    expect(parseItem({ name: 'A', priceFils: 1, kind: 'menu_item', trackStock: false }).data.trackStock).toBe(false);
    expect(parseItem({ kind: 'product' }, { partial: true }).error).toBe("An item's type can't be changed.");
  });

  test('parseItem: service forces no stock; kind is an exact whitelist (S83)', () => {
    expect(parseItem({ name: 'A', priceFils: 1, kind: 'service', lowStockQty: 5 }).data)
      .toMatchObject({ kind: 'service', trackStock: false, serialTracked: false, lowStockQty: null });
    for (const f of ['trackStock', 'serialTracked']) {
      expect(parseItem({ name: 'A', priceFils: 1, kind: 'service', [f]: true }).error).toBe("Services don't keep stock.");
    }
    expect(parseItem({ name: 'A', priceFils: 1, kind: 'service', trackStock: false }).data.trackStock).toBe(false);
    for (const kind of ['gift', 'Service', ['service'], null, 5]) {
      expect(parseItem({ name: 'A', priceFils: 1, kind }).error).toBe('Invalid request.');
    }
    expect(parseItem({ kind: 'service' }, { partial: true }).error).toBe("An item's type can't be changed.");
  });

  test('parseListQuery: kind filter', () => {
    expect(parseListQuery({ kind: 'service' }).kind).toBe('service');
    expect(parseListQuery({ kind: 'product' }).kind).toBe('product');
    expect(parseListQuery({}).kind).toBeUndefined();
    expect(parseListQuery({ kind: 'x' }).error).toBe('Invalid request.');
  });

  test('parseRecipe: good, empty and every bad body (S78)', () => {
    expect(parseRecipe({ lines: [{ itemId: A.toUpperCase(), qty: 2 }] })).toEqual({ ids: [A], qtyMilli: [2000] });
    expect(parseRecipe({ lines: [] })).toEqual({ ids: [], qtyMilli: [] });
    expect(parseRecipe({ lines: [{ itemId: A, qty: 100_000 }] }).qtyMilli).toEqual([100_000_000]);
    const bad = [
      [null], [[]], [{}], [{ lines: {} }], [{ lines: [], extra: 1 }], [{ lines: [[A, 1]] }],
      [{ lines: [{ itemId: A, qty: 1, x: 1 }] }], [{ lines: [{ itemId: 'nope', qty: 1 }] }], [{ lines: [{ itemId: 5, qty: 1 }] }],
      [{ lines: [{ itemId: A }] }],
      [{ lines: [{ itemId: A, qty: 1 }, { itemId: A.toUpperCase(), qty: 2 }] }],
    ];
    for (const [b] of bad) expect(parseRecipe(b).error).toBe('Invalid request.');
    for (const qty of [0, 100_001, 1.5, '1', true, NaN, -1]) {
      expect(parseRecipe({ lines: [{ itemId: A, qty }] }).error).toBe('Each ingredient amount must be a whole number from 1 to 100,000.');
    }
    const ids = Array.from({ length: 31 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(parseRecipe({ lines: ids.map((itemId) => ({ itemId, qty: 1 })) }).error).toBe('A recipe can have up to 30 ingredients.');
    expect(parseRecipe({ lines: ids.slice(0, 30).map((itemId) => ({ itemId, qty: 1 })) }).ids).toHaveLength(30);
  });

  test('every new text has an Arabic entry', () => {
    for (const t of ["An item's type can't be changed.", "Menu items don't keep stock. Their recipe does.",
      'A recipe can have up to 30 ingredients.', 'Each ingredient amount must be a whole number from 1 to 100,000.',
      'Only menu items have a recipe.', "Services don't keep stock.", 'This bill uses too many different ingredients.',
      'Ingredients must be active stock items of this business, tracked and without serial numbers.']) {
      expect(Object.hasOwn(EXACT, t)).toBe(true);
    }
  });
});

const OFF = 'https://images.openfoodfacts.org/images/products/301/762/401/0701/front_en.5.200.jpg';

describe('parseImageUrl (S110)', () => {
  test('accepts an Open Food Facts image; null and empty mean none', () => {
    expect(parseImageUrl(OFF)).toBe(OFF);
    expect(parseImageUrl(null)).toBeNull();
    expect(parseImageUrl('')).toBeNull();
  });
  test.each([
    ['http', OFF.replace('https', 'http')],
    ['another host', 'https://evil.example/images/products/a.jpg'],
    ['a look-alike host', 'https://images.openfoodfacts.org.evil.com/images/products/a.jpg'],
    ['dot-dot', 'https://images.openfoodfacts.org/images/products/../../x.jpg'],
    ['over 300 characters', `${OFF}${'a'.repeat(300)}`],
    ['a query string', `${OFF}?x=1`],
    ['a number', 5],
    ['an object', {}],
  ])('refuses %s', (_l, v) => expect(parseImageUrl(v)).toBeUndefined());
  test('parseItem: stores it, defaults to null, and refuses a bad one with the new text', () => {
    expect(parseItem({ name: 'A', priceFils: 1, imageUrl: OFF }).data.imageUrl).toBe(OFF);
    expect(parseItem({ name: 'A', priceFils: 1 }).data.imageUrl).toBeNull();
    expect(parseItem({ imageUrl: null }, { partial: true }).data).toEqual({ imageUrl: null });
    expect(parseItem({ name: 'A', priceFils: 1, imageUrl: 'https://x.example/a.jpg' }).error)
      .toBe('Photo must be an Open Food Facts image link.');
  });
});

describe('parseImport (S113)', () => {
  const row = (o = {}) => ({ name: 'Milk', priceFils: 850, ...o });
  test('builds one row per item; blanks become null', () => {
    expect(parseImport({ items: [row({ barcode: ' 123 ', category: 'Dairy', taxRateBp: 1600 }), row({ name: 'Tea', barcode: null, category: null, taxRateBp: null })] }))
      .toEqual({ rows: [
        { name: 'Milk', category: 'Dairy', price: 850, tax: 1600, barcode: '123' },
        { name: 'Tea', category: null, price: 850, tax: null, barcode: null },
      ] });
  });
  test.each([
    ['empty', { items: [] }, 'The file has no items.'],
    ['not an array', { items: 'x' }, 'The file has no items.'],
    ['no body', null, 'The file has no items.'],
    ['5,001 rows', { items: Array.from({ length: 5001 }, () => row()) }, 'A file can have up to 5,000 items.'],
  ])('%s', (_l, body, error) => expect(parseImport(body)).toEqual({ error }));
  test('a bad or non-object row names its index', () => {
    expect(parseImport({ items: [row(), row({ priceFils: 1.5 })] })).toEqual({ error: 'Price must be between 0 and 100,000 JD.', index: 1 });
    for (const e of [null, [], 'x']) {
      expect(parseImport({ items: [row(), e] })).toEqual({ error: 'Item name must be 1 to 80 characters.', index: 1 });
    }
  });
  test('a duplicate barcode is found after trimming, at the second index', () => {
    expect(parseImport({ items: [row({ barcode: ' 123' }), row({ barcode: '123' })] }))
      .toEqual({ error: 'This barcode is in the file twice.', index: 1 });
  });
  test('only the five named keys are read', () => {
    // JSON.parse makes __proto__ an own key, like a request body would.
    const p = parseImport({ items: [JSON.parse(`{"name":"Milk","priceFils":850,"kind":"service","trackStock":false,"imageUrl":"${OFF}","__proto__":{"x":1}}`)] });
    expect(p.rows).toEqual([{ name: 'Milk', category: null, price: 850, tax: null, barcode: null }]);
  });
});
