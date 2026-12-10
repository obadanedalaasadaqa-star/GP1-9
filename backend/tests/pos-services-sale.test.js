// Phase 21: a garage bill (service + parts) to the phone (D2-D4), S85.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const crypto = require('crypto');
const http = require('http');
const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const L = require('./loyaltyHelpers');
const { sell, line, payBody, restock, approve } = require('./posBillHelpers');

jest.setTimeout(180_000);
let app, server, url, G, till, svc, part;
const sockets = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const item = (id) => prisma.catalogItem.findUnique({ where: { id } });
const moves = (itemId) => prisma.stockMovement.findMany({ where: { itemId }, orderBy: { createdAt: 'asc' } });
const ledgerSum = async (id) => (await prisma.$queryRaw`
  SELECT COALESCE(sum("qtyMilli"), 0)::int AS s FROM nexus_stock_movements WHERE "itemId" = ${id}`)[0].s;
const refund = (who, bill, lines, totalFils) => request(app).post(`/api/pos/bills/${bill.id}/refund`).set(P.bearer(who.token))
  .send({ clientId: crypto.randomUUID(), lines, totalFils });
const garageBill = (c, extra = {}) => payBody([line(svc, 1), line(part, 4)], { customerCode: c.user.serialNumber, ...extra });

async function listen(token) {
  const socket = connectClient(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(socket);
  const events = [];
  socket.on('receipt:new', (e) => events.push(e));
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  return events;
}

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  server = http.createServer(app);
  initRealtime(server);
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}`;
  G = await P.ownerReady(app, { businessName: 'Test Garage', type: 'services', category: 'Services' });
  await approve(G.business.id);
  till = await P.addCashier(app, G, 'garage1');
  svc = await P.addItem(app, G, { name: 'Tire change labour', priceFils: 5000, kind: 'service' });
  part = await P.addItem(app, G, { name: 'Tire 205/55', priceFils: 12000 });
  await restock(app, G, part, 10);
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await closeRealtime();
  await new Promise((r) => server.close(r));
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

test('D2/D3: a garage bill with a customer is one Services receipt with both lines, a live push and points; only the part leaves stock', async () => {
  const c = await L.customer(app);
  const events = await listen(c.token);
  const res = await sell(app, till, garageBill(c));
  await budgetChecksIdle();
  await sleep(300);
  expect(res.status).toBe(201);
  expect(res.body.bill).toMatchObject({ status: 'paid', receiptSent: true, totalFils: 53000, pointsEarned: 53 });
  const rows = await prisma.receipt.findMany({ where: { userId: c.user.id } });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ storeName: 'Test Garage', category: 'Services', totalAmount: 53, pointsEarned: 53 });
  expect(rows[0].lineItems).toEqual([
    { name: 'Tire change labour', qty: 1, unitPrice: 5 }, { name: 'Tire 205/55', qty: 4, unitPrice: 12 },
  ]);
  expect(events).toHaveLength(1);
  expect(events[0].receipt.id).toBe(rows[0].id);
  expect(await L.balanceOf(G.business.id, c.user.id)).toMatchObject({ balance: 53, ledger: 53 });
  // D2 / S85: one sale movement, for the part only
  expect(await moves(svc.id)).toHaveLength(0);
  const m = await moves(part.id);
  expect(m.filter((x) => x.kind === 'sale').map((x) => x.qtyMilli)).toEqual([-4000]);
  expect((await item(part.id)).stockMilli).toBe(await ledgerSum(part.id));
  expect((await item(part.id)).stockMilli).toBe(6000);
  expect((await item(svc.id)).stockMilli).toBe(0);
});

test('prices excluding tax: the receipt has a Tax line and the lines add up to the total', async () => {
  await request(app).patch('/api/pos/business').set(P.bearer(G.token)).send({ pricesIncludeTax: false });
  const c = await L.customer(app);
  const res = await sell(app, till, { ...payBody([line(svc, 1)], { customerCode: c.user.serialNumber }), totalFils: 5800 });
  await request(app).patch('/api/pos/business').set(P.bearer(G.token)).send({ pricesIncludeTax: true });
  expect(res.status).toBe(201);
  const r = await prisma.receipt.findFirst({ where: { userId: c.user.id } });
  expect(r.totalAmount).toBe(5.8);
  expect(r.lineItems.at(-1)).toMatchObject({ name: 'Tax', kind: 'tax' });
  expect(r.lineItems.reduce((s, l) => s + l.qty * l.unitPrice, 0)).toBeCloseTo(5.8, 6);
});

test('D4: refunding the service line then the part line moves stock only for the part', async () => {
  const c = await L.customer(app);
  const bill = (await sell(app, till, garageBill(c))).body.bill;
  const stockBefore = (await item(part.id)).stockMilli;
  const movesBefore = (await moves(part.id)).length;
  const r1 = await refund(G, bill, [{ position: 0, qty: 1 }], 5000);
  expect(r1.status).toBe(201);
  expect(r1.body.bill.status).toBe('partly_refunded');
  expect((await item(part.id)).stockMilli).toBe(stockBefore);
  expect(await moves(part.id)).toHaveLength(movesBefore);
  expect((await prisma.receipt.findFirst({ where: { userId: c.user.id } })).refundedAmount).toBe(5);
  expect((await prisma.user.findUnique({ where: { id: c.user.id } })).loyaltyPoints).toBe(48);
  const r2 = await refund(G, bill, [{ position: 1, qty: 4 }], 48000);
  expect(r2.status).toBe(201);
  expect((await moves(part.id)).filter((x) => x.kind === 'refund').map((x) => x.qtyMilli)).toEqual([4000]);
  expect((await item(part.id)).stockMilli).toBe(stockBefore + 4000);
  expect((await item(part.id)).stockMilli).toBe(await ledgerSum(part.id));
  // S85: after the sales and refunds the service still has no stock and no ledger rows
  expect((await item(svc.id)).stockMilli).toBe(0);
  expect(await moves(svc.id)).toHaveLength(0);
});

test('D4: a printed bill (no customer) is claimed into a receipt with both lines', async () => {
  const res = await sell(app, till, payBody([line(svc, 1), line(part, 1)]));
  expect(res.status).toBe(201);
  expect(res.body.bill.claimCode).toBeTruthy();
  const c = await L.customer(app);
  const claim = await request(app).post('/api/user/receipts/claim').set(L.auth(c.token)).send({ code: res.body.bill.claimCode });
  expect(claim.status).toBe(201);
  expect(claim.body.receipt).toMatchObject({ category: 'Services', totalAmount: 17 });
  expect(claim.body.receipt.lineItems.map((l) => l.name)).toEqual(['Tire change labour', 'Tire 205/55']);
});

test('a free service reward: the reward line is -5.000 and the total drops', async () => {
  const c = await L.customer(app);
  await L.givePoints(G.business.id, c.user.id, 100);
  const reward = await L.addReward(app, G, { kind: 'item', pointsCost: 20, itemId: svc.id });
  const open = await sell(app, till, L.openBody({ customer: c, reward, item: svc, credit: 5000 }));
  expect(open.status).toBe(201);
  expect(open.body.bill.lines.at(-1)).toMatchObject({ unitPriceFils: -5000 });
  expect(open.body.bill.totalFils).toBe(0);
  expect((await L.decide(app, c, open.body.bill.id, true)).status).toBe(200);
  const paid = await L.payOpen(app, till, open.body.bill.id, { payment: { method: 'card' }, totalFils: 0 });
  expect(paid.status).toBe(200);
  expect(await moves(svc.id)).toHaveLength(0);
});

test('D4: the dashboard counts the sales, lists the service and the part as top items and never lists the service as low stock', async () => {
  await request(app).patch(`/api/pos/items/${part.id}`).set(P.bearer(G.token)).send({ lowStockQty: 1000 });
  const now = Date.now();
  const bounds = `${new Date(now - 3600_000).toISOString()},${new Date(now + 3600_000).toISOString()}`;
  const res = await request(app).get('/api/pos/dashboard').set(P.bearer(G.token)).query({ bounds });
  expect(res.status).toBe(200);
  expect(res.body.sales.bills).toBeGreaterThan(0);
  const top = res.body.topItems.map((i) => i.itemId);
  expect(top).toEqual(expect.arrayContaining([svc.id, part.id]));
  expect(JSON.stringify(res.body.lowStock)).toContain(part.id);
  expect(JSON.stringify(res.body.lowStock)).not.toContain(svc.id);
});

test('isolation: another business cannot read the service or bill it', async () => {
  const other = await P.ownerReady(app);
  await approve(other.business.id);
  const otherTill = await P.addCashier(app, other, 'iso1');
  expect((await request(app).get(`/api/pos/items/${svc.id}`).set(P.bearer(other.token))).status).toBe(404);
  const res = await sell(app, otherTill, payBody([line(svc, 1)]));
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
});
