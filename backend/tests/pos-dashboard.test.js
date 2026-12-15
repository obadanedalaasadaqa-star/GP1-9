// Phase 19: the owner's dashboard (D6, D7) and S64 / S66.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(180_000);
let app, S, till2, other;
const FORBIDDEN = ['customerId', 'staffId', 'clientId', 'serialNumber', 'email', 'loyaltyPoints', 'claimCodeHash', 'storeId', 'password', 'tokenVersion'];
const uuid = () => crypto.randomUUID();
const H = 3600_000;
const bounds = (from, to) => `${new Date(from).toISOString()},${new Date(to).toISOString()}`;
const dash = (who, query) => request(app).get('/api/pos/dashboard').set(P.bearer(who.token)).query(query);
const refund = (who, bill, qty, total) => request(app).post(`/api/pos/bills/${bill.id}/refund`).set(P.bearer(who.token))
  .send({ clientId: uuid(), lines: [{ position: 0, qty }], totalFils: total });
const backdate = (id, hours) => prisma.$executeRaw`UPDATE nexus_bills SET "createdAt" = NOW() - make_interval(hours => ${hours}::int) WHERE id = ${id}`;
const setLow = (who, item, lowStockQty) => request(app).patch(`/api/pos/items/${item.id}`).set(P.bearer(who.token)).send({ lowStockQty });
const stockUp = (who, item, qty) => request(app).post(`/api/pos/items/${item.id}/stock`).set(P.bearer(who.token)).send({ kind: 'restock', qty });

