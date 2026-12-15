// Phase 22: the business AI read queries (S64 isolation, S90 literal LIKE, tz buckets).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');
const Q = require('../src/lib/businessAiQueries');
const { lowStock } = require('../src/lib/dashboardQueries');

jest.setTimeout(120_000);
let app, A, B, pct, under, plain;
const at = (id, iso) => prisma.$executeRaw`UPDATE nexus_bills SET "createdAt" = ${iso}::timestamptz WHERE id = ${id}`;
const pay = async (shop, item, qty, extra = {}) => (await sell(app, shop.till, payBody([line(item, qty)], extra))).body.bill;
const range = (a, b) => [new Date(a), new Date(b)];

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  A = await L.shop(app);
  B = await L.shop(app);
  pct = await P.addItem(app, A.biz, { name: '100% Juice', priceFils: 1000 });
  under = await P.addItem(app, A.biz, { name: 'a_b', priceFils: 2000 });
  plain = await P.addItem(app, A.biz, { name: 'Plainx', priceFils: 500 });
  for (const i of [pct, under, plain]) await restock(app, A.biz, i, 10);
  // A: 23:30 local (UTC+3) on 2026-03-10 = 20:30Z the same day; a bill just after local midnight on the 11th.
  const b1 = await pay(A, A.item, 2);
  const b2 = await pay(A, pct, 1);
  const b3 = await pay(A, under, 3);
  const b4 = await pay(A, plain, 1);
  await at(b1.id, '2026-03-10T20:30:00Z');
  await at(b2.id, '2026-03-10T21:10:00Z'); // 00:10 local on the 11th
  await at(b3.id, '2026-03-12T10:00:00Z');
  await at(b4.id, '2026-03-12T10:00:00Z');
  // a voided line on a paid bill, and a refund on b1 (made now; the table is append-only, so its date can't be moved)
  await sell(app, A.till, payBody([line(A.item, 1), line(plain, 2, { voided: true })]))
    .then((r) => at(r.body.bill.id, '2026-03-12T11:00:00Z'));
  const rf = await request(app).post(`/api/pos/bills/${b1.id}/refund`).set(P.bearer(A.biz.token))
    .send({ clientId: crypto.randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 8000 });
  expect(rf.status).toBe(201);
  // B sells too, with an item of its own
  const zz = await P.addItem(app, B.biz, { name: 'ZZ-B-ONLY', priceFils: 1000 });
  await restock(app, B.biz, zz, 10);
  await at((await pay(B, zz, 5)).id, '2026-03-10T10:00:00Z');
});
afterAll(async () => { await P.cleanupPos(); await cleanup(); });

const [FROM, TO] = range('2026-03-09T21:00:00Z', '2026-03-14T21:00:00Z'); // local 2026-03-10 .. 03-14 at UTC+3

test('hasSales is per business', async () => {
  expect(await Q.hasSales(A.bid)).toBe(true);
  const empty = await L.shop(app);
  expect(await Q.hasSales(empty.bid)).toBe(false);
});

test('salesTrend by day: the 23:30 local bill lands on its local day, refunds by their own day, empty days filled', async () => {
  const t = await Q.salesTrend(A.bid, FROM, TO, 180, 'day');
  expect(t.map((x) => x.bucket)).toEqual(['2026-03-10', '2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14']);
  expect(t[0]).toMatchObject({ bills: 1, grossFils: 16000, refundFils: 0 });
  expect(t[1]).toMatchObject({ bills: 1, grossFils: 1000 });
  expect(t[2]).toMatchObject({ bills: 3, refundFils: 0 });
  expect(t[3]).toMatchObject({ bills: 0, grossFils: 0, refundFils: 0 });
});

test('salesTrend: a refund is bucketed by its own date, not the bill\'s', async () => {
  const now = Date.now();
  const t = await Q.salesTrend(A.bid, new Date(now - 86_400_000), new Date(now + 86_400_000), 180, 'day');
  expect(t.reduce((n, x) => n + x.refundFils, 0)).toBe(8000);
  expect(t.reduce((n, x) => n + x.bills, 0)).toBe(0);
});

