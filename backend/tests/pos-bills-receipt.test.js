// Phase 17: a paid bill with a customer becomes a live Nexus receipt (D8), plus S34, S36, S39, S40, S46.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const http = require('http');
const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { sentReceipts } = require('./mailerMock');
const { registerUser, verifyUser, cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock, approve, snapshot } = require('./posBillHelpers');

jest.setTimeout(180_000);
let app, server, url, biz, till, item;
const sockets = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const NO_POINTS = ['storePoints', 'storeBalance', 'balance'];
const FORBIDDEN = ['customerId', 'email', 'serialNumber', 'customerCode', 'claimCodeHash', 'storeId', 'password', 'tokenVersion', 'loyaltyPoints'];

async function listen(token) {
  const socket = connectClient(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(socket);
  const events = [];
  socket.on('receipt:new', (e) => events.push({ type: 'receipt', e }));
  socket.on('budget:alert', (e) => events.push({ type: 'alert', e }));
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  return events;
}
const lookup = (a, who, code) => request(a).post('/api/pos/customers/lookup').set(P.bearer(who.token)).send({ code });

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  server = http.createServer(app);
  initRealtime(server);
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}`;
  biz = await P.ownerReady(app, { specialty: 'Pet shop' });
  await approve(biz.business.id);
  till = await P.addCashier(app, biz, 'rcpt1');
  item = await P.addItem(app, biz, { name: 'Dog food', priceFils: 8000 });
  await restock(app, biz, item, 100);
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await closeRealtime();
  await new Promise((r) => server.close(r));
  await P.cleanupPos();
  await cleanup();
});

test('a paid bill with a customer: one receipt with name, category, specialty, date and points, live push, budget alert, no secrets, no serial in the logs', async () => {
  const customer = await registerUser(app);
  await verifyUser(customer.user.id);
  await request(app).put('/api/budgets').set(auth(customer.token)).send({ category: 'Supermarket', limit: 10 });
  const events = await listen(customer.token);
  const logs = [];
  const spies = ['log', 'error', 'warn', 'info'].map((m) => jest.spyOn(console, m).mockImplementation((...a) => logs.push(a)));

  const body = payBody([line(item, 1)], { customerCode: `NEXUS:${customer.user.serialNumber}:${customer.user.id}` });
  const res = await sell(app, till, body);
  await budgetChecksIdle();
  await sleep(300);
  spies.forEach((s) => s.mockRestore());

  expect(res.status).toBe(201);
  expect(res.body.bill).toMatchObject({
    receiptSent: true, customer: { firstName: customer.user.firstName }, pointsEarned: 8, claimCode: null, totalFils: 8000,
  });
  const receipts = await prisma.receipt.findMany({ where: { userId: customer.user.id } });
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({
    storeName: 'Test Mart', category: 'Supermarket', storeSpecialty: 'Pet shop', totalAmount: 8, pointsEarned: 8, source: 'store',
  });
  expect(receipts[0].items).toEqual(['Dog food']);
  expect(receipts[0].lineItems).toEqual([{ name: 'Dog food', qty: 1, unitPrice: 8 }]);
  const bill = await prisma.bill.findUnique({ where: { id: res.body.bill.id } });
  expect(bill).toMatchObject({ customerId: customer.user.id, receiptId: receipts[0].id, claimCodeHash: null });
  expect(Math.abs(receipts[0].createdAt - bill.createdAt)).toBeLessThan(2000);
  expect((await prisma.user.findUnique({ where: { id: customer.user.id } })).loyaltyPoints).toBe(8);

  const live = events.filter((x) => x.type === 'receipt');
  expect(live).toHaveLength(1);
  expect(live[0].e).toMatchObject({ pointsEarned: 8, loyaltyPoints: 8 });
  expect(live[0].e.receipt).toMatchObject({ id: receipts[0].id, storeSpecialty: 'Pet shop', storeName: 'Test Mart' });
  expect(events.filter((x) => x.type === 'alert').map((x) => x.e.level)).toEqual([80]); // 8 of 10 JD

  // GET /api/user/receipts carries the specialty
  const mine = await request(app).get('/api/user/receipts').set(auth(customer.token));
  expect(mine.body[0].storeSpecialty).toBe('Pet shop');

  // S40: nothing logged holds the serial, the raw scan text or the first name
  const logged = JSON.stringify(logs);
  expect(logged).not.toContain(customer.user.serialNumber);
  expect(logged).not.toContain('NEXUS:');
  expect(logged).not.toContain(`"${customer.user.firstName}"`);
  expect(logged).not.toContain(customer.email);

  // S39: no forbidden key at any depth in the pay, replay and list replies
  const replay = await sell(app, till, body);
  expect(replay.status).toBe(200);
  const list = await request(app).get('/api/pos/bills').set(P.bearer(till.token));
  for (const r of [res, replay, list]) {
    const keys = P.allKeys(r.body);
    for (const k of [...FORBIDDEN, ...NO_POINTS]) expect(keys.has(k)).toBe(false);
  }
});

test('S120: receipt:new carries the balance after the sale (equal to the account row) to that customer only', async () => {
  const a = await registerUser(app);
  const other = await registerUser(app);
  await verifyUser(a.user.id);
  const mine = await listen(a.token);
  const theirs = await listen(other.token);
  const pay = () => sell(app, till, payBody([line(item, 1)], { customerCode: a.user.serialNumber }));
  expect((await pay()).status).toBe(201);
  expect((await pay()).status).toBe(201);
  await budgetChecksIdle();
  await sleep(300);
  const live = mine.filter((x) => x.type === 'receipt');
  expect(live).toHaveLength(2);
  expect(live[0].e.receipt.storePoints).toEqual({ earned: 8, spent: 0, refunded: 0, balance: 8 });
  const [acct] = await prisma.$queryRaw`SELECT balance FROM nexus_loyalty_accounts WHERE "userId" = ${a.user.id}`;
  expect(live[1].e.receipt.storePoints).toEqual({ earned: 8, spent: 0, refunded: 0, balance: acct.balance });
  expect(acct.balance).toBe(16);
  expect(theirs).toHaveLength(0);
});

test('emailCopy: true with a verified customer sends one receipt email; the default sends none; an unverified customer none', async () => {
  const verified = await registerUser(app);
  await verifyUser(verified.user.id);
  const unverified = await registerUser(app);
  const before = sentReceipts.length;
  expect((await sell(app, till, payBody([line(item, 1)], { customerCode: verified.user.serialNumber }))).status).toBe(201);
  await budgetChecksIdle(); await sleep(100);
  expect(sentReceipts.length).toBe(before);
  expect((await sell(app, till, payBody([line(item, 1)], { customerCode: verified.user.serialNumber, emailCopy: true }))).status).toBe(201);
  expect((await sell(app, till, payBody([line(item, 1)], { customerCode: unverified.user.serialNumber, emailCopy: true }))).status).toBe(201);
  await budgetChecksIdle(); await sleep(200);
  expect(sentReceipts.length).toBe(before + 1);
  expect(sentReceipts.at(-1).to).toBe(verified.email);
});

test('prices excluding tax: the receipt has a qty-1 Tax line with kind "tax" and the total adds up (Q7)', async () => {
  const b = await P.ownerReady(app);
  await approve(b.business.id);
  await request(app).patch('/api/pos/business').set(P.bearer(b.token)).send({ pricesIncludeTax: false });
  const it = await P.addItem(app, b, { priceFils: 10000 });
  await restock(app, b, it, 5);
  const customer = await registerUser(app);
  const res = await sell(app, b, { ...payBody([line(it, 1)], { customerCode: customer.user.serialNumber }), totalFils: 11600 });
  expect(res.status).toBe(201);
  expect(res.body.bill).toMatchObject({ subtotalFils: 10000, taxFils: 1600, totalFils: 11600, pricesIncludeTax: false });
  const r = await prisma.receipt.findFirst({ where: { userId: customer.user.id } });
  expect(r.totalAmount).toBe(11.6);
  expect(r.lineItems.at(-1)).toEqual({ name: 'Tax', qty: 1, unitPrice: 1.6, kind: 'tax' });
  expect(r.lineItems.reduce((s, l) => s + l.qty * l.unitPrice, 0)).toBeCloseTo(11.6, 6);
  expect(r.items.at(-1)).toBe('Tax');
  expect(r.pointsEarned).toBe(11);
});

test('an unknown customer serial is 404 customer_not_found and nothing is written', async () => {
  const before = await snapshot(biz.business.id, { itemIds: [item.id] });
  const res = await sell(app, till, payBody([line(item, 1)], { customerCode: 'NXS-00000-00000' }));
  expect(res.status).toBe(404);
  expect(res.body.code).toBe('customer_not_found');
  expect(await snapshot(biz.business.id, { itemIds: [item.id] })).toEqual(before);
});

test('lookup returns only the first name; a bad serial is 400; an unknown one 404', async () => {
  const customer = await registerUser(app);
  const ok = await lookup(app, till, customer.user.serialNumber);
  expect(ok.status).toBe(200);
  expect(ok.body).toEqual({ customer: { firstName: customer.user.firstName, points: 0 } });
  expect((await lookup(app, till, 'nope')).status).toBe(400);
  expect((await lookup(app, till, 'NXS-00000-00000')).status).toBe(404);
});

test('S36: only the serial matters; the <id> in NEXUS:<serial>:<id> is thrown away', async () => {
  const a = await registerUser(app);
  const b = await registerUser(app);
  const attach = await sell(app, till, payBody([line(item, 1)], { customerCode: `NEXUS:${a.user.serialNumber}:${b.user.id}` }));
  expect(attach.status).toBe(201);
  expect(attach.body.bill.customer.firstName).toBe(a.user.firstName);
  expect(await prisma.receipt.count({ where: { userId: a.user.id } })).toBe(1);
  expect(await prisma.receipt.count({ where: { userId: b.user.id } })).toBe(0);
  expect((await lookup(app, till, `NEXUS:NXS-00000-00000:${b.user.id}`)).status).toBe(404);
});

test('S36: a pending business gets byte-identical 403 bodies for a real and an unknown serial, on lookup and on pay', async () => {
  const pending = await P.ownerReady(app);
  const it = await P.addItem(app, pending, { priceFils: 500 });
  await restock(app, pending, it, 5);
  const real = await registerUser(app);
  const bodies = [];
  for (const serial of [real.user.serialNumber, 'NXS-00000-00000']) {
    const l = await lookup(app, pending, serial);
    expect(l.status).toBe(403);
    expect(l.body.code).toBe('not_active');
    bodies.push(l.text);
    const p = await sell(app, pending, payBody([line(it, 1)], { customerCode: serial }));
    expect(p.status).toBe(403);
    bodies.push(p.text);
  }
  expect(new Set(bodies).size).toBe(1);
});

test('S34: with posEmailCopy at 1 the 2nd email-copy bill is 429 and sends one mail; a bill without a copy still pays', async () => {
  const limited = createApp({ rateLimit: { posEmailCopy: { limit: 1 } }, testRoutes: true });
  const b = await P.ownerReady(limited);
  await approve(b.business.id);
  const it = await P.addItem(limited, b, { priceFils: 500 });
  await restock(limited, b, it, 10);
  const customer = await registerUser(limited);
  await verifyUser(customer.user.id);
  const before = sentReceipts.length;
  const first = await sell(limited, b, payBody([line(it, 1)], { customerCode: customer.user.serialNumber, emailCopy: true }));
  expect(first.status).toBe(201);
  const second = await sell(limited, b, payBody([line(it, 1)], { customerCode: customer.user.serialNumber, emailCopy: true }));
  expect(second.status).toBe(429);
  expect(second.body.error).toMatch(/Too many email copies today/);
  const third = await sell(limited, b, payBody([line(it, 1)], { customerCode: customer.user.serialNumber }));
  expect(third.status).toBe(201);
  await budgetChecksIdle(); await sleep(200);
  expect(sentReceipts.length).toBe(before + 1);
});

test('S46: a customer at 2,147,483,000 points and a 1,000 JD bill: 409 points_full, nothing written, points unchanged', async () => {
  const big = await P.addItem(app, biz, { priceFils: 1_000_000 });
  await restock(app, biz, big, 5);
  const customer = await registerUser(app);
  await prisma.user.update({ where: { id: customer.user.id }, data: { loyaltyPoints: 2_147_483_000 } });
  const before = await snapshot(biz.business.id, { itemIds: [big.id], userId: customer.user.id });
  const res = await sell(app, till, payBody([line(big, 1)], { customerCode: customer.user.serialNumber }));
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('points_full');
  expect(await snapshot(biz.business.id, { itemIds: [big.id], userId: customer.user.id })).toEqual(before);
  expect(before.points).toBe(2_147_483_000);
});

test('S39: the prices_changed item rows carry none of the forbidden keys', async () => {
  const it = await P.addItem(app, biz, { priceFils: 700 });
  await restock(app, biz, it, 3);
  await request(app).patch(`/api/pos/items/${it.id}`).set(P.bearer(biz.token)).send({ priceFils: 800 });
  const res = await sell(app, till, payBody([line(it, 1, { unitPriceFils: 700 })]));
  expect(res.body.code).toBe('prices_changed');
  const keys = P.allKeys(res.body);
  for (const k of FORBIDDEN) expect(keys.has(k)).toBe(false);
});