// One business's seed: see the expected numbers in the tests below.
async function seed(shop, till, second) {
  const c = await L.customer(app);
  await L.givePoints(shop.bid, c.user.id, 100);
  const reward = await L.addReward(app, shop.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
  const pay = async (who, qty, method, extra = {}) => (await sell(app, who, payBody([line(shop.item, qty)], { payment: { method, ...(method === 'cash' ? { tenderedFils: 100000 } : {}) }, ...extra }))).body.bill;
  await pay(till, 2, 'cash');
  await pay(second, 1, 'card');
  const o = await sell(app, till, L.openBody({ customer: c, reward, item: shop.item }));
  await L.decide(app, c, o.body.bill.id, true);
  await L.payOpen(app, till, o.body.bill.id, { payment: { method: 'card' }, totalFils: o.body.bill.totalFils });
  const c2 = await L.customer(app);
  await L.givePoints(shop.bid, c2.user.id, 100);
  await sell(app, till, L.openBody({ customer: c2, reward, item: shop.item })); // stays open
  await sell(app, till, { clientId: uuid(), cancel: true, lines: [line(shop.item, 1, { voided: true })], totalFils: 0 });
  const b4 = await pay(till, 2, 'card');
  const b5 = await pay(till, 1, 'card');
  await backdate(b4.id, 30);
  await backdate(b5.id, 30);
  expect((await refund(shop.biz, b4, 1, 8000)).status).toBe(201);
  expect((await refund(shop.biz, b5, 1, 8000)).status).toBe(201);
}

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  S = await L.shop(app);
  till2 = await P.addCashier(app, S.biz, `d${crypto.randomInt(0, 1e6)}`);
  other = await L.shop(app);
  const otherItem = await P.addItem(app, other.biz, { name: 'Zed Other Item', priceFils: 5000 });
  await stockUp(other.biz, otherItem, 3);
  await setLow(other.biz, otherItem, 5);
  await seed(other, other.till, await P.addCashier(app, other.biz, `e${crypto.randomInt(0, 1e6)}`));
  await seed(S, S.till, till2);
  // low-stock items of S
  const mk = async (name, stock, level, extra = {}) => {
    const item = await P.addItem(app, S.biz, { name, priceFils: 1000, ...extra });
    if (stock) await stockUp(S.biz, item, stock);
    if (level !== null) await setLow(S.biz, item, level);
    return item;
  };
  await mk('Low A', 3, 5);
  await mk('Low B', 5, 5);
  await mk('No level', 0, null);
  const gone = await mk('Archived low', 0, 5);
  await request(app).patch(`/api/pos/items/${gone.id}`).set(P.bearer(S.biz.token)).send({ active: false });
  const plain = await P.addItem(app, S.biz, { name: 'Untracked', priceFils: 1000, trackStock: false });
  await prisma.$executeRaw`UPDATE nexus_catalog_items SET "lowStockMilli" = 5000 WHERE id = ${plain.id}`;
});
afterAll(async () => {
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

describe('D6 numbers', () => {
  test('today: only paid-family bills, refunds by the date they were made, S64 isolation, no forbidden keys', async () => {
    const now = Date.now();
    const res = await dash(S.biz, { bounds: bounds(now - 12 * H, now + H) });
    expect(res.status).toBe(200);
    const d = res.body;
    expect(d.sales).toEqual({ bills: 3, grossFils: 31000, discountFils: 0, refunds: 2, refundFils: 16000, netFils: 15000, averageFils: 10333 });
    expect(d.payments).toEqual([
      { method: 'cash', bills: 1, grossFils: 16000, refundFils: 0 },
      { method: 'card', bills: 2, grossFils: 15000, refundFils: 16000 },
    ]);
    expect(d.cashiers.map((c) => [c.bills, c.grossFils])).toEqual([[2, 23000], [1, 8000]]);
    expect(d.topItems).toEqual([{ itemId: S.item.id, name: 'Dog food', qty: 4, salesFils: 32000 }]);
    expect(d.loyalty).toEqual({ earned: 207, redeemed: 10, refunded: 0, redemptions: 1, customers: 2 });
    for (const k of FORBIDDEN) expect(P.allKeys(d).has(k)).toBe(false);
    expect(JSON.stringify(d)).not.toContain('Zed Other');
    expect(d.lowStock.total).toBe(2);
  });

  test('a period that includes yesterday counts its bills too', async () => {
    const now = Date.now();
    const d = (await dash(S.biz, { bounds: bounds(now - 48 * H, now + H) })).body;
    expect(d.sales).toMatchObject({ bills: 5, grossFils: 55000, refunds: 2, refundFils: 16000, netFils: 39000 });
    expect(d.topItems[0]).toMatchObject({ qty: 5, salesFils: 40000 });
  });

  test('empty period: zeros and no rows', async () => {
    const now = Date.now();
    const d = (await dash(S.biz, { bounds: bounds(now + 2 * H, now + 3 * H) })).body;
    expect(d.sales).toEqual({ bills: 0, grossFils: 0, discountFils: 0, refunds: 0, refundFils: 0, netFils: 0, averageFils: 0 });
    expect(d.payments).toEqual([]);
    expect(d.topItems).toEqual([]);
    expect(d.lowStock.total).toBe(2);
  });

  test('bad bounds give 400, a cashier gets 403', async () => {
    const now = Date.now();
    for (const q of [{}, { bounds: new Date(now).toISOString() }, { bounds: `${bounds(now, now + H)},${new Date(now + 2 * H).toISOString()}` },
      { bounds: bounds(now + H, now) }, { bounds: bounds(now - 401 * 86_400_000, now) }, { bounds: 'x,y' }]) {
      const r = await dash(S.biz, q);
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('Choose a valid period.');
    }
    expect((await dash(S.till, { bounds: bounds(now - H, now) })).status).toBe(403);
  });

  test('an array ?bounds=a&bounds=b gives 400 (S101)', async () => {
    const now = Date.now();
    const r = await request(app).get(`/api/pos/dashboard?bounds=${new Date(now - H).toISOString()}&bounds=${new Date(now).toISOString()}`).set(P.bearer(S.biz.token));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Choose a valid period.');
  });
});

describe('D7 low stock', () => {
  test('lists active tracked items at or below their level, most below first; ignores no level, archived, untracked', async () => {
    const now = Date.now();
    const { lowStock } = (await dash(S.biz, { bounds: bounds(now - H, now) })).body;
    expect(lowStock.items.map((i) => [i.name, i.stockQty, i.lowStockQty])).toEqual([['Low A', 3, 5], ['Low B', 5, 5]]);
    expect(lowStock.total).toBe(2);
    expect(Object.keys(lowStock.items[0]).sort()).toEqual(['id', 'lowStockQty', 'name', 'stockQty']);
  });

  test('the item reply carries lowStockQty; null turns it off; trackStock false clears it', async () => {
    const item = await P.addItem(app, S.biz, { name: 'Level me', priceFils: 1000, lowStockQty: 4 });
    expect(item.lowStockQty).toBe(4);
    expect((await setLow(S.biz, item, null)).body.item.lowStockQty).toBeNull();
    await setLow(S.biz, item, 2);
    const off = await request(app).patch(`/api/pos/items/${item.id}`).set(P.bearer(S.biz.token)).send({ trackStock: false });
    expect(off.body.item).toMatchObject({ trackStock: false, lowStockQty: null });
    expect((await setLow(S.biz, item, -1)).status).toBe(400);
    expect((await setLow(S.biz, item, 1.5)).status).toBe(400);
    expect((await setLow(S.till, item, 3)).status).toBe(403);
    const got = await request(app).get('/api/pos/items').set(P.bearer(S.till.token)).query({ q: 'Low A' });
    expect(got.body.items[0].lowStockQty).toBe(5);
  });
});

describe('Extra 3 sales export (S151)', () => {
  const exp = (who, query, a = app) => request(a).get('/api/pos/sales-export').set(P.bearer(who.token)).query(query);
  const KEYS = ['createdAt', 'number', 'paymentMethod', 'pricesIncludeTax', 'rewardFils', 'saleDiscountFils', 'staffName', 'subtotalFils', 'taxFils', 'totalFils', 'type'];

  test('the totals add up to the dashboard net for the same dates, with a partly and a fully refunded bill in range', async () => {
    const now = Date.now();
    const q = { bounds: bounds(now - 48 * H, now + H) };
    const res = await exp(S.biz, q);
    expect(res.status).toBe(200);
    const total = res.body.rows.reduce((s, r) => s + r.totalFils, 0);
    expect(total).toBe((await dash(S.biz, q)).body.sales.netFils);
    const refunds = res.body.rows.filter((r) => r.type === 'refund');
    expect(refunds.length).toBe(2);
    expect(refunds.every((r) => r.totalFils < 0 && r.subtotalFils === null && r.taxFils === null && r.saleDiscountFils === null && r.rewardFils === null && r.pricesIncludeTax === null)).toBe(true);
    const times = res.body.rows.map((r) => r.createdAt);
    expect([...times].sort()).toEqual(times); // oldest first
    expect(res.body.rows.filter((r) => r.type === 'sale').length).toBe(5);
  });

  test('every row has exactly the listed keys, also on a bill that has a customer; no ids, names or serials leak', async () => {
    const c = await L.customer(app);
    const shop = await L.shop(app);
    await sell(app, shop.till, payBody([line(shop.item, 1)], { customerCode: c.user.serialNumber }));
    const now = Date.now();
    const res = await exp(shop.biz, { bounds: bounds(now - H, now + H) });
    expect(res.body.rows).toHaveLength(1);
    expect(Object.keys(res.body.rows[0]).sort()).toEqual(KEYS);
    expect(res.body.rows[0]).toMatchObject({ type: 'sale', totalFils: 8000, saleDiscountFils: 0, rewardFils: 0 });
    const text = JSON.stringify(res.body);
    for (const k of [c.user.serialNumber, c.user.email, 'customerId', 'clientId', shop.bid]) expect(text).not.toContain(k);
  });

  test('a cashier is 403, another business sees only its own, bad bounds are 400', async () => {
    const now = Date.now();
    const q = { bounds: bounds(now - 48 * H, now + H) };
    expect((await exp(S.till, q)).status).toBe(403);
    expect((await exp(other.biz, q)).body.rows.length).toBeGreaterThan(0);
    expect((await exp(other.biz, q)).body.rows.map((r) => r.staffName)).not.toContain('Zed Other');
    for (const bad of [{}, { bounds: bounds(now + H, now) }, { bounds: bounds(now - 401 * 86_400_000, now) }]) {
      const r = await exp(S.biz, bad);
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('Choose a valid period.');
    }
  });

  test('over the cap: 409 too_many, and the database never returns more than cap + 1 rows', async () => {
    const capped = createApp({ rateLimit: false, posCaps: { exportRows: 3 } });
    const now = Date.now();
    const res = await exp(S.biz, { bounds: bounds(now - 48 * H, now + H) }, capped);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'too_many', error: 'Too many sales for one file. Choose a shorter period.' });
    expect(res.body.rows).toBeUndefined();
    const { salesRows } = require('../src/lib/dashboardQueries');
    expect(await salesRows(S.bid, new Date(now - 48 * H), new Date(now + H), 3)).toHaveLength(4);
  });
});
