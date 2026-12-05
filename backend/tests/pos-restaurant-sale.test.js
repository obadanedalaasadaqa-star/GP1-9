// Phase 20: a restaurant sale (D3, D4) - recipe use at payment, S73, S74, S79, Q2, Q4.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const L = require('./loyaltyHelpers');
const { sell, line, payBody, restock } = require('./posBillHelpers');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');

jest.setTimeout(180_000);
let app, S, bun, patty, cheese, cola, napkin, burger, combo;
const put = (id, items) => request(app).put(`/api/pos/items/${id}/recipe`).set(P.bearer(S.biz.token))
  .send({ lines: items.map(([i, qty]) => ({ itemId: i.id, qty })) });
const item = (id) => prisma.catalogItem.findUnique({ where: { id } });
const moves = (itemId, kind) => prisma.stockMovement.findMany({ where: { itemId, ...(kind ? { kind } : {}) }, orderBy: { createdAt: 'asc' } });
const ledgerSum = async (id) => (await prisma.$queryRaw`
  SELECT COALESCE(sum("qtyMilli"), 0)::int AS s FROM nexus_stock_movements WHERE "itemId" = ${id}`)[0].s;
const expectCache = async (...items) => { for (const i of items) expect((await item(i.id)).stockMilli).toBe(await ledgerSum(i.id)); };
const stockItem = async (name, qty, extra = {}) => {
  const i = await P.addItem(app, S.biz, { name, priceFils: 500, ...extra });
  if (qty) await restock(app, S.biz, i, qty);
  return i;
};

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  S = await L.shop(app);
  bun = await stockItem('Bun', 100);
  patty = await stockItem('Patty', 50);
  cheese = await stockItem('Cheese (g)', 5000);
  cola = await stockItem('Cola can', 24);
  napkin = await stockItem('Napkin', 0);
  burger = await P.addItem(app, S.biz, { name: 'Burger', priceFils: 3000, kind: 'menu_item' });
  combo = await P.addItem(app, S.biz, { name: 'Combo', priceFils: 4000, kind: 'menu_item' });
  expect((await put(burger.id, [[bun, 1], [patty, 1], [cheese, 30], [napkin, 2]])).status).toBe(200);
  await request(app).patch(`/api/pos/items/${napkin.id}`).set(P.bearer(S.biz.token)).send({ trackStock: false });
  expect((await put(combo.id, [[bun, 1], [patty, 1], [cola, 1]])).status).toBe(200);
});
afterAll(async () => {
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

test('D3/D4: Burger x3 with a customer takes each tracked ingredient off once and makes a receipt', async () => {
  const c = await L.customer(app);
  const body = payBody([line(burger, 3)], { customerCode: `NEXUS:${c.user.serialNumber}:${c.user.id}` });
  const res = await sell(app, S.till, body);
  expect(res.status).toBe(201);
  expect(res.body.bill).toMatchObject({ receiptSent: true, pointsEarned: 9 });
  expect((await item(bun.id)).stockMilli).toBe(97000);
  expect((await item(patty.id)).stockMilli).toBe(47000);
  expect((await item(cheese.id)).stockMilli).toBe(4_910_000);
  expect((await item(napkin.id)).stockMilli).toBe(0);
  expect(await moves(napkin.id)).toHaveLength(0);
  for (const [i, q] of [[bun, -3000], [patty, -3000], [cheese, -90000]]) {
    const m = await moves(i.id, 'recipe_use');
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ qtyMilli: q, billId: res.body.bill.id });
  }
  expect(await prisma.receipt.count({ where: { userId: c.user.id } })).toBe(1);
  expect(await moves(burger.id)).toHaveLength(0);
  await expectCache(bun, patty, cheese, napkin);
});

