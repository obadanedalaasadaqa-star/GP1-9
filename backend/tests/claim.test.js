// Phase 17: POST /api/user/receipts/claim (D10) and S38, S39, S40, S46.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const http = require('http');
const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { claimCodeFor, hashClaimCode } = require('../src/lib/claimCode');
const billQueries = require('../src/lib/billQueries');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { registerUser, cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock, approve } = require('./posBillHelpers');

jest.setTimeout(180_000);
let app, server, url, biz, till, item;
const sockets = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const claim = (a, user, code, extra = {}) => request(a).post('/api/user/receipts/claim').set(auth(user.token)).send({ code, ...extra });
const FORBIDDEN = ['customerId', 'claimCodeHash', 'email', 'serialNumber', 'staffId', 'businessId', 'clientId'];
const newBill = async (o = {}) => (await sell(app, till, payBody([line(item, o.qty ?? 1)]))).body.bill;

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  server = http.createServer(app);
  initRealtime(server);
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}`;
  biz = await P.ownerReady(app, { specialty: 'Bakery' });
  await approve(biz.business.id);
  till = await P.addCashier(app, biz, 'claim1');
  item = await P.addItem(app, biz, { name: 'Bread', priceFils: 2500 });
  await restock(app, biz, item, 500);
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await closeRealtime();
  await new Promise((r) => server.close(r));
  await P.cleanupPos();
  await cleanup();
});
afterEach(() => prisma.business.update({ where: { id: biz.business.id }, data: { status: 'active' } }));

test('claim: the receipt and its points go to the claimer, the bill is linked, the date is the sale date; the code is not logged', async () => {
  const bill = await newBill({ qty: 2 });
  const user = await registerUser(app);
  const logs = [];
  const spies = ['log', 'error', 'warn', 'info'].map((m) => jest.spyOn(console, m).mockImplementation((...a) => logs.push(a)));
  const res = await claim(app, user, bill.claimCode.toLowerCase());
  await budgetChecksIdle();
  spies.forEach((s) => s.mockRestore());
  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({ pointsEarned: 5, loyaltyPoints: 5 });
  expect(res.body.receipt).toMatchObject({
    storeName: 'Test Mart', storeSpecialty: 'Bakery', category: 'Supermarket', totalAmount: 5, items: ['Bread x2'],
    lineItems: [{ name: 'Bread', qty: 2, unitPrice: 2.5 }],
  });
  const row = await prisma.bill.findUnique({ where: { id: bill.id } });
  expect(row).toMatchObject({ customerId: user.user.id, receiptId: res.body.receipt.id });
  expect(row.claimedAt).not.toBeNull();
  const receipt = await prisma.receipt.findUnique({ where: { id: res.body.receipt.id } });
  expect(receipt.createdAt.getTime()).toBe(row.createdAt.getTime());
  expect((await prisma.user.findUnique({ where: { id: user.user.id } })).loyaltyPoints).toBe(5);
  // S39: the claim reply's own forbidden keys
  const keys = P.allKeys(res.body);
  for (const k of FORBIDDEN) expect(keys.has(k)).toBe(false);
  // S40: neither the code nor its hash was logged
  const logged = JSON.stringify(logs);
  expect(logged).not.toContain(bill.claimCode);
  expect(logged).not.toContain(hashClaimCode(bill.claimCode));
  // The bill detail now says claimed, without saying by whom
  const detail = (await request(app).get(`/api/pos/bills/${bill.id}`).set(P.bearer(biz.token))).body.bill;
  expect(detail).toMatchObject({ claimed: true, customer: null, claimCode: null, receiptSent: false });
  // Extra 1: the claimant's own reply has the store points; the till's bill detail has none (S121)
  expect(res.body.receipt.storePoints).toEqual({ earned: 5, spent: 0, refunded: 0, balance: 5 });
  for (const k of ['storePoints', 'storeBalance', 'balance']) expect(P.allKeys(detail).has(k)).toBe(false);
});

test('a second claim is 409, an unknown code 404, a bad format 400', async () => {
  const bill = await newBill();
  const a = await registerUser(app);
  const b = await registerUser(app);
  expect((await claim(app, a, bill.claimCode)).status).toBe(201);
  const again = await claim(app, b, bill.claimCode);
  expect(again.status).toBe(409);
  expect(again.body.error).toBe('This receipt has already been claimed.');
  expect((await claim(app, b, claimCodeFor(require('crypto').randomUUID()))).status).toBe(404);
  expect((await claim(app, b, 'hello')).status).toBe(400);
  expect((await claim(app, b, undefined)).status).toBe(400);
  expect((await request(app).post('/api/user/receipts/claim').send({ code: bill.claimCode })).status).toBe(401);
});

test('a suspended business is 403, an expired code (31 days) is 404, and nothing is written for either', async () => {
  const bill = await newBill();
  const expired = await newBill();
  const user = await registerUser(app);
  await prisma.business.update({ where: { id: biz.business.id }, data: { status: 'suspended' } });
  const s = await claim(app, user, bill.claimCode);
  expect(s.status).toBe(403);
  await prisma.business.update({ where: { id: biz.business.id }, data: { status: 'active' } });
  await prisma.$executeRaw`UPDATE nexus_bills SET "createdAt" = NOW() - interval '31 days' WHERE id = ${expired.id}`;
  const refused = await claim(app, user, expired.claimCode);
  expect(refused.status).toBe(404);
  expect(JSON.stringify(refused.body)).not.toContain('storePoints'); // S120
  expect(JSON.stringify(s.body)).not.toContain('storePoints');
  expect(await prisma.receipt.count({ where: { userId: user.user.id } })).toBe(0);
  expect((await prisma.user.findUnique({ where: { id: user.user.id } })).loyaltyPoints).toBe(0);
  // and the first one still works once the business is active
  expect((await claim(app, user, bill.claimCode)).status).toBe(201);
});

test('two parallel claims: one 201 and one 409, one receipt', async () => {
  const bill = await newBill();
  const [a, b] = [await registerUser(app), await registerUser(app)];
  const res = await Promise.all([claim(app, a, bill.claimCode), claim(app, b, bill.claimCode)]);
  expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(await prisma.receipt.count({ where: { userId: { in: [a.user.id, b.user.id] } } })).toBe(1);
});

test('after the claimer\'s account is deleted the code still gives 409 (claimedAt)', async () => {
  const bill = await newBill();
  const gone = await registerUser(app);
  expect((await claim(app, gone, bill.claimCode)).status).toBe(201);
  await prisma.user.delete({ where: { id: gone.user.id } });
  const row = await prisma.bill.findUnique({ where: { id: bill.id } });
  expect(row.customerId).toBeNull();
  expect(row.receiptId).toBeNull();
  expect(row.claimedAt).not.toBeNull();
  const next = await registerUser(app);
  expect((await claim(app, next, bill.claimCode)).status).toBe(409);
});

test('receipt:new reaches the claimer\'s socket', async () => {
  const bill = await newBill();
  const user = await registerUser(app);
  const socket = connectClient(url, { auth: { token: user.token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(socket);
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  const got = new Promise((resolve) => socket.once('receipt:new', resolve));
  const res = await claim(app, user, bill.claimCode);
  let timer;
  const e = await Promise.race([got, new Promise((r) => { timer = setTimeout(r, 5000, null); })]);
  clearTimeout(timer);
  expect(e.receipt.id).toBe(res.body.receipt.id);
  expect(e.pointsEarned).toBe(2);
});

test('S38: extra createdAt, totalFils or userId in the body are ignored', async () => {
  const bill = await newBill();
  const user = await registerUser(app);
  const other = await registerUser(app);
  const res = await claim(app, user, bill.claimCode, { createdAt: '2020-01-01T00:00:00Z', totalFils: 99_000_000, totalAmount: 99999, userId: other.user.id });
  expect(res.status).toBe(201);
  expect(res.body.receipt.totalAmount).toBe(2.5);
  expect(new Date(res.body.receipt.createdAt).getFullYear()).toBeGreaterThan(2025);
  expect(await prisma.receipt.count({ where: { userId: other.user.id } })).toBe(0);
});

describe('S38: the statement itself re-checks every rule under the lock', () => {
  const run = (user, bill, over = {}) => billQueries.claim({
    hash: hashClaimCode(bill.claimCode), userId: user.user.id, windowDays: 30,
    receipt: { store: { id: 'x', name: 'Mart', category: 'Food', specialty: null }, totalAmount: 2.5, itemStrings: ['A'], lineItems: [{ name: 'A', qty: 1, unitPrice: 2.5 }] },
    ...over,
  });
  const untouched = async (user, bill) => {
    expect(await prisma.receipt.count({ where: { userId: user.user.id } })).toBe(0);
    expect((await prisma.user.findUnique({ where: { id: user.user.id } })).loyaltyPoints).toBe(0);
    const row = await prisma.bill.findUnique({ where: { id: bill.id } });
    expect([row.customerId, row.receiptId, row.claimedAt]).toEqual([null, null, null]);
  };

  test.each([
    ['the business suspended after the read', (bill) => prisma.business.update({ where: { id: biz.business.id }, data: { status: 'suspended' } })],
    ['a raw status change after the read', (bill) => prisma.bill.update({ where: { id: bill.id }, data: { status: 'cancelled', paymentMethod: null } })],
    ['the window passed', (bill) => prisma.$executeRaw`UPDATE nexus_bills SET "createdAt" = NOW() - interval '40 days' WHERE id = ${bill.id}`],
  ])('%s: found is false and nothing is written', async (_n, change) => {
    const bill = await newBill();
    const user = await registerUser(app);
    await change(bill);
    const [row] = await run(user, bill);
    expect(row.found).toBe(false);
    expect(row.id ?? null).toBeNull();
    await untouched(user, bill);
  });
});

test('S38: claimIp counts every request: request 3 is a 429 even though every one was a 404', async () => {
  const limited = createApp({ rateLimit: { claimIp: { limit: 2 } }, testRoutes: true });
  const user = await registerUser(limited);
  const unknown = claimCodeFor('00000000-0000-0000-0000-000000000000');
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await claim(limited, user, unknown)).status);
  expect(statuses).toEqual([404, 404, 429]);
});

test('S46: a claimer near the points ceiling gets 409 points_full and nothing is written', async () => {
  const big = await P.addItem(app, biz, { priceFils: 1_000_000 });
  await restock(app, biz, big, 3);
  const bill = (await sell(app, till, payBody([line(big, 1)]))).body.bill;
  const user = await registerUser(app);
  await prisma.user.update({ where: { id: user.user.id }, data: { loyaltyPoints: 2_147_483_000 } });
  const res = await claim(app, user, bill.claimCode);
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('points_full');
  expect(await prisma.receipt.count({ where: { userId: user.user.id } })).toBe(0);
  expect((await prisma.bill.findUnique({ where: { id: bill.id } })).claimedAt).toBeNull();
  expect((await prisma.user.findUnique({ where: { id: user.user.id } })).loyaltyPoints).toBe(2_147_483_000);
});

test('Arabic error texts with Accept-Language: ar', async () => {
  const user = await registerUser(app);
  const bad = await request(app).post('/api/user/receipts/claim').set(auth(user.token)).set('Accept-Language', 'ar').send({ code: 'x' });
  expect(bad.status).toBe(400);
  expect(bad.body.error).toBe('يلزم إدخال الرمز المطبوع على الإيصال.');
  const unknown = await request(app).post('/api/user/receipts/claim').set(auth(user.token)).set('Accept-Language', 'ar')
    .send({ code: claimCodeFor('11111111-1111-1111-1111-111111111111') });
  expect(unknown.body.error).toBe('هذا الرمز لا يطابق أي إيصال.');
});
