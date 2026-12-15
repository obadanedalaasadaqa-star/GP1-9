// Phase 19: POS refunds (D1, D2, D5) and S60 to S68.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const refundQueries = require('../src/lib/refundQueries');
const realtime = require('../src/lib/realtime');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { cleanup, registerUser, verifyUser } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(180_000);
let app, S;
const FORBIDDEN = ['customerId', 'staffId', 'clientId', 'serialNumber', 'email', 'loyaltyPoints', 'claimCodeHash', 'storeId', 'password', 'tokenVersion'];
const uuid = () => crypto.randomUUID();
const refund = (who, id, body) => request(app).post(`/api/pos/bills/${id}/refund`).set(P.bearer(who.token)).send(body);
const getBill = (who, id) => request(app).get(`/api/pos/bills/${id}`).set(P.bearer(who.token));
const body = (lines, totalFils, clientId = uuid()) => ({ clientId, lines, totalFils });
const stock = async (item) => (await prisma.catalogItem.findUnique({ where: { id: item.id } })).stockMilli;
// A paid bill of [qty] units of [item] (card). Extra pay-body fields go in [extra].
async function paid(item = S.item, qty = 3, extra = {}) {
  const res = await sell(app, S.till, payBody([line(item, qty)], extra));
  if (res.status !== 201) throw new Error(`sell failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.bill;
}
const counts = async (bid) => (await prisma.$queryRaw`SELECT
  (SELECT count(*)::int FROM nexus_bill_refunds WHERE "businessId" = ${bid}) AS refunds,
  (SELECT count(*)::int FROM nexus_bill_refund_lines WHERE "businessId" = ${bid}) AS "refundLines",
  (SELECT count(*)::int FROM nexus_stock_movements WHERE "businessId" = ${bid}) AS movements,
  (SELECT count(*)::int FROM nexus_loyalty_entries WHERE "businessId" = ${bid}) AS entries,
  (SELECT COALESCE(sum("refundedQtyMilli"), 0)::int FROM nexus_bill_lines WHERE "businessId" = ${bid}) AS "refundedQty",
  (SELECT COALESCE(sum("refundedFils"), 0)::int FROM nexus_bills WHERE "businessId" = ${bid}) AS "refundedFils"`)[0];

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  S = await L.shop(app);
});
afterAll(async () => {
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

describe('Extra 2 refund reason (S140)', () => {
  test('stored and returned, a replay returns the first reason, an unknown one is 400, no reason reads null', async () => {
    const bill = await paid(S.item, 3);
    const total = 8000; // one of three units
    const b = body([{ position: 0, qty: 1 }], total);
    expect((await refund(S.biz, bill.id, { ...b, reason: 'stolen' })).status).toBe(400);
    expect((await refund(S.biz, bill.id, { ...b, reason: 5 })).status).toBe(400);
    const ok = await refund(S.biz, bill.id, { ...b, reason: 'wrong_item' });
    expect(ok.status).toBe(201);
    expect(ok.body.refund.reason).toBe('wrong_item');
    const replay = await refund(S.biz, bill.id, { ...b, reason: 'other' });
    expect(replay.status).toBe(200);
    expect(replay.body.refund.reason).toBe('wrong_item');
    const noReason = await refund(S.biz, bill.id, body([{ position: 0, qty: 1 }], total));
    expect(noReason.status).toBe(201);
    expect(noReason.body.refund.reason).toBeNull();
    const shown = (await getBill(S.biz, bill.id)).body.bill.refunds.map((f) => f.reason);
    expect(shown).toEqual(['wrong_item', null]);
    // the DB still refuses an UPDATE (append-only trigger survived the new column)
    await expect(prisma.$executeRaw`UPDATE nexus_bill_refunds SET reason = 'other' WHERE "billId" = ${bill.id}`).rejects.toThrow();
  });
});

describe('D1 / D2 refund', () => {
  test('a full refund: refunded, stock back, one movement, amount = total', async () => {
    const before = await stock(S.item);
    const bill = await paid(S.item, 3);
    expect(await stock(S.item)).toBe(before - 3000);
    const res = await refund(S.biz, bill.id, body([{ position: 0, qty: 3 }], bill.totalFils));
    expect(res.status).toBe(201);
    expect(res.body.bill).toMatchObject({ status: 'refunded', refundedFils: bill.totalFils });
    expect(res.body.bill.lines[0].refundedQty).toBe(3);
    expect(res.body.refund).toMatchObject({ amountFils: bill.totalFils, lines: [{ position: 0, name: 'Dog food', qty: 3 }] });
    expect(await stock(S.item)).toBe(before);
    const mv = await prisma.stockMovement.findMany({ where: { billId: bill.id, kind: 'refund' } });
    expect(mv).toHaveLength(1);
    expect(mv[0].qtyMilli).toBe(3000);
  });

  test('partial then the rest; replay; too much; two parallel last-unit refunds', async () => {
    const before = await stock(S.item);
    const bill = await paid(S.item, 3);
    const c1 = uuid();
    const r1 = await refund(S.biz, bill.id, body([{ position: 0, qty: 1 }], 8000, c1));
    expect(r1.status).toBe(201);
    expect(r1.body.bill.status).toBe('partly_refunded');
    expect(await stock(S.item)).toBe(before - 2000);
    const again = await refund(S.biz, bill.id, body([{ position: 0, qty: 1 }], 8000, c1));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ replayed: true, refund: { id: r1.body.refund.id } });
    expect((await counts(S.bid)).refunds).toBeGreaterThan(0);
    expect((await refund(S.biz, bill.id, body([{ position: 0, qty: 3 }], 24000))).body.code).toBe('refund_too_much');
    // two parallel refunds of the same last 2 units
    const [a, b] = await Promise.all([1, 2].map(() => refund(S.biz, bill.id, body([{ position: 0, qty: 2 }], 16000))));
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await stock(S.item)).toBe(before);
    const done = await getBill(S.biz, bill.id);
    expect(done.body.bill).toMatchObject({ status: 'refunded', refundedFils: 24000 });
    expect(done.body.bill.refunds).toHaveLength(2);
  });

  test('a 0 JD bill: parallel refunds give one 201 and one 409, never a 500', async () => {
    const free = await P.addItem(app, S.biz, { name: 'Free', priceFils: 0 });
    const one = await paid(free, 1);
    const [a, b] = await Promise.all([1, 2].map(() => refund(S.biz, one.id, body([{ position: 0, qty: 1 }], 0))));
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409).body.code).toBe('not_refundable');
    // two lines: the bill stays partly refunded, so the second refund of the same line is refused on the line lock
    const two = await sell(app, S.till, payBody([line(free, 1), line(free, 1)]));
    const [c, d] = await Promise.all([1, 2].map(() => refund(S.biz, two.body.bill.id, body([{ position: 0, qty: 1 }], 0))));
    expect([c.status, d.status].sort()).toEqual([201, 409]);
    expect(['bill_changed', 'refund_too_much']).toContain([c, d].find((r) => r.status === 409).body.code);
  });

  test('the last refund is stale when a parallel 0 JD refund already took the other line, so the bill ends refunded', async () => {
    const free = await P.addItem(app, S.biz, { name: 'Free2', priceFils: 0 });
    const sale = (await sell(app, S.till, payBody([line(free, 1), line(S.item, 1)]))).body.bill;
    const base = { bid: S.bid, id: sale.id, staffId: S.biz.staff.id, positions: [1], qtyMilli: [1000], expectedMilli: [0], expectedRefundedFils: 0,
      amountFils: 8000, full: false, due: 0, dueNexus: 0, returned: 0, refundCap: 500, refundsPerBill: 50 };
    // the priced refund was read (and priced as "not the last") before the free line was refunded
    expect((await refund(S.biz, sale.id, body([{ position: 0, qty: 1 }], 0))).status).toBe(201);
    const row = (await refundQueries.refund({ ...base, clientId: uuid(), refundId: uuid() }))[0];
    expect(row).toMatchObject({ stale: true, refundRowId: null });
    const res = await refund(S.biz, sale.id, body([{ position: 1, qty: 1 }], 8000));
    expect(res.status).toBe(201);
    expect(res.body.bill.status).toBe('refunded');
  });

  test('total_mismatch gives the server amount; open, cancelled, cashier, 404 trio', async () => {
    const bill = await paid(S.item, 2);
    const bad = await refund(S.biz, bill.id, body([{ position: 0, qty: 1 }], 123));
    expect(bad.status).toBe(409);
    expect(bad.body).toMatchObject({ code: 'total_mismatch', amountFils: 8000 });
    expect((await refund(S.till, bill.id, body([{ position: 0, qty: 1 }], 8000))).status).toBe(403);
    const cancelled = await sell(app, S.till, { clientId: uuid(), cancel: true, lines: [line(S.item, 1, { voided: true })], totalFils: 0 });
    const c = await refund(S.biz, cancelled.body.bill.id, body([{ position: 0, qty: 1 }], 0));
    expect(c.status).toBe(409);
    expect(c.body.code).toBe('not_refundable');
    // S64: bad uuid, unknown uuid, another business's bill: byte-identical
    const other = await L.shop(app);
    const ob = await sell(app, other.till, payBody([line(other.item, 1)]));
    const bodies = [];
    for (const id of ['nope', uuid(), ob.body.bill.id]) {
      const r = await refund(S.biz, id, body([{ position: 0, qty: 1 }], 8000));
      expect(r.status).toBe(404);
      bodies.push(JSON.stringify(r.body));
    }
    expect(new Set(bodies).size).toBe(1);
  });

  test('S60: every refusal flag leaves everything untouched', async () => {
    const bill = await paid(S.item, 2);
    const base = { bid: S.bid, id: bill.id, staffId: S.biz.staff.id, clientId: uuid(), refundId: uuid(), positions: [0], qtyMilli: [1000],
      expectedMilli: [0], expectedRefundedFils: 0, amountFils: 8000, full: false, due: 0, dueNexus: 0, returned: 0, refundCap: 500, refundsPerBill: 50 };
    const snap = async () => ({ c: await counts(S.bid), stock: await stock(S.item), bill: await prisma.bill.findUnique({ where: { id: bill.id } }) });
    const before = await snap();
    const flags = async (over) => (await refundQueries.refund({ ...base, clientId: uuid(), refundId: uuid(), ...over }))[0];
    expect(await flags({ expectedRefundedFils: 5 })).toMatchObject({ stale: true, refundRowId: null });
    expect(await flags({ expectedMilli: [1000] })).toMatchObject({ stale: true });
    expect(await flags({ qtyMilli: [3000] })).toMatchObject({ tooMuch: true });
    expect(await flags({ positions: [9] })).toMatchObject({ tooMuch: true });
    expect(await flags({ refundsPerBill: 0 })).toMatchObject({ billRefundCap: true });
    await prisma.catalogItem.update({ where: { id: S.item.id }, data: { stockMilli: 1_000_000_000 } });
    expect(await flags({})).toMatchObject({ outOfRange: true });
    await prisma.catalogItem.update({ where: { id: S.item.id }, data: { stockMilli: before.stock } });
    await P.setStatus(S.bid, 'suspended');
    expect(await flags({})).toMatchObject({ suspended: true });
    await P.setStatus(S.bid, 'active');
    expect(await flags({ id: uuid() })).toMatchObject({ notFound: true });
    await prisma.$executeRaw`UPDATE nexus_bills SET status = 'refunded' WHERE id = ${bill.id}`;
    expect(await flags({})).toMatchObject({ notRefundable: true, refundRowId: null });
    await prisma.$executeRaw`UPDATE nexus_bills SET status = 'paid' WHERE id = ${bill.id}`;
    const after = await snap();
    expect(after).toEqual(before);
  });

  test('S60 per item: two lines of the same item put back the sum and write two movements', async () => {
    const item = await P.addItem(app, S.biz, { name: 'Twin', priceFils: 1000 });
    await request(app).post(`/api/pos/items/${item.id}/stock`).set(P.bearer(S.biz.token)).send({ kind: 'restock', qty: 10 });
    const res = await sell(app, S.till, payBody([line(item, 2), line(item, 3)]));
    expect(await stock(item)).toBe(5000);
    const r = await refund(S.biz, res.body.bill.id, body([{ position: 0, qty: 2 }, { position: 1, qty: 3 }], 5000));
    expect(r.status).toBe(201);
    expect(await stock(item)).toBe(10000);
    expect(await prisma.stockMovement.count({ where: { billId: res.body.bill.id, kind: 'refund' } })).toBe(2);
  });

  test('S61: credit line, voided line, missing position, partial serial give refund_too_much', async () => {
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
    const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
    await L.decide(app, c, o.body.bill.id, true);
    await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: o.body.bill.totalFils });
    const creditPos = o.body.bill.lines.find((l) => l.kind === 'credit').position;
    expect((await refund(S.biz, o.body.bill.id, body([{ position: creditPos, qty: 1 }], 1000))).body.code).toBe('refund_too_much');
    expect((await refund(S.biz, o.body.bill.id, body([{ position: 299, qty: 1 }], 1000))).body.code).toBe('refund_too_much');
    const two = await sell(app, S.till, payBody([line(S.item, 1), line(S.item, 1, { voided: true })]));
    expect((await refund(S.biz, two.body.bill.id, body([{ position: 1, qty: 1 }], 0))).body.code).toBe('refund_too_much');
    // serial line: whole only, checked by the statement itself
    const ser = await P.addItem(app, S.biz, { name: 'Phone', priceFils: 100000, serialTracked: true });
    await request(app).post(`/api/pos/items/${ser.id}/stock`).set(P.bearer(S.biz.token)).send({ kind: 'restock', serials: ['SN-1'] });
    const sale = await sell(app, S.till, payBody([line(ser, 1, { serial: 'SN-1' })]));
    expect(sale.status).toBe(201);
    const flags = (await refundQueries.refund({ bid: S.bid, id: sale.body.bill.id, staffId: S.biz.staff.id, clientId: uuid(), refundId: uuid(),
      positions: [0], qtyMilli: [500], expectedMilli: [0], expectedRefundedFils: 0, amountFils: 50000, full: false, due: 0, dueNexus: 0, returned: 0,
      refundCap: 500, refundsPerBill: 50 }))[0];
    expect(flags.tooMuch).toBe(true);
    expect(flags.refundRowId).toBeNull();
    // whole refund puts the serial back in stock
    expect((await refund(S.biz, sale.body.bill.id, body([{ position: 0, qty: 1 }], 100000))).status).toBe(201);
    expect((await prisma.itemSerial.findFirst({ where: { itemId: ser.id, serial: 'SN-1' } })).status).toBe('in_stock');
  });

  test('S63: another bill\'s clientId is refused with no refund body; parallel identical gives one 201 and one 200', async () => {
    const a = await paid(S.item, 2);
    const b = await paid(S.item, 2);
    const x = uuid();
    expect((await refund(S.biz, a.id, body([{ position: 0, qty: 1 }], 8000, x))).status).toBe(201);
    const wrong = await refund(S.biz, b.id, body([{ position: 0, qty: 1 }], 8000, x));
    expect(wrong.status).toBe(409);
    expect(wrong.body).toEqual({ error: 'This request was already used for another bill.', code: 'client_id_used' });
    const y = uuid();
    const [p, q] = await Promise.all([1, 2].map(() => refund(S.biz, b.id, body([{ position: 0, qty: 1 }], 8000, y))));
    expect([p.status, q.status].sort()).toEqual([200, 201]);
    expect((await getBill(S.biz, b.id)).body.bill.refunds).toHaveLength(1);
  });

  test('S65 / S70: refund caps', async () => {
    const capped = createApp({ rateLimit: false, testRoutes: true, posCaps: { refunds: 2, refundsPerBill: 2 } });
    const shop = await L.shop(capped);
    await P.setStatus(shop.bid, 'pending');
    const mk = async () => {
      await P.setStatus(shop.bid, 'active');
      const r = await request(capped).post('/api/pos/bills').set(P.bearer(shop.till.token)).send(payBody([line(shop.item, 3)]));
      await P.setStatus(shop.bid, 'pending');
      return r.body.bill;
    };
    const go = (id, n) => request(capped).post(`/api/pos/bills/${id}/refund`).set(P.bearer(shop.biz.token)).send(body([{ position: 0, qty: 1 }], 8000));
    const b = await mk();
    expect((await go(b.id)).status).toBe(201);
    expect((await go(b.id)).status).toBe(201);
    const third = await go(b.id);
    expect(third.status).toBe(409);
    expect(third.body.code).toBe('refund_cap'); // pending business: the business cap trips first (S65)
    const n = (await counts(shop.bid)).refunds;
    await P.setStatus(shop.bid, 'active');
    const perBill = await go(b.id);
    expect(perBill.body.code).toBe('bill_refund_cap'); // active: only the per-bill cap (S70)
    expect((await counts(shop.bid)).refunds).toBe(n);
    const b2 = await mk();
    await P.setStatus(shop.bid, 'active');
    expect((await go(b2.id)).status).toBe(201);
  });

  test('S66: no forbidden key in the refund reply, the bill, or the list', async () => {
    const bill = await paid(S.item, 2);
    const r = await refund(S.biz, bill.id, body([{ position: 0, qty: 1 }], 8000));
    const replay = await refund(S.biz, bill.id, body([{ position: 0, qty: 1 }], 8000, (await prisma.billRefund.findFirst({ where: { billId: bill.id } })).clientId));
    const one = await getBill(S.biz, bill.id);
    const list = await request(app).get('/api/pos/bills').set(P.bearer(S.biz.token));
    for (const res of [r, replay, one, list]) {
      const keys = P.allKeys(res.body);
      for (const k of FORBIDDEN) expect(keys.has(k)).toBe(false);
    }
    expect(list.body.bills.find((x) => x.id === bill.id).refundedFils).toBe(8000);
  });

  test('S67 / Q7: a refunded customer-less bill is not claimable', async () => {
    const bill = await paid(S.item, 1);
    expect(bill.claimCode).toBeTruthy();
    const code = bill.claimCode;
    expect((await refund(S.biz, bill.id, body([{ position: 0, qty: 1 }], 8000))).status).toBe(201);
    expect((await getBill(S.biz, bill.id)).body.bill.claimCode).toBeNull();
    const c = await L.customer(app);
    const claim = await request(app).post('/api/user/receipts/claim').set(L.auth(c.token)).send({ code });
    expect(claim.status).toBeGreaterThanOrEqual(400);
  });

  test('status fix: replaying the original pay clientId after a refund is 200 replayed', async () => {
    const pay = payBody([line(S.item, 1)]);
    const res = await sell(app, S.till, pay);
    expect((await refund(S.biz, res.body.bill.id, body([{ position: 0, qty: 1 }], 8000))).status).toBe(201);
    const again = await sell(app, S.till, pay);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
  });

  test('S68 user delete: the bill and refunds stay, the rest can still be refunded with no customer writes', async () => {
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
    const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item, qty: 2 }));
    await L.decide(app, c, o.body.bill.id, true);
    const paidRes = await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: o.body.bill.totalFils });
    expect(paidRes.status).toBe(200);
    const total = o.body.bill.totalFils;
    const r1 = await refund(S.biz, o.body.bill.id, body([{ position: 0, qty: 1 }], Math.round(8000 * total / 16000)));
    expect(r1.status).toBe(201);
    await prisma.user.delete({ where: { id: c.user.id } });
    const kept = await prisma.bill.findUnique({ where: { id: o.body.bill.id } });
    expect(kept.customerId).toBeNull();
    expect(await prisma.billRefund.count({ where: { billId: o.body.bill.id } })).toBe(1);
    const before = await counts(S.bid);
    const r2 = await refund(S.biz, o.body.bill.id, body([{ position: 0, qty: 1 }], total - r1.body.refund.amountFils));
    expect(r2.status).toBe(201);
    expect(r2.body.bill.status).toBe('refunded');
    expect(r2.body.refund.loyaltyDelta).toBe(0);
    expect((await counts(S.bid)).entries).toBe(before.entries);
  });
});