test('Cola sold directly plus in a Combo is one stock row per item', async () => {
  const before = (await item(cola.id)).stockMilli;
  const res = await sell(app, S.till, payBody([line(cola, 2), line(combo, 1)]));
  expect(res.status).toBe(201);
  expect((await item(cola.id)).stockMilli).toBe(before - 3000);
  expect((await moves(cola.id, 'sale')).at(-1).qtyMilli).toBe(-2000);
  expect((await moves(cola.id, 'recipe_use')).at(-1).qtyMilli).toBe(-1000);
  await expectCache(cola, bun, patty);
});

test('voided Burger uses nothing; a menu item with no recipe sells and moves nothing; archived ingredient still taken off (Q4)', async () => {
  const bunBefore = (await item(bun.id)).stockMilli;
  expect((await sell(app, S.till, payBody([line(burger, 2, { voided: true }), line(cola, 1)]))).status).toBe(201);
  expect((await item(bun.id)).stockMilli).toBe(bunBefore);
  const plain = await P.addItem(app, S.biz, { name: 'Water', priceFils: 200, kind: 'menu_item' });
  expect((await sell(app, S.till, payBody([line(plain, 1)]))).status).toBe(201);
  expect(await moves(plain.id)).toHaveLength(0);
  const m = await P.addItem(app, S.biz, { name: 'Soup', priceFils: 1500, kind: 'menu_item' });
  const broth = await stockItem('Broth', 10);
  await put(m.id, [[broth, 2]]);
  await request(app).patch(`/api/pos/items/${broth.id}`).set(P.bearer(S.biz.token)).send({ active: false });
  expect((await sell(app, S.till, payBody([line(m, 1)]))).status).toBe(201);
  expect((await item(broth.id)).stockMilli).toBe(8000);
  await expectCache(broth);
});

test('S74: a serial-tracked ingredient is skipped at payment', async () => {
  const m = await P.addItem(app, S.biz, { name: 'Phone dish', priceFils: 1000, kind: 'menu_item' });
  const sn = await stockItem('Serial thing', 0);
  expect((await put(m.id, [[sn, 1]])).status).toBe(200);
  expect((await request(app).patch(`/api/pos/items/${sn.id}`).set(P.bearer(S.biz.token)).send({ serialTracked: true })).status).toBe(200);
  const r = await request(app).post(`/api/pos/items/${sn.id}/stock`).set(P.bearer(S.biz.token)).send({ kind: 'restock', serials: ['R-1', 'R-2'] });
  expect(r.status).toBe(200);
  expect((await sell(app, S.till, payBody([line(m, 1)]))).status).toBe(201);
  expect((await item(sn.id)).stockMilli).toBe(2000);
  expect(await moves(sn.id, 'recipe_use')).toHaveLength(0);
  const serials = await prisma.itemSerial.findMany({ where: { itemId: sn.id } });
  expect(serials.map((x) => x.status)).toEqual(['in_stock', 'in_stock']);
});

test('S79: more than the per-bill ingredient cap is refused and writes nothing', async () => {
  const capped = createApp({ rateLimit: false, testRoutes: true, posCaps: { recipeIngredientsPerBill: 3 } });
  const shop = await L.shop(capped);
  const ing = [];
  for (let i = 0; i < 4; i += 1) ing.push(await P.addItem(capped, shop.biz, { name: `I${i}`, priceFils: 100 }));
  const mk = async (name, list) => {
    const m = await P.addItem(capped, shop.biz, { name, priceFils: 1000, kind: 'menu_item' });
    const r = await request(capped).put(`/api/pos/items/${m.id}/recipe`).set(P.bearer(shop.biz.token))
      .send({ lines: list.map((i) => ({ itemId: i.id, qty: 1 })) });
    expect(r.status).toBe(200);
    return m;
  };
  const four = await mk('Four', ing);
  const three = await mk('Three', ing.slice(0, 3));
  const before = await prisma.business.findUnique({ where: { id: shop.bid } });
  const refused = await sell(capped, shop.till, payBody([line(four, 1)]));
  expect(refused.status).toBe(409);
  expect(refused.body.code).toBe('recipe_too_big');
  expect(await prisma.bill.count({ where: { businessId: shop.bid } })).toBe(0);
  expect(await prisma.stockMovement.count({ where: { businessId: shop.bid, kind: { not: 'restock' } } })).toBe(0);
  expect((await prisma.business.findUnique({ where: { id: shop.bid } })).lastBillNo).toBe(before.lastBillNo);
  const ar = await request(capped).post('/api/pos/bills').set(P.bearer(shop.till.token)).set('Accept-Language', 'ar').send(payBody([line(four, 1)]));
  expect(ar.body.error).toBe('تحتوي هذه الفاتورة على مكوّنات مختلفة أكثر من الحد المسموح.');
  expect((await sell(capped, shop.till, payBody([line(three, 1)]))).status).toBe(201);
});

