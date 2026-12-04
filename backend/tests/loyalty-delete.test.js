// Phase 18: S58, deleting a business or a user with loyalty rows works and cleans up.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(120_000);
let app;
beforeAll(() => { app = createApp({ rateLimit: false, testRoutes: true }); });
afterAll(async () => { await P.cleanupPos(); await cleanup(); });

const count = async (table, col, v) => (await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${table} WHERE "${col}" = $1`, v))[0].n;

test('the ledger refuses UPDATE (append-only)', async () => {
  const S = await L.shop(app);
  const c = await L.customer(app);
  await L.givePoints(S.bid, c.user.id, 5);
  await expect(prisma.$executeRaw`UPDATE nexus_loyalty_entries SET points = 9 WHERE "userId" = ${c.user.id}`).rejects.toThrow();
});

test('deleting a business with rewards, accounts, earn and redeem entries and an open bill succeeds', async () => {
  const S = await L.shop(app);
  const c = await L.customer(app);
  await L.givePoints(S.bid, c.user.id, 50);
  const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
  const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
  await L.decide(app, c, o.body.bill.id, true);
  await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: 7000 });
  await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
  await prisma.business.delete({ where: { id: S.bid } });
  for (const t of ['nexus_rewards', 'nexus_loyalty_accounts', 'nexus_loyalty_entries', 'nexus_bills']) {
    expect(await count(t, 'businessId', S.bid)).toBe(0);
  }
});

test('deleting a user with accounts at two businesses succeeds; bills stay with customerId NULL', async () => {
  const A = await L.shop(app);
  const B = await L.shop(app);
  const c = await L.customer(app);
  for (const S of [A, B]) {
    await sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber }));
  }
  expect(await prisma.loyaltyAccount.count({ where: { userId: c.user.id } })).toBe(2);
  await prisma.user.delete({ where: { id: c.user.id } });
  expect(await prisma.loyaltyAccount.count({ where: { userId: c.user.id } })).toBe(0);
  expect(await prisma.loyaltyEntry.count({ where: { userId: c.user.id } })).toBe(0);
  const bills = await prisma.bill.findMany({ where: { businessId: { in: [A.bid, B.bid] } } });
  expect(bills).toHaveLength(2);
  expect(bills.every((b) => b.customerId === null)).toBe(true);
});

test('S68: deleting a business with refunds, refund lines, refund movements and refund entries succeeds and removes them', async () => {
  const S = await L.shop(app);
  const c = await L.customer(app);
  const res = await sell(app, S.till, payBody([line(S.item, 2)], { customerCode: c.user.serialNumber }));
  const r = await request(app).post(`/api/pos/bills/${res.body.bill.id}/refund`).set(P.bearer(S.biz.token))
    .send({ clientId: require('crypto').randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 8000 });
  expect(r.status).toBe(201);
  expect(await count('nexus_bill_refunds', 'businessId', S.bid)).toBe(1);
  expect(await count('nexus_bill_refund_lines', 'businessId', S.bid)).toBe(1);
  expect(await prisma.loyaltyEntry.count({ where: { businessId: S.bid, kind: 'refund' } })).toBe(1);
  await prisma.business.delete({ where: { id: S.bid } });
  for (const t of ['nexus_bill_refunds', 'nexus_bill_refund_lines', 'nexus_stock_movements', 'nexus_loyalty_entries', 'nexus_bills']) {
    expect(await count(t, 'businessId', S.bid)).toBe(0);
  }
});

test('nexus_bill_refunds refuses UPDATE (append-only)', async () => {
  const S = await L.shop(app);
  const res = await sell(app, S.till, payBody([line(S.item, 1)]));
  await request(app).post(`/api/pos/bills/${res.body.bill.id}/refund`).set(P.bearer(S.biz.token))
    .send({ clientId: require('crypto').randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 8000 });
  await expect(prisma.$executeRaw`UPDATE nexus_bill_refunds SET "amountFils" = 1 WHERE "businessId" = ${S.bid}`).rejects.toThrow();
});
