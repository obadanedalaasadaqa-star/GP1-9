// Phase 16, T12: pure POS validation (S11, S22, S24, S26).
const {
  parseItem, parseUsername, parseSpecialty, parseListQuery, encodeCursor, decodeCursor, escapeLike,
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
    expect(parseItem({ name: 'A', priceFils: 1, kind: 'service' }).error).toBe("This item type isn't available yet.");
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
