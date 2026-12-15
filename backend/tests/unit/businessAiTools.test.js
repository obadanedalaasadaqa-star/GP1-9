// Phase 22: the business chat tools (S88 closed dispatcher, S89 no identifiers, S92 code-only logs).
const { ToolInputError } = require('../../src/lib/aiTools');
const { BIZ_TOOLS, runBusinessTool, cashiersOf, jd } = require('../../src/lib/businessAiTools');

const RAW = {
  sales: { bills: 3, grossFils: 31000, discountFils: 1500 }, refunds: { count: 1, fils: 8000 },
  payments: [{ method: 'cash', bills: 1, grossFils: 16000, refundFils: 0 }, { method: 'card', bills: 2, grossFils: 15000, refundFils: 8000 }],
  cashiers: [{ id: 'staff-id-1', name: 'Sara Lastmarker', firstName: 'Sara', bills: 2, grossFils: 23000 }],
  topItems: [{ itemId: 'item-id-1', name: 'Dog\nfood', qtyMilli: 4000, salesFils: 32000 }],
  loyalty: { earned: 207, redeemed: 10, refunded: 0, redemptions: 1, customers: 2 },
};
const fake = () => ({
  summary: jest.fn(async () => RAW),
  salesTrend: jest.fn(async () => [{ bucket: '2026-03-10', bills: 2, grossFils: 5000, refundFils: 1000 }]),
  itemSales: jest.fn(async () => [{ name: 'Tea', qtyMilli: 1500, salesFils: 3000, bills: 2 }, { name: 'Cake', qtyMilli: 1000, salesFils: 2000, bills: 1 }]),
  stockItems: jest.fn(async () => ({ items: [{ name: 'Tea', kind: 'product', stockMilli: 2000, lowStockMilli: 5000 }], lowTotal: 4 })),
});
const OK = { from: '2026-03-01', to: '2026-03-10' };
const run = (name, input, queries = fake()) => runBusinessTool(name, input, { bid: 'biz-1', tz: 180, queries });
const keys = (v, out = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keys(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keys(x, out); }
  return out;
};

test('the five tools, no business or id field anywhere in their schemas', () => {
  expect(BIZ_TOOLS.map((t) => t.name)).toEqual(['get_sales_summary', 'compare_periods', 'get_sales_trend', 'get_item_sales', 'get_stock']);
  for (const t of BIZ_TOOLS) {
    expect(t.strict).toBe(true);
    expect(t.input_schema.additionalProperties).toBe(false);
    expect(Object.keys(t.input_schema.properties).filter((k) => /id$|business|user/i.test(k))).toEqual([]);
  }
});

test('S88: app tool names and prototype names are refused before any query', async () => {
  const q = fake();
  for (const name of ['get_spending_summary', 'get_top_products', 'list_receipts', 'constructor', '__proto__', 'toString']) {
    await expect(run(name, OK, q)).rejects.toBeInstanceOf(ToolInputError);
  }
  for (const fn of Object.values(q)) expect(fn).not.toHaveBeenCalled();
});

test('unknown, missing and bad fields are refused before any query', async () => {
  const q = fake();
  const bad = [
    ['get_sales_summary', { ...OK, businessId: 'x' }], ['get_sales_summary', { ...OK, bid: 'x' }], ['get_sales_summary', { ...OK, userId: 'x' }],
    ['get_sales_summary', { from: '2026-03-01' }], ['get_sales_summary', null], ['get_sales_summary', { from: '2026-02-30', to: '2026-03-01' }],
    ['get_sales_summary', { from: '2019-12-31', to: '2020-01-02' }], ['get_sales_summary', { from: '2026-03-10', to: '2026-03-01' }],
    ['get_sales_summary', { from: '2020-01-01', to: '2022-01-02' }],
    ['get_sales_trend', { ...OK, by: 'week' }], ['get_sales_trend', { from: '2026-01-01', to: '2026-04-05', by: 'day' }],
    ['get_sales_trend', { from: '2020-01-01', to: '2022-02-01', by: 'month' }],
    ['get_item_sales', { ...OK, limit: 0 }], ['get_item_sales', { ...OK, limit: 21 }], ['get_item_sales', { ...OK, item: 'x'.repeat(41) }],
    ['get_item_sales', { ...OK, sort: 'name' }], ['get_item_sales', { ...OK, sort: "qty; DROP TABLE x" }],
    ['get_stock', { limit: 31 }], ['get_stock', { low_only: 'yes' }], ['get_stock', { item: '' }],
    ['compare_periods', { a_from: '2026-03-01', a_to: '2026-03-02', b_from: '2026-02-01' }],
  ];
  for (const [name, input] of bad) await expect(run(name, input, q)).rejects.toBeInstanceOf(ToolInputError);
  for (const fn of Object.values(q)) expect(fn).not.toHaveBeenCalled();
  // the limits themselves are fine
  await run('get_sales_trend', { from: '2026-01-01', to: '2026-04-02', by: 'day' }, q);
  await run('get_sales_trend', { from: '2024-02-01', to: '2026-01-31', by: 'month' }, q);
});