test('salesTrend by month', async () => {
  const t = await Q.salesTrend(A.bid, ...range('2026-01-31T21:00:00Z', '2026-03-31T21:00:00Z'), 180, 'month');
  expect(t.map((x) => x.bucket)).toEqual(['2026-02', '2026-03']);
  expect(t[0].bills).toBe(0);
  expect(t[1].bills).toBe(5);
});

test('itemSales excludes voided lines, nets refunds, sorts and truncates', async () => {
  const rows = await Q.itemSales(A.bid, FROM, TO, { sort: 'qty', limit: 20 });
  const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
  expect(byName['Dog food']).toMatchObject({ qtyMilli: 2000, salesFils: 16000 }); // 3 sold, 1 refunded
  expect(byName.Plainx).toMatchObject({ qtyMilli: 1000 }); // the voided 2 are not counted
  expect(rows[0].name).toBe('a_b');
  expect((await Q.itemSales(A.bid, FROM, TO, { sort: 'sales', limit: 1 }))).toHaveLength(2); // limit + 1
});

test('S90: % and _ in the item filter match only that literal character', async () => {
  const pctRows = await Q.itemSales(A.bid, FROM, TO, { name: '%', sort: 'qty', limit: 20 });
  expect(pctRows.map((r) => r.name)).toEqual(['100% Juice']);
  const underRows = await Q.itemSales(A.bid, FROM, TO, { name: '_', sort: 'qty', limit: 20 });
  expect(underRows.map((r) => r.name)).toEqual(['a_b']);
  const st = await Q.stockItems(A.bid, { name: '%', limit: 10 });
  expect(st.items.map((r) => r.name)).toEqual(['100% Juice']);
});

test('isolation: nothing of B reaches A, and stockItems(lowOnly) matches lowStock', async () => {
  const all = await Q.itemSales(A.bid, FROM, TO, { sort: 'qty', limit: 20 });
  expect(JSON.stringify(all)).not.toContain('ZZ-B-ONLY');
  expect(JSON.stringify(await Q.stockItems(A.bid, { limit: 30 }))).not.toContain('ZZ-B-ONLY');
  await request(app).patch(`/api/pos/items/${plain.id}`).set(P.bearer(A.biz.token)).send({ lowStockQty: 50 });
  const low = await lowStock(A.bid);
  const mine = await Q.stockItems(A.bid, { lowOnly: true, limit: 30 });
  expect(mine.items.map((i) => i.name).sort()).toEqual(low.items.map((i) => i.name).sort());
  expect(mine.lowTotal).toBe(low.total);
});

test('itemSales counts a discounted line at its net, less the refunded share (Extra 3)', async () => {
  const shop = await L.shop(app);
  const cola = await P.addItem(app, shop.biz, { name: 'Cola', priceFils: 5000 });
  await restock(app, shop.biz, cola, 10);
  // 2 x 5.000, 1.000 item discount and 1.500 bill discount: net 7.500; one unit refunded: 3.750 left
  const paid = await sell(app, shop.biz, payBody([line(cola, 2, { itemDiscountFils: 1000 })], { billDiscountFils: 1500, totalFils: 7500 }));
  expect(paid.status).toBe(201);
  const now = Date.now();
  const [full] = await Q.itemSales(shop.bid, new Date(now - 3_600_000), new Date(now + 3_600_000), { sort: 'sales', limit: 5 });
  expect(full).toMatchObject({ name: 'Cola', qtyMilli: 2000, salesFils: 7500 });
  const rf = await request(app).post(`/api/pos/bills/${paid.body.bill.id}/refund`).set(P.bearer(shop.biz.token))
    .send({ clientId: crypto.randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 3750 });
  expect(rf.status).toBe(201);
  const [half] = await Q.itemSales(shop.bid, new Date(now - 3_600_000), new Date(now + 3_600_000), { sort: 'sales', limit: 5 });
  expect(half).toMatchObject({ qtyMilli: 1000, salesFils: 3750 });
});
