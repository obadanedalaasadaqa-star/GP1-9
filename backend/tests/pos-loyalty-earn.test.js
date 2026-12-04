// Phase 18: earning business points on pay and claim (D1, D7), S50, S52.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup, createTestStore } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, snapshot } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(120_000);
let app, A, B, cust;
const lookup = (who, c) => request(app).post('/api/pos/customers/lookup').set(P.bearer(who.token)).send({ code: c.user.serialNumber });

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  A = await L.shop(app);
  B = await L.shop(app);
  cust = await L.customer(app);
});
afterAll(async () => { await P.cleanupPos(); await cleanup(); });

test('a paid bill with a customer earns floor(total / step) * N once; global points keep their rule', async () => {
  await request(app).patch('/api/pos/business').set(P.bearer(A.biz.token)).send({ loyaltyEarnPoints: 2, loyaltyEarnPerJd: 1 });
  const res = await sell(app, A.till, payBody([line(A.item, 1)], { customerCode: cust.user.serialNumber }));
  expect(res.status).toBe(201);
  expect(res.body.bill.loyaltyEarned).toBe(16);
  const b = await L.balanceOf(A.bid, cust.user.id);
  expect(b).toMatchObject({ balance: 16, ledger: 16, entries: 1 });
  expect((await prisma.user.findUnique({ where: { id: cust.user.id } })).loyaltyPoints).toBe(8);
  expect((await lookup(A.till, cust)).body.customer.points).toBe(16);
});

test('S52: lookup shows this business only, never the global total', async () => {
  await prisma.user.update({ where: { id: cust.user.id }, data: { loyaltyPoints: 500 } });
  await L.givePoints(B.bid, cust.user.id, 300);
  expect((await lookup(A.till, cust)).body.customer.points).toBe(16);
  expect((await lookup(B.till, cust)).body.customer.points).toBe(300);
});

test('rate 0 gives no entry and no account', async () => {
  const c2 = await L.customer(app);
  await request(app).patch('/api/pos/business').set(P.bearer(A.biz.token)).send({ loyaltyEarnPoints: 0 });
  const res = await sell(app, A.till, payBody([line(A.item, 1)], { customerCode: c2.user.serialNumber }));
  expect(res.status).toBe(201);
  expect((await L.balanceOf(A.bid, c2.user.id))).toMatchObject({ balance: null, entries: 0 });
  await request(app).patch('/api/pos/business').set(P.bearer(A.biz.token)).send({ loyaltyEarnPoints: 1 });
});

test('S50: an account near the int limit refuses with points_full and writes nothing', async () => {
  const c3 = await L.customer(app);
  await L.givePoints(A.bid, c3.user.id, 1);
  await prisma.$executeRaw`UPDATE nexus_loyalty_accounts SET balance = 2147483000 WHERE "userId" = ${c3.user.id}`;
  await prisma.$executeRaw`UPDATE nexus_catalog_items SET "priceFils" = 100000000 WHERE id = ${A.item.id}`;
  const before = await snapshot(A.bid, { userId: c3.user.id, itemIds: [A.item.id] });
  const it = { ...A.item, priceFils: 100000000 };
  const res = await sell(app, A.till, payBody([line(it, 1)], { customerCode: c3.user.serialNumber }));
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('points_full');
  expect(await snapshot(A.bid, { userId: c3.user.id, itemIds: [A.item.id] })).toEqual(before);
  expect((await L.balanceOf(A.bid, c3.user.id)).balance).toBe(2147483000);
  await prisma.$executeRaw`UPDATE nexus_catalog_items SET "priceFils" = 8000 WHERE id = ${A.item.id}`;
});

test('a claimed customer-less bill earns the bill\'s points for the claimer, once', async () => {
  const claimer = await L.customer(app);
  const res = await sell(app, A.till, payBody([line(A.item, 1)]));
  expect(res.body.bill.loyaltyEarned).toBe(8);
  const code = res.body.bill.claimCode;
  const claim = await request(app).post('/api/user/receipts/claim').set(L.auth(claimer.token)).send({ code });
  expect(claim.status).toBe(201);
  expect(await L.balanceOf(A.bid, claimer.user.id)).toMatchObject({ balance: 8, ledger: 8, entries: 1 });
  const again = await request(app).post('/api/user/receipts/claim').set(L.auth(claimer.token)).send({ code });
  expect(again.status).toBe(409);
  expect((await L.balanceOf(A.bid, claimer.user.id)).balance).toBe(8);
});

test('the store API receipt earns no business points', async () => {
  const c4 = await L.customer(app);
  const store = await createTestStore('Food');
  const r = await request(app).post('/api/store/receipts').set('X-Store-Key', store.key)
    .send({ customerSerial: c4.user.serialNumber, items: [{ name: 'x', qty: 1, unitPrice: 2 }], totalAmount: 2 });
  expect(r.status).toBe(201);
  expect((await L.balanceOf(A.bid, c4.user.id)).entries).toBe(0);
  expect(await prisma.loyaltyAccount.count({ where: { userId: c4.user.id } })).toBe(0);
});