test('bid comes from the context only', async () => {
  const q = fake();
  await run('get_sales_summary', OK, q);
  await run('get_sales_trend', { ...OK, by: 'day' }, q);
  await run('get_item_sales', OK, q);
  await run('get_stock', {}, q);
  await run('compare_periods', { a_from: '2026-03-01', a_to: '2026-03-02', b_from: '2026-02-01', b_to: '2026-02-02' }, q);
  for (const fn of Object.values(q)) for (const call of fn.mock.calls) expect(call[0]).toBe('biz-1');
});

test('outputs: JD with 3 decimals, names cleaned, no ids, first names only (S89)', async () => {
  const q = fake();
  const s = await run('get_sales_summary', OK, q);
  expect(s).toMatchObject({ net: '23.000', gross: '31.000', refunds: '8.000', discountsGiven: '1.500', bills: 3, averageBill: '10.333' });
  expect(s.cashiers).toEqual([{ cashier: 'Sara', bills: 2, gross: '23.000' }]);
  expect(s.topItems[0]).toEqual({ item: 'Dog food', qty: 4, sales: '32.000' });
  expect(s.loyalty).toEqual({ pointsEarned: 207, pointsRedeemed: 10, rewardsUsed: 1, customers: 2 });
  const c = await run('compare_periods', { a_from: '2026-03-01', a_to: '2026-03-02', b_from: '2026-02-01', b_to: '2026-02-02' }, q);
  expect(c).toMatchObject({ difference: '0.000', change: '0%' });
  const outs = [s, c, await run('get_sales_trend', { ...OK, by: 'day' }, q), await run('get_item_sales', OK, q), await run('get_stock', {}, q)];
  for (const o of outs) {
    for (const k of keys(o)) expect(k).not.toMatch(/^(id|itemId|staffId|barcode|serial\w*)$/i);
    expect(JSON.stringify(o)).not.toMatch(/Lastmarker|staff-id|item-id/);
  }
  const t = await run('get_sales_trend', { ...OK, by: 'day' }, q);
  expect(t.buckets[0]).toEqual({ day: '2026-03-10', bills: 2, gross: '5.000', refunds: '1.000', net: '4.000' });
  expect((await run('get_item_sales', { ...OK, limit: 1 }, q))).toMatchObject({ items: [{ item: 'Tea', qty: 1.5, sales: '3.000', bills: 2 }], truncated: true });
  expect((await run('get_stock', {}, q))).toEqual({ items: [{ item: 'Tea', stock: 2, alertAt: 5 }], lowTotal: 4, truncated: false });
});

test('S89: cashiersOf reads the raw first name, never the full name', () => {
  const out = cashiersOf({ cashiers: [{ name: 'Sara Lastmarker', firstName: 'Sara', bills: '2', grossFils: '23000' }, { name: 'علي أحمد', firstName: 'علي', bills: 1, grossFils: 1000 }] });
  expect(out.map((c) => c.cashier)).toEqual(['Sara', 'علي']);
  expect(JSON.stringify(out)).not.toContain('Lastmarker');
});

test('output over 8 KB is cut and marked truncated', async () => {
  const q = fake();
  q.salesTrend = jest.fn(async () => Array.from({ length: 92 }, (_, i) => ({ bucket: `2026-01-${i}-${'x'.repeat(30)}`, bills: 1, grossFils: 1e12, refundFils: 0 })));
  const t = await run('get_sales_trend', { from: '2026-01-01', to: '2026-04-02', by: 'day' }, q);
  expect(Buffer.byteLength(JSON.stringify(t))).toBeLessThanOrEqual(8 * 1024);
  expect(t.truncated).toBe(true);
});

test('S92: a database error is logged by code only and rethrown generic', async () => {
  const q = fake();
  const err = Object.assign(new Error('Invalid prisma query ... ILIKE %secret-filter%'), { code: 'P2010', name: 'PrismaClientKnownRequestError' });
  q.itemSales = jest.fn(async () => { throw err; });
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  await expect(run('get_item_sales', { ...OK, item: 'secret-filter' }, q)).rejects.toThrow(/^tool failed$/);
  const logged = JSON.stringify(spy.mock.calls);
  expect(spy.mock.calls[0]).toEqual(['[pos/ai] tool get_item_sales P2010']);
  expect(logged).not.toContain('secret-filter');
  spy.mockRestore();
});

test('jd: three decimals, ASCII minus', () => {
  expect(jd(1255)).toBe('1.255');
  expect(jd(-500)).toBe('-0.500');
  expect(jd(0)).toBe('0.000');
});
