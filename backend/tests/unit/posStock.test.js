// Phase 16, T12: stock body validation (S11).
const { parseStock } = require('../../src/lib/posStock');
const { EXACT } = require('../../src/lib/i18n/errorsAr');

const serials = (n) => Array.from({ length: n }, (_, i) => `S-${i}`);

test('the four modes', () => {
  expect(parseStock({ kind: 'restock', qty: 5 }).data).toEqual({ mode: 'restock', qtyMilli: 5000, note: null });
  expect(parseStock({ kind: 'adjustment', countedQty: 0, note: ' ok ' }).data)
    .toEqual({ mode: 'count', countedMilli: 0, note: 'ok' });
  expect(parseStock({ kind: 'restock', serials: [' A1 ', 'B2'] }).data)
    .toEqual({ mode: 'restockSerials', serials: ['A1', 'B2'], note: null });
  expect(parseStock({ kind: 'adjustment', removeSerials: ['A1'] }).data.mode).toBe('removeSerials');
});

test('limits and limit + 1', () => {
  expect(parseStock({ kind: 'restock', qty: 100_000 }).data).toBeDefined();
  expect(parseStock({ kind: 'restock', qty: 100_001 }).error).toBeDefined();
  expect(parseStock({ kind: 'restock', qty: 0 }).error).toBeDefined();
  expect(parseStock({ kind: 'adjustment', countedQty: 1_000_000 }).data).toBeDefined();
  expect(parseStock({ kind: 'adjustment', countedQty: 1_000_001 }).error).toBeDefined();
  expect(parseStock({ kind: 'restock', serials: serials(200) }).data).toBeDefined();
  expect(parseStock({ kind: 'restock', serials: serials(201) }).error).toBeDefined();
  expect(parseStock({ kind: 'restock', serials: [] }).error).toBeDefined();
  expect(parseStock({ kind: 'restock', qty: 1, note: 'x'.repeat(200) }).data).toBeDefined();
  expect(parseStock({ kind: 'restock', qty: 1, note: 'x'.repeat(201) }).error).toBeDefined();
  expect(parseStock({ kind: 'restock', serials: ['x'.repeat(65)] }).error).toBeDefined();
});

test('bad bodies; duplicates listed', () => {
  for (const b of [null, [], {}, { kind: 'restock' }, { kind: 'restock', qty: 1, serials: ['a'] },
    { kind: 'sale', qty: 1 }, { kind: 'restock', qty: '1' }, { kind: 'restock', serials: [5] }]) {
    const r = parseStock(b);
    expect(r.error).toBeDefined();
    expect(Object.hasOwn(EXACT, r.error)).toBe(true);
  }
  expect(parseStock({ kind: 'restock', serials: ['A', 'B', 'A'] }))
    .toEqual({ error: 'Some serial numbers are in the list twice.', serials: ['A'] });
});
