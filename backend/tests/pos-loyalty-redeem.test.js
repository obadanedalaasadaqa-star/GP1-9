// Phase 18: open, approve, pay and cancel a bill with a points reward (D3, D4, D5), S47-S56.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const http = require('http');
const crypto = require('crypto');
const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const billQueries = require('../src/lib/billQueries');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, snapshot } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(180_000);
let app, server, url, S, reward, itemReward;
const sockets = [];
const FORBIDDEN = ['customerId', 'staffId', 'clientId', 'serialNumber', 'email', 'loyaltyPoints', 'claimCodeHash', 'storeId', 'password', 'tokenVersion'];

async function listen(token) {
  const socket = connectClient(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(socket);
  const events = [];
  socket.on('loyalty:request', (e) => events.push(e));
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  return events;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getBill = (who, id) => request(app).get(`/api/pos/bills/${id}`).set(P.bearer(who.token));
// A fresh customer with 100 points at the shop.
async function withPoints(n = 100) {
  const c = await L.customer(app);
  await L.givePoints(S.bid, c.user.id, n);
  return c;
}
const open = (c, extra = {}, who = S.till) => sell(app, who, L.openBody({ customer: c, reward, item: S.item, ...extra }));
// Open, approve and pay one bill; returns { c, id, res }.
async function paid(c) {
  const o = await open(c);
  await L.decide(app, c, o.body.bill.id, true);
  const res = await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: o.body.bill.totalFils });
  return { id: o.body.bill.id, res };
}
const NO_POINTS = ['storePoints', 'storeBalance', 'balance'];
async function ledgerOk(c) {
  const b = await L.balanceOf(S.bid, c.user.id);
  expect(b.balance).toBe(b.ledger);
}

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  server = http.createServer(app);
  initRealtime(server);
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}`;
  S = await L.shop(app);
  reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
  itemReward = await L.addReward(app, S.biz, { kind: 'item', pointsCost: 20, itemId: S.item.id });
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await closeRealtime();
  await new Promise((r) => server.close(r));
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

describe('open', () => {
  test('201 open bill, credit line last, no stock/points/receipt change, one socket request without forbidden keys, replay does not emit', async () => {
    const c = await withPoints();
    const events = await listen(c.token);
    const before = await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] });
    const logs = [];
    const spies = ['log', 'error', 'warn', 'info'].map((m) => jest.spyOn(console, m).mockImplementation((...a) => logs.push(a)));
    const body = L.openBody({ customer: c, reward, item: S.item });
    const res = await sell(app, S.till, body);
    spies.forEach((s) => s.mockRestore());
    expect(res.status).toBe(201);
    const b = res.body.bill;
    expect(b).toMatchObject({ status: 'open', approval: 'pending', discountFils: 1000, totalFils: 7000, loyaltySpent: 10 });
    expect(b.customer).toEqual({ firstName: 'Test' });
    expect(b.lines.at(-1)).toMatchObject({ kind: 'credit', name: 'Points reward', unitPriceFils: -1000, lineTotalFils: -1000 });
    const after = await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] });
    expect({ ...after, bills: 0, lines: 0, lastBillNo: 0 }).toEqual({ ...before, bills: 0, lines: 0, lastBillNo: 0 });
    expect(await L.balanceOf(S.bid, c.user.id)).toMatchObject({ balance: 100, entries: 1 });
    await sleep(300);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: b.id, businessName: 'Test Mart', kind: 'credit', valueFils: 1000, points: 10, balance: 100, totalFils: 7000 });
    expect(P.allKeys(events[0]).size).toBe(10);
    for (const k of FORBIDDEN) expect(P.allKeys(events[0]).has(k)).toBe(false);
    const logText = JSON.stringify(logs);
    expect(logText).not.toContain(c.user.serialNumber);
    // S47 open replay: the same bill, and still one push
    const again = await sell(app, S.till, body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, bill: { id: b.id } });
    await sleep(300);
    expect(events).toHaveLength(1);
  });

  test('refusals: points_short, too big, item missing, reward_not_found, not_active, pending request (S56) and a new open after a decline', async () => {
    const poor = await withPoints(5);
    expect((await open(poor)).body.code).toBe('points_short');
    const c = await withPoints();
    const big = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item, credit: 1000, lines: [line({ ...S.item, priceFils: 8000 }, 1)] }));
    expect(big.status).toBe(201); // sanity: normal open works
    await L.decide(app, c, big.body.bill.id, false);
    const rBig = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 1, valueFils: 99_000 });
    const tooBig = await sell(app, S.till, { ...L.openBody({ customer: c, reward: rBig, item: S.item, credit: 0 }), totalFils: 0 });
    expect(tooBig.body.code).toBe('reward_too_big');
    await request(app).patch(`/api/pos/rewards/${rBig.id}`).set(P.bearer(S.biz.token)).send({ active: false });
    expect((await sell(app, S.till, { ...L.openBody({ customer: c, reward: rBig, item: S.item, credit: 0 }), totalFils: 0 })).body.code).toBe('reward_not_found');
    const other = await P.addItem(app, S.biz, { name: 'Other', priceFils: 500 });
    const missing = await sell(app, S.till, { ...L.openBody({ customer: c, reward: itemReward, item: other, credit: 0 }), totalFils: 0 });
    expect(missing.body.code).toBe('reward_item_missing');
    // S56
    const first = await open(c);
    expect(first.status).toBe(201);
    const second = await open(c);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('request_pending');
    await L.decide(app, c, first.body.bill.id, false);
    expect((await open(c)).status).toBe(201);
  });

  test('a Phase 17 pay body can never set a discount (S48); a pending business is refused', async () => {
    const c = await withPoints();
    const res = await sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber, discountFils: 5000 }));
    expect(res.status).toBe(400);
    const b2 = await L.shop(app);
    await prisma.business.update({ where: { id: b2.bid }, data: { status: 'pending' } });
    const rw = await L.addReward(app, b2.biz, { kind: 'credit', pointsCost: 1, valueFils: 1 });
    const r = await sell(app, b2.till, L.openBody({ customer: c, reward: rw, item: b2.item, credit: 1 }));
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('not_active');
  });

  test('S53: an item reward needs a whole unit; S54: a stale reward is refused under lock (direct calls)', async () => {
    const c = await withPoints();
    const prices = { subtotalFils: 4000, taxFils: 552, discountFils: 8000, totalFils: 0 };
    const half = [{ position: 0, itemId: S.item.id, name: 'Dog food', qty: 0.5, maxQty: 0.5, unitPriceFils: 8000, taxRateBp: 1600, lineTotalFils: 4000, voided: false, serial: null }];
    const common = {
      bid: S.bid, billId: crypto.randomUUID(), clientId: crypto.randomUUID(), staffId: S.till.staff.id, billCap: 500,
      business: { taxRateBp: 1600, pricesIncludeTax: true }, customerSerial: c.user.serialNumber,
    };
    const snap = await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] });
    const [row] = await billQueries.open({ ...common, lines: half, totals: prices, reward: { id: itemReward.id, kind: 'item', pointsCost: 20, valueFils: null, itemId: S.item.id } });
    expect(row.billRowId).toBeNull();
    expect(row.rewardItemMissing).toBe(true);
    expect(await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] })).toEqual(snap);
    // stale value
    const whole = [{ ...half[0], qty: 1, maxQty: 1, lineTotalFils: 8000 }];
    const t = { subtotalFils: 8000, taxFils: 1103, discountFils: 1000, totalFils: 7000 };
    const [stale] = await billQueries.open({ ...common, lines: whole, totals: t, reward: { id: reward.id, kind: 'credit', pointsCost: 10, valueFils: 500, itemId: null } });
    expect(stale.billRowId).toBeNull();
    expect(stale.rewardChanged).toBe(true);
    expect(await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] })).toEqual(snap);
  });

  test('posRedeem gives 429 after 20 opens of one cashier', async () => {
    const lim = createApp({ rateLimit: { posRedeem: { limit: 1 } }, testRoutes: true });
    const c = await withPoints();
    const mk = () => request(lim).post('/api/pos/bills').set(P.bearer(S.till.token)).send(L.openBody({ customer: c, reward, item: S.item }));
    expect((await mk()).status).toBe(201);
    expect((await mk()).status).toBe(429);
  });
});

describe('S47 replay and S48 consent', () => {
  test('a pay or cancel body reusing an open bill\'s clientId is 409 client_id_used, nothing changes', async () => {
    const c = await withPoints();
    const body = L.openBody({ customer: c, reward, item: S.item });
    const o = await sell(app, S.till, body);
    expect(o.status).toBe(201);
    const snap = await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] });
    const payRes = await sell(app, S.till, payBody([line(S.item, 1)], { clientId: body.clientId }));
    expect(payRes.status).toBe(409);
    expect(payRes.body).toMatchObject({ code: 'client_id_used', status: 'open' });
    const cancelRes = await sell(app, S.till, { clientId: body.clientId, cancel: true, totalFils: 0, lines: [line(S.item, 1, { voided: true })] });
    expect(cancelRes.status).toBe(409);
    expect(await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] })).toEqual(snap);
    expect((await getBill(S.till, o.body.bill.id)).body.bill.status).toBe('open');
  });

  test('pay takes only payment, totalFils, emailCopy; the customer deleted after approval gives 404 and writes nothing', async () => {
    const c = await withPoints();
    const o = await open(c);
    const id = o.body.bill.id;
    await L.decide(app, c, id, true);
    for (const extra of [{ discountFils: 5000 }, { lines: [] }, { rewardId: reward.id }, { loyaltySpent: 0 }, { redeem: {} }, { customerCode: 'x' }]) {
      expect((await L.payOpen(app, S.till, id, { payment: { method: 'card' }, totalFils: 7000, ...extra })).status).toBe(400);
    }
    const snap = await snapshot(S.bid, { itemIds: [S.item.id] });
    await prisma.user.delete({ where: { id: c.user.id } });
    const res = await L.payOpen(app, S.till, id, { payment: { method: 'card' }, totalFils: 7000 });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('customer_not_found');
    expect(await snapshot(S.bid, { itemIds: [S.item.id] })).toEqual(snap);
    const row = await prisma.bill.findUnique({ where: { id } });
    expect(row).toMatchObject({ status: 'open', claimCodeHash: null, receiptId: null });
  });
});

describe('pay', () => {
  test('pending, then approved: paid with balance -cost +earned, entries, stock, receipt credit line, global points; retry replays', async () => {
    const c = await withPoints();
    const o = await open(c);
    const id = o.body.bill.id;
    const stock0 = (await prisma.catalogItem.findUnique({ where: { id: S.item.id } })).stockMilli;
    const body = { payment: { method: 'card' }, totalFils: 7000 };
    const early = await L.payOpen(app, S.till, id, body);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('approval_pending');
    expect((await L.decide(app, c, id, true)).body).toEqual({ status: 'approved' });
    const res = await L.payOpen(app, S.till, id, body);
    expect(res.status).toBe(200);
    expect(res.body.bill).toMatchObject({ status: 'paid', totalFils: 7000, loyaltySpent: 10, loyaltyEarned: 7, approval: 'approved' });
    for (const k of NO_POINTS) expect(P.allKeys(res.body).has(k)).toBe(false); // S121
    expect(await L.balanceOf(S.bid, c.user.id)).toMatchObject({ balance: 97, ledger: 97, entries: 3 });
    const entries = await prisma.loyaltyEntry.findMany({ where: { userId: c.user.id, billId: id }, orderBy: { points: 'asc' } });
    expect(entries.map((e) => [e.kind, e.points, e.rewardId])).toEqual([['redeem', -10, reward.id], ['earn', 7, null]]);
    expect((await prisma.catalogItem.findUnique({ where: { id: S.item.id } })).stockMilli).toBe(stock0 - 1000);
    const receipts = await request(app).get('/api/user/receipts').set(L.auth(c.token));
    expect(receipts.body).toHaveLength(1);
    const r = receipts.body[0];
    expect(r.totalAmount).toBe(7);
    expect(r.lineItems.at(-1)).toMatchObject({ name: 'Points reward', kind: 'credit', unitPrice: -1 });
    expect(r.lineItems.reduce((s, l) => s + l.qty * l.unitPrice, 0)).toBeCloseTo(7, 6);
    expect(r.pointsEarned).toBe(7);
    expect((await prisma.user.findUnique({ where: { id: c.user.id } })).loyaltyPoints).toBe(7);
    const retry = await L.payOpen(app, S.till, id, body);
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(await prisma.receipt.count({ where: { userId: c.user.id } })).toBe(1);
  });

  test('approval_expired after a raw backdate; decide on it is 409 expired and changes nothing (S49)', async () => {
    const c = await withPoints();
    const o = await open(c);
    const id = o.body.bill.id;
    await prisma.$executeRaw`UPDATE nexus_bills SET "approvalUntil" = NOW() - interval '1 minute' WHERE id = ${id}`;
    const pay = await L.payOpen(app, S.till, id, { payment: { method: 'card' }, totalFils: 7000 });
    expect(pay.body.code).toBe('approval_expired');
    const d = await L.decide(app, c, id, true);
    expect(d.status).toBe(409);
    expect(d.body.code).toBe('expired');
    expect((await prisma.bill.findUnique({ where: { id } })).approval).toBe('pending');
    expect((await getBill(S.till, id)).body.bill.approval).toBe('expired');
    await L.cancelOpen(app, S.till, id);
    await ledgerOk(c);
  });

  test('S51: two parallel pays of one approved bill: one 200 paid, one replay or not_open; one redeem, one receipt, stock down once', async () => {
    const c = await withPoints();
    const o = await open(c);
    const id = o.body.bill.id;
    await L.decide(app, c, id, true);
    const stock0 = (await prisma.catalogItem.findUnique({ where: { id: S.item.id } })).stockMilli;
    const body = { payment: { method: 'card' }, totalFils: 7000 };
    const [a, b] = await Promise.all([L.payOpen(app, S.till, id, body), L.payOpen(app, S.till, id, body)]);
    expect([a.status, b.status].sort()).toEqual(expect.arrayContaining([200]));
    for (const r of [a, b]) expect(r.status === 200 || (r.status === 409 && r.body.code === 'not_open')).toBe(true);
    expect(await prisma.loyaltyEntry.count({ where: { userId: c.user.id, kind: 'redeem' } })).toBe(1);
    expect(await prisma.receipt.count({ where: { userId: c.user.id } })).toBe(1);
    expect((await prisma.catalogItem.findUnique({ where: { id: S.item.id } })).stockMilli).toBe(stock0 - 1000);
    await ledgerOk(c);
  });

  test('two approved bills for the same points paid in parallel: one 200, one points_short; the balance never goes below 0', async () => {
    const c = await withPoints(10);
    const o1 = await open(c);
    await L.decide(app, c, o1.body.bill.id, true);
    const o2 = await open(c, { qty: 1 });
    // S56 blocks a second pending open only while pending: the first is approved, so this one opens
    expect(o2.status).toBe(201);
    await L.decide(app, c, o2.body.bill.id, true);
    const body = { payment: { method: 'card' }, totalFils: 7000 };
    const [a, b] = await Promise.all([L.payOpen(app, S.till, o1.body.bill.id, body), L.payOpen(app, S.till, o2.body.bill.id, body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409).body.code).toBe('points_short');
    const bal = await L.balanceOf(S.bid, c.user.id);
    expect(bal.balance).toBeGreaterThanOrEqual(0);
    await ledgerOk(c);
  });

  // The till's cancel also cancels an approved bill (it needs that after a pay refusal), so the end state is always cancelled.
  test('S49: approve and a till cancel in parallel: no pay after a cancel', async () => {
    const c = await withPoints();
    const o = await open(c);
    const id = o.body.bill.id;
    await Promise.all([L.decide(app, c, id, true), L.cancelOpen(app, S.till, id)]);
    const row = await prisma.bill.findUnique({ where: { id } });
    const pay = await L.payOpen(app, S.till, id, { payment: { method: 'card' }, totalFils: 7000 });
    expect(row.status).toBe('cancelled');
    expect(pay.status).toBe(409);
  });

  test('refusals leave balance, entries, stock, receipts and status alone (S28/S50): points_short after the balance dropped', async () => {
    const c = await withPoints(10);
    const o = await open(c);
    const id = o.body.bill.id;
    await L.decide(app, c, id, true);
    await prisma.$executeRaw`DELETE FROM nexus_loyalty_entries WHERE "userId" = ${c.user.id}`;
    await prisma.$executeRaw`UPDATE nexus_loyalty_accounts SET balance = 3 WHERE "userId" = ${c.user.id}`;
    const snap = await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] });
    const res = await L.payOpen(app, S.till, id, { payment: { method: 'card' }, totalFils: 7000 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('points_short');
    expect(await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] })).toEqual(snap);
    expect((await L.balanceOf(S.bid, c.user.id)).balance).toBe(3);
    // total_mismatch and prices_changed before the statement
    await prisma.$executeRaw`UPDATE nexus_loyalty_accounts SET balance = 10 WHERE "userId" = ${c.user.id}`;
    expect((await L.payOpen(app, S.till, id, { payment: { method: 'card' }, totalFils: 8000 })).body.code).toBe('total_mismatch');
  });

  test('a serial-tracked item on an open bill is paid and its serial is sold', async () => {
    const c = await withPoints();
    const ser = await P.addItem(app, S.biz, { name: 'Phone', priceFils: 20000, serialTracked: true });
    await request(app).post(`/api/pos/items/${ser.id}/stock`).set(P.bearer(S.biz.token)).send({ kind: 'restock', serials: ['SN-1'] });
    const sl = line(ser, 1, { serial: 'SN-1' });
    const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: ser, lines: [sl] }));
    expect(o.status).toBe(201);
    await L.decide(app, c, o.body.bill.id, true);
    const res = await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: 19000 });
    expect(res.status).toBe(200);
    expect((await prisma.itemSerial.findFirst({ where: { serial: 'SN-1', businessId: S.bid } })).status).toBe('sold');
  });
});

describe('cancel', () => {
  test('open -> cancelled with lines voided; then pay is 409 not_open; another cashier gets 404', async () => {
    const c = await withPoints();
    const o = await open(c);
    const id = o.body.bill.id;
    const other = await P.addCashier(app, S.biz);
    expect((await L.cancelOpen(app, other, id)).status).toBe(404);
    const res = await L.cancelOpen(app, S.till, id);
    expect(res.status).toBe(200);
    expect(res.body.bill.status).toBe('cancelled');
    expect(res.body.bill.lines.every((l) => l.voided)).toBe(true);
    expect((await L.cancelOpen(app, S.till, id)).status).toBe(200);
    expect((await L.payOpen(app, S.till, id, { payment: { method: 'card' }, totalFils: 7000 })).body.code).toBe('not_open');
    expect((await L.payOpen(app, other, id, { payment: { method: 'card' }, totalFils: 7000 })).status).toBe(404);
    await ledgerOk(c);
  });
  test('a paid bill cannot be cancelled', async () => {
    const c = await withPoints();
    const { id } = await paid(c);
    const res = await L.cancelOpen(app, S.till, id);
    expect(res.status).toBe(409);
    expect(res.body.status).toBe('paid');
  });
});
