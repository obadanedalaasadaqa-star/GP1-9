// U2-U6, U5b (Phase 13): parseOwnReceipt.
const { parseOwnReceipt, ERR } = require('../../src/lib/ownReceipt');

const NOW = new Date('2026-11-20T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const amount = (extra = {}) => ({ kind: 'amount', storeName: 'Electricity', category: 'Bills', totalAmount: 23.4, ...extra });
const items = (lines, extra = {}) => ({
  kind: 'items', storeName: 'Repair shop', category: 'Services', items: lines,
  totalAmount: lines.reduce((s, l) => s + l.qty * l.unitPrice, 0), ...extra,
});
const parse = (b, opts) => parseOwnReceipt(b, NOW, opts);
const err = (b, opts) => parse(b, opts).error;

describe('U2 amount kind', () => {
  test('bounds and result', () => {
    expect(parse(amount({ totalAmount: 0.001 })).totalAmount).toBe(0.001);
    expect(parse(amount({ totalAmount: 10000 })).totalAmount).toBe(10000);
    const r = parse(amount());
    expect(r).toMatchObject({ kind: 'amount', items: [], lineItems: null, note: null, category: 'Bills' });
    expect(r.createdAt).toEqual(NOW);
  });
  test.each([0, 0.0009, 10000.001, 1.2345, '23.4', NaN, Infinity, null])('%p refused', (x) => {
    expect(err(amount({ totalAmount: x }))).toBe(ERR.amount);
    expect(ERR.amount).toBe('Enter an amount between 0.001 and 10,000 JD.');
  });
  test('items must be empty', () => {
    expect(parse(amount({ items: [] })).kind).toBe('amount');
    expect(err(amount({ items: [{ name: 'x', qty: 1, unitPrice: 1 }] }))).toBe(ERR.amount);
  });
});

describe('U3 items kind', () => {
  const line = { name: 'Milk', qty: 2, unitPrice: 1.25 };
  test('lines, strings and total', () => {
    const r = parse(items([line, { name: 'Bread', qty: 1, unitPrice: 0.5 }]));
    expect(r.items).toEqual(['Milk x2', 'Bread']);
    expect(r.lineItems).toEqual([line, { name: 'Bread', qty: 1, unitPrice: 0.5 }]);
    expect(r.totalAmount).toBe(3);
  });
  test('1-100 lines; the error names the line', () => {
    expect(err(items([]))).toBe("Check item 1: it needs a name, a quantity from 1 to 999 and a price.");
    expect(parse(items(Array(100).fill({ name: 'a', qty: 1, unitPrice: 1 }))).items).toHaveLength(100);
    expect(err(items(Array(101).fill({ name: 'a', qty: 1, unitPrice: 1 })))).toMatch(/^Check item 1:/);
    expect(err(items([line, { name: 'x', qty: 0, unitPrice: 1 }])))
      .toBe('Check item 2: it needs a name, a quantity from 1 to 999 and a price.');
  });
  test('total mismatch and total cap', () => {
    expect(err(items([line], { totalAmount: 3 }))).toBe(ERR.mismatch);
    expect(err(items([{ name: 'TV', qty: 2, unitPrice: 6000 }]))).toBe(ERR.total);
  });
});

describe('U4 text rules', () => {
  test('store and note lengths in code points', () => {
    expect(parse(amount({ storeName: '🍔'.repeat(60) })).storeName).toBe('🍔'.repeat(60));
    expect(err(amount({ storeName: '🍔'.repeat(61) }))).toBe(ERR.store);
    expect(err(amount({ storeName: '   ' }))).toBe(ERR.store);
    expect(parse(amount({ note: 'n'.repeat(200) })).note).toHaveLength(200);
    expect(err(amount({ note: 'n'.repeat(201) }))).toBe(ERR.note);
  });
  test('blank note → null', () => {
    expect(parse(amount({ note: '  ' })).note).toBeNull();
    expect(parse(amount({ note: null })).note).toBeNull();
  });
  test.each(['Shop\u202Eabc', '\u200FShop', '\u061CShop', 'Sh\u0000op', 'a\nb', 'a\tb'])('%j refused everywhere', (bad) => {
    expect(err(amount({ storeName: bad }))).toBe(ERR.store);
    expect(err(amount({ note: bad }))).toBe(ERR.note);
    expect(err(items([{ name: bad, qty: 1, unitPrice: 1 }]))).toMatch(/^Check item 1:/);
  });
  test('Arabic name accepted', () => {
    expect(parse(amount({ storeName: 'مخبز السلام' })).storeName).toBe('مخبز السلام');
  });
});

describe('U5 date', () => {
  test('missing → now; window', () => {
    expect(parse(amount()).createdAt).toEqual(NOW);
    const ok = new Date(NOW.getTime() - 300 * DAY).toISOString();
    expect(parse(amount({ date: ok })).createdAt.toISOString()).toBe(ok);
    expect(err(amount({ date: new Date(NOW.getTime() + 11 * 60000).toISOString() }))).toBe(ERR.date);
    expect(err(amount({ date: new Date(NOW.getTime() - 367 * DAY).toISOString() }))).toBe(ERR.date);
    expect(err(amount({ date: '2026-11-19T12:00:00' }))).toBe(ERR.date);
    expect(err(amount({ date: 5 }))).toBe(ERR.date);
  });
  test('U5b PATCH keeps an unchanged old date', () => {
    const old = new Date(NOW.getTime() - 400 * DAY);
    expect(parse(amount({ date: old.toISOString() }), { storedCreatedAt: old }).createdAt).toEqual(old);
    const other = new Date(old.getTime() - DAY).toISOString();
    expect(err(amount({ date: other }), { storedCreatedAt: old })).toBe(ERR.date);
  });
});

test('U6 trusted fields in the body never reach the result', () => {
  const r = parse(amount({ pointsEarned: 500, source: 'store', userId: 'x', storeId: 'y', id: 'z' }));
  for (const k of ['pointsEarned', 'source', 'userId', 'storeId', 'id']) expect(r).not.toHaveProperty(k);
});

test('rules 1-4', () => {
  expect(err(null)).toBe(ERR.body);
  expect(err([])).toBe(ERR.body);
  expect(err(amount({ kind: 'x' }))).toBe(ERR.kind);
  expect(err(amount({ category: 'other' }))).toBe(ERR.category);
  expect(err(amount({ category: 'constructor' }))).toBe(ERR.category);
});
