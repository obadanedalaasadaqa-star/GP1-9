// Phase 19: refunds and points (D3), the claim race (S62), the socket (S66) and the points overflow (S72).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const http = require('http');
const crypto = require('crypto');
const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const refundQueries = require('../src/lib/refundQueries');
const { pointsBack, nexusPointsBack } = require('../src/lib/posRefund');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(180_000);
let app, server, url, S;
const sockets = [];
const uuid = () => crypto.randomUUID();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const refund = (id, lines, totalFils, clientId = uuid()) => request(app).post(`/api/pos/bills/${id}/refund`)
  .set(P.bearer(S.biz.token)).send({ clientId, lines, totalFils });
const globalPoints = async (c) => (await prisma.user.findUnique({ where: { id: c.user.id } })).loyaltyPoints;
// A card bill of [qty] x 8 JD paid by customer [c]. Returns the bill.
async function bought(c, qty = 3) {
  const res = await sell(app, S.till, payBody([line(S.item, qty)], { customerCode: c.user.serialNumber }));
  if (res.status !== 201) throw new Error(`sell failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.bill;
}
async function listen(token) {
  const socket = connectClient(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(socket);
  const events = [];
  socket.on('receipt:refunded', (e) => events.push(e));
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  return events;
}

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  server = http.createServer(app);
  initRealtime(server);
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}`;
  S = await L.shop(app);
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await closeRealtime();
  await new Promise((r) => server.close(r));
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

describe('D3 points', () => {
  test('taken in proportion, then in full; the ledger matches; global points follow', async () => {
    const c = await L.customer(app);
    const bill = await bought(c, 3); // 24 JD: 24 business points, 24 global
    expect(await L.balanceOf(S.bid, c.user.id)).toMatchObject({ balance: 24, ledger: 24 });
    const g0 = await globalPoints(c);
    const r1 = await refund(bill.id, [{ position: 0, qty: 1 }], 8000);
    expect(r1.status).toBe(201);
    expect(r1.body.refund.loyaltyDelta).toBe(-pointsBack(24, 24000, 0, 8000));
    expect(await L.balanceOf(S.bid, c.user.id)).toMatchObject({ balance: 16, ledger: 16 });
    expect(await globalPoints(c)).toBe(g0 - nexusPointsBack(24000, 0, 8000));
    const r2 = await refund(bill.id, [{ position: 0, qty: 2 }], 16000);
    expect(r2.status).toBe(201);
    expect(await L.balanceOf(S.bid, c.user.id)).toMatchObject({ balance: 0, ledger: 0 });
    expect(await globalPoints(c)).toBe(g0 - 24);
    const receipt = await prisma.receipt.findFirst({ where: { userId: c.user.id } });
    expect(receipt.refundedAmount).toBe(24);
    expect(receipt.totalAmount).toBe(24);
  });

  test('the balance never goes below 0: the refund goes through and records what was taken', async () => {
    const c = await L.customer(app);
    const bill = await bought(c, 3);
    await prisma.$executeRaw`UPDATE nexus_loyalty_accounts SET balance = 3 WHERE "businessId" = ${S.bid} AND "userId" = ${c.user.id}`;
    await prisma.$executeRaw`INSERT INTO nexus_loyalty_entries ("businessId", "userId", kind, points) VALUES (${S.bid}, ${c.user.id}, 'redeem', -21)`;
    await prisma.user.update({ where: { id: c.user.id }, data: { loyaltyPoints: 2 } });
    const r = await refund(bill.id, [{ position: 0, qty: 1 }], 8000);
    expect(r.status).toBe(201);
    expect(r.body.refund.loyaltyDelta).toBe(-3);
    expect(await L.balanceOf(S.bid, c.user.id)).toMatchObject({ balance: 0, ledger: 0 });
    expect(await globalPoints(c)).toBe(0);
    expect(await prisma.loyaltyEntry.count({ where: { userId: c.user.id, kind: 'refund' } })).toBe(1);
  });

  test('a full refund of a reward bill gives the spent points back; a partial one does not', async () => {
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
    const mk = async () => {
      const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item, qty: 2 }));
      await L.decide(app, c, o.body.bill.id, true);
      await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: o.body.bill.totalFils });
      return o.body.bill;
    };
    const a = await mk(); // 15 JD, spent 10, earned 15
    const bal = (await L.balanceOf(S.bid, c.user.id)).balance;
    const half = await refund(a.id, [{ position: 0, qty: 1 }], 7500);
    expect(half.status).toBe(201);
    expect(half.body.refund.loyaltyDelta).toBe(-pointsBack(15, 15000, 0, 7500));
    const rest = await refund(a.id, [{ position: 0, qty: 1 }], 7500);
    expect(rest.status).toBe(201);
    expect((await L.balanceOf(S.bid, c.user.id)).balance).toBe(bal - 15 + 10);
    const b = await L.balanceOf(S.bid, c.user.id);
    expect(b.balance).toBe(b.ledger);
  });

  test('S119: the list shows the exact refunded sum of two refunds, as four plain numbers', async () => {
    const c = await L.customer(app);
    const bill = await bought(c, 3); // earned 24
    const r1 = await refund(bill.id, [{ position: 0, qty: 1 }], 8000);
    const r2 = await refund(bill.id, [{ position: 0, qty: 1 }], 8000);
    const sum = r1.body.refund.loyaltyDelta + r2.body.refund.loyaltyDelta;
    expect(sum).toBeLessThan(0);
    const rows = (await request(app).get('/api/user/receipts').set(L.auth(c.token))).body;
    const sp = rows[0].storePoints;
    expect(Object.keys(sp).sort()).toEqual(['balance', 'earned', 'refunded', 'spent']);
    expect(sp).toEqual({ earned: 24, spent: 0, refunded: sum, balance: 24 + sum });
    for (const v of Object.values(sp)) expect(typeof v).toBe('number');
  });

  test('S62 claim race: points come from the claimer, the receipt is marked, the returned customer is the claimer', async () => {
    const sale = await sell(app, S.till, payBody([line(S.item, 3)]));
    const bill = sale.body.bill;
    const first = await refundQueries.readForRefund({ bid: S.bid, id: bill.id, clientId: uuid() });
    expect(first.bill.loyaltyEarned).toBe(24);
    const c = await L.customer(app);
    const claim = await request(app).post('/api/user/receipts/claim').set(L.auth(c.token)).send({ code: bill.claimCode });
    expect(claim.status).toBe(201);
    expect(await L.balanceOf(S.bid, c.user.id)).toMatchObject({ balance: 24 });
    const g0 = await globalPoints(c);
    const rows = await refundQueries.refund({
      bid: S.bid, id: bill.id, staffId: S.biz.staff.id, clientId: uuid(), refundId: uuid(), positions: [0], qtyMilli: [1000],
      expectedMilli: [0], expectedRefundedFils: 0, amountFils: 8000, full: false,
      due: pointsBack(24, 24000, 0, 8000), dueNexus: nexusPointsBack(24000, 0, 8000), returned: 0, refundCap: 500, refundsPerBill: 50,
    });
    expect(rows[0].refundRowId).toBeTruthy();
    expect(rows[0].customerId).toBe(c.user.id);
    expect((await L.balanceOf(S.bid, c.user.id)).balance).toBe(16);
    expect(await globalPoints(c)).toBe(g0 - 8);
    expect((await prisma.receipt.findFirst({ where: { userId: c.user.id } })).refundedAmount).toBe(8);
  });

  test('S66 socket: only the customer gets receipt:refunded, with two keys; a replay emits nothing', async () => {
    const c = await L.customer(app);
    const other = await L.customer(app);
    const mine = await listen(c.token);
    const theirs = await listen(other.token);
    const bill = await bought(c, 2);
    const clientId = uuid();
    expect((await refund(bill.id, [{ position: 0, qty: 1 }], 8000, clientId)).status).toBe(201);
    await sleep(300);
    expect(mine).toHaveLength(1);
    expect(Object.keys(mine[0]).sort()).toEqual(['receiptId', 'refundedAmount']);
    expect(mine[0].refundedAmount).toBe(8);
    expect((await refund(bill.id, [{ position: 0, qty: 1 }], 8000, clientId)).status).toBe(200);
    await sleep(300);
    expect(mine).toHaveLength(1);
    expect(theirs).toHaveLength(0);
  });

  test('S72: returned reward points that would overflow the balance give points_full and write nothing', async () => {
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 100, valueFils: 1000 });
    const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item, qty: 1 })); // 7 JD, earned 7
    await L.decide(app, c, o.body.bill.id, true);
    await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: o.body.bill.totalFils });
    await prisma.$executeRaw`UPDATE nexus_loyalty_accounts SET balance = 2147483600 WHERE "businessId" = ${S.bid} AND "userId" = ${c.user.id}`;
    const r = await refund(o.body.bill.id, [{ position: 0, qty: 1 }], o.body.bill.totalFils);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('points_full');
    expect(await prisma.billRefund.count({ where: { billId: o.body.bill.id } })).toBe(0);
    expect((await prisma.bill.findUnique({ where: { id: o.body.bill.id } })).status).toBe('paid');
  });
});
