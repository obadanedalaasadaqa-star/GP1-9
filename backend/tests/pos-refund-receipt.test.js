// Phase 19: the customer's receipt, spending, budgets, report and AI facts are net of refunds (D4).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const spendingQueries = require('../src/lib/spendingQueries');
const { runTool } = require('../src/lib/aiTools');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(120_000);
let app, S, c, bill;
const refund = (lines, totalFils) => request(app).post(`/api/pos/bills/${bill.id}/refund`)
  .set(P.bearer(S.biz.token)).send({ clientId: require('crypto').randomUUID(), lines, totalFils });
const stats = async () => {
  const now = Date.now();
  const bounds = [new Date(now - 3600_000).toISOString(), new Date(now + 3600_000).toISOString()].join(',');
  return (await request(app).get('/api/user/stats').set(L.auth(c.token)).query({ bounds })).body.periods[0];
};

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  S = await L.shop(app);
  c = await L.customer(app);
  await request(app).put('/api/budgets').set(L.auth(c.token)).send({ category: 'Supermarket', limit: 100 });
  const res = await sell(app, S.till, payBody([line(S.item, 3)], { customerCode: c.user.serialNumber }));
  bill = res.body.bill;
});
afterAll(async () => {
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

test('before a refund the receipt shows the full total and refundedAmount 0', async () => {
  const list = await request(app).get('/api/user/receipts').set(L.auth(c.token));
  expect(list.body[0]).toMatchObject({ totalAmount: 24, refundedAmount: 0 });
  expect((await stats()).total).toBe(24);
});

test('after a partial refund the receipt, Trends, budgets, the report and the AI facts use the net', async () => {
  expect((await refund([{ position: 0, qty: 1 }], 8000)).status).toBe(201);
  const list = await request(app).get('/api/user/receipts').set(L.auth(c.token));
  expect(list.body[0]).toMatchObject({ totalAmount: 24, refundedAmount: 8 });
  expect((await stats()).total).toBe(16);
  const budgets = await request(app).get('/api/budgets').set(L.auth(c.token));
  expect(budgets.body.budgets?.[0]?.spent ?? budgets.body[0]?.spent).toBe(16);
  const now = Date.now();
  const rows = await spendingQueries.queryReceipts(c.user.id, new Date(now - 3600_000), new Date(now + 3600_000), {});
  expect(rows[0].refundedAmount).toBe(8);
  const fakeQ = { queryReceipts: () => Promise.resolve(rows), queryRange: () => Promise.resolve({}) };
  const day = new Date().toISOString().slice(0, 10);
  const out = await runTool('list_receipts', { from: day, to: day }, { userId: c.user.id, tz: 0, queries: fakeQ });
  expect(out.receipts[0]).toMatchObject({ total: '16.00', refunded: '8.00' });
});

test('a receipt with no refund gives the same AI facts as before (no refunded key)', async () => {
  const sale = await sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber }));
  const rec = await prisma.receipt.findFirst({ where: { userId: c.user.id }, orderBy: { createdAt: 'desc' } });
  expect(rec.refundedAmount).toBe(0);
  expect(sale.status).toBe(201);
  const day = new Date().toISOString().slice(0, 10);
  const out = await runTool('list_receipts', { from: day, to: day }, { userId: c.user.id, tz: 0, queries: { queryReceipts: () => Promise.resolve([rec]) } });
  expect(out.receipts[0]).not.toHaveProperty('refunded');
  expect(out.receipts[0].total).toBe('8.00');
});