test('an ingredient pushed past the stock range refuses the sale and writes nothing', async () => {
  const m = await P.addItem(app, S.biz, { name: 'Huge', priceFils: 100, kind: 'menu_item' });
  const flour = await stockItem('Flour', 0);
  await put(m.id, [[flour, 100_000]]);
  await request(app).post(`/api/pos/items/${flour.id}/stock`).set(P.bearer(S.biz.token)).send({ kind: 'restock', qty: -990_000 });
  const bills = await prisma.bill.count({ where: { businessId: S.bid } });
  const r = await sell(app, S.till, payBody([line(m, 100)]));
  expect(r.status).toBe(409);
  expect(r.body.code).toBe('stock_range');
  expect(await prisma.bill.count({ where: { businessId: S.bid } })).toBe(bills);
  expect(await moves(flour.id, 'recipe_use')).toHaveLength(0);
  await expectCache(flour);
});

test('reward (open) mode: the ingredients go down once at pay', async () => {
  const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
  const c = await L.customer(app);
  await L.givePoints(S.bid, c.user.id, 100);
  const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: burger, qty: 1 }));
  expect(o.status).toBe(201);
  const id = o.body.bill.id;
  const before = (await item(bun.id)).stockMilli;
  await L.decide(app, c, id, true);
  const res = await L.payOpen(app, S.till, id, { payment: { method: 'card' }, totalFils: o.body.bill.totalFils });
  expect(res.status).toBe(200);
  expect((await item(bun.id)).stockMilli).toBe(before - 1000);
  expect(await prisma.stockMovement.count({ where: { itemId: bun.id, kind: 'recipe_use', billId: id } })).toBe(1);
  await expectCache(bun);
});

test('Q2: a full refund does not give the ingredients back', async () => {
  const res = await sell(app, S.till, payBody([line(burger, 1)]));
  const bunAfter = (await item(bun.id)).stockMilli;
  const n = await prisma.stockMovement.count({ where: { itemId: bun.id } });
  const refund = await request(app).post(`/api/pos/bills/${res.body.bill.id}/refund`).set(P.bearer(S.biz.token))
    .send({ clientId: crypto.randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 3000 });
  expect([200, 201]).toContain(refund.status);
  expect((await prisma.bill.findUnique({ where: { id: res.body.bill.id } })).status).toBe('refunded');
  expect((await item(bun.id)).stockMilli).toBe(bunAfter);
  expect(await prisma.stockMovement.count({ where: { itemId: bun.id } })).toBe(n);
});

test('two parallel pays (Cola directly, Combo) both finish and the cache equals the ledger', async () => {
  const before = (await item(cola.id)).stockMilli;
  const [a, b] = await Promise.all([
    sell(app, S.till, payBody([line(cola, 1)])), sell(app, S.till, payBody([line(combo, 1)])),
  ]);
  expect([a.status, b.status]).toEqual([201, 201]);
  expect((await item(cola.id)).stockMilli).toBe(before - 2000);
  await expectCache(cola, bun, patty);
});
