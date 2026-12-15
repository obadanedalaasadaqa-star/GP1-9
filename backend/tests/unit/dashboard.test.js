const { shape, dashboardBounds } = require('../../src/lib/dashboard');

const rows = (over = {}) => ({
  sales: { bills: 3, grossFils: 31000 }, refunds: { count: 1, fils: 40000 },
  payments: [{ method: 'card', bills: 2, grossFils: 15000, refundFils: 0 }, { method: 'cash', bills: 1, grossFils: 16000, refundFils: 40000 }],
  cashiers: [{ name: 'A B', bills: 3, grossFils: 31000 }],
  topItems: [{ itemId: 'i1', name: 'Milk', qtyMilli: 4000, salesFils: 32000 }],
  loyalty: { earned: 5, redeemed: 2, refunded: -1, redemptions: 1, customers: 1 }, ...over,
});
const low = { items: [{ id: 'i1', name: 'Milk', stockMilli: 3000, lowStockMilli: 5000 }], total: 1 };
const from = new Date('2026-12-01T00:00:00Z');
const to = new Date('2026-12-02T00:00:00Z');

test('average rounds half up, a negative net is kept, quantities are in units, cash comes before card', () => {
  const d = shape(rows(), low, from, to);
  expect(d.sales).toEqual({ bills: 3, grossFils: 31000, discountFils: 0, refunds: 1, refundFils: 40000, netFils: -9000, averageFils: 10333 });
  expect(d.payments.map((p) => p.method)).toEqual(['cash', 'card']);
  expect(d.topItems[0].qty).toBe(4);
  expect(d.lowStock).toEqual({ items: [{ id: 'i1', name: 'Milk', stockQty: 3, lowStockQty: 5 }], total: 1 });
  expect(d.from).toBe(from.toISOString());
});

test('zero bills gives an average of 0', () => {
  const d = shape(rows({ sales: { bills: 0, grossFils: 0 }, refunds: { count: 0, fils: 0 } }), { items: [], total: 0 }, from, to);
  expect(d.sales.averageFils).toBe(0);
  expect(d.sales.netFils).toBe(0);
});

test('dashboardBounds: two instants up to 400 days, null for anything else', () => {
  const d = 86_400_000, a = '2026-01-01T00:00:00.000Z', iso = (ms) => new Date(Date.parse(a) + ms).toISOString();
  for (const bad of [undefined, '', 'x,y', a, `${a},${iso(d)},${iso(2 * d)}`, `${iso(d)},${a}`, `${a},${iso(401 * d)}`, [a, iso(d)]]) {
    expect(dashboardBounds(bad)).toBeNull();
  }
  const ok = dashboardBounds(`${a},${iso(400 * d)}`);
  expect(ok).toHaveLength(2);
  expect(ok[0]).toBeInstanceOf(Date);
});
