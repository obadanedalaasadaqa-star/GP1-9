// Extra 3 (#26): the cash count. Expected = opening + cash sales - cash refunds since the last count, worked out
// from running totals. Owner only (S149), one business, append-only (S150).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(180_000);
let app;
const uuid = () => crypto.randomUUID();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getCounts = (who, from) => request(app).get('/api/pos/cash-counts').set(P.bearer(who.token)).query(from === undefined ? {} : { from });
const postCount = (who, body) => request(app).post('/api/pos/cash-counts').set(P.bearer(who.token)).send(body);
const refund = (S, id, qty, totalFils) => request(app).post(`/api/pos/bills/${id}/refund`)
  .set(P.bearer(S.biz.token)).send({ clientId: uuid(), lines: [{ position: 0, qty }], totalFils });
const nCounts = async (bid) => (await prisma.$queryRaw`SELECT count(*)::int AS n FROM nexus_cash_counts WHERE "businessId" = ${bid}`)[0].n;

// An approved business with one item priced [price], stocked. Returns the shop plus a `from` just before its first sale.
async function shop(price = 1000) {
  const S = await L.shop(app, { price });
  S.from = new Date(Date.now() - 60_000).toISOString();
  return S;
}
const cash = (S, qty = 1) => sell(app, S.till, payBody([line(S.item, qty)], { payment: { method: 'cash', tenderedFils: 100_000_000 } }));
const card = (S, qty = 1) => sell(app, S.till, payBody([line(S.item, qty)]));
// A body for the count that matches what the server shows right now.
async function body(S, over = {}) {
  const { current } = (await getCounts(S.biz, S.from)).body;
  const opening = over.openingFils ?? current.openingFils;
  return {
    clientId: uuid(), from: S.from, lastNumber: current.lastNumber, openingFils: opening, countedFils: opening,
    expectedFils: opening + current.salesFils - current.refundFils, ...over,
  };
}

beforeAll(() => { app = createApp({ rateLimit: false, testRoutes: true }); });
afterAll(async () => {
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

test('the plan example: two counts, an edited opening, the suggestion and the difference', async () => {
  const S = await shop();
  const a = await P.addItem(app, S.biz, { name: 'Big', priceFils: 308500 });
  const b = await P.addItem(app, S.biz, { name: 'Twelve', priceFils: 12000 });
  const c = await P.addItem(app, S.biz, { name: 'Twenty', priceFils: 20000 });
  for (const i of [a, b, c]) await restock(app, S.biz, i, 10);
  const pay = (i) => sell(app, S.till, payBody([line(i, 1)], { payment: { method: 'cash', tenderedFils: 1_000_000 } }));
  expect((await pay(a)).status).toBe(201);
  const twelve = (await pay(b)).body.bill;
  expect((await refund(S, twelve.id, 1, 12000)).status).toBe(201); // fully refunded: still in cash sales, its refund in cash refunds

  const first = await getCounts(S.biz, S.from);
  expect(first.body).toEqual({ current: { lastNumber: 0, sinceAt: S.from, openingFils: 0, salesFils: 320500, refundFils: 12000 }, counts: [] });
  const one = await postCount(S.biz, { clientId: uuid(), from: S.from, lastNumber: 0, openingFils: 50000, countedFils: 357750, expectedFils: 358500 });
  expect(one.status).toBe(201);
  expect(one.body.count).toMatchObject({
    number: 1, staffName: 'Lina Haddad', suggestedOpeningFils: null, openingFils: 50000, salesFils: 320500, refundFils: 12000,
    expectedFils: 358500, countedFils: 357750, differenceFils: -750,
  });
  expect(Object.keys(one.body.count).sort()).toEqual(['countedFils', 'createdAt', 'differenceFils', 'expectedFils', 'id', 'number', 'openingFils',
    'refundFils', 'salesFils', 'sinceAt', 'staffName', 'suggestedOpeningFils']);

  expect((await pay(c)).status).toBe(201);
  const next = (await getCounts(S.biz, S.from)).body;
  expect(next.current).toMatchObject({ lastNumber: 1, sinceAt: one.body.count.createdAt, openingFils: 357750, salesFils: 20000, refundFils: 0 });
  const two = await postCount(S.biz, { clientId: uuid(), from: S.from, lastNumber: 1, openingFils: 57750, countedFils: 77750, expectedFils: 77750 });
  expect(two.status).toBe(201);
  expect(two.body.count).toMatchObject({ number: 2, suggestedOpeningFils: 357750, openingFils: 57750, expectedFils: 77750, differenceFils: 0, sinceAt: one.body.count.createdAt });
  const list = (await getCounts(S.biz, S.from)).body.counts;
  expect(list.map((x) => [x.number, x.suggestedOpeningFils, x.openingFils])).toEqual([[2, 357750, 57750], [1, null, 50000]]);
  expect(list[0]).toEqual(two.body.count);
});

describe('S150 input', () => {
  let S;
  beforeAll(async () => { S = await shop(); await cash(S); });

  test.each([
    ['openingFils missing', { openingFils: undefined }], ['lastNumber missing', { lastNumber: undefined }], ['clientId missing', { clientId: undefined }],
    ['from missing', { from: undefined }], ['expectedFils missing', { expectedFils: undefined }], ['countedFils missing', { countedFils: undefined }],
    ['lastNumber -1', { lastNumber: -1 }], ['lastNumber 1.5', { lastNumber: 1.5 }], ['lastNumber "3"', { lastNumber: '3' }], ['lastNumber 2147483648', { lastNumber: 2147483648 }],
    ['clientId a number', { clientId: 5 }], ['clientId not a uuid', { clientId: 'nope' }], ['from not a date', { from: 'yesterday' }],
    ['from in the future', { from: new Date(Date.now() + 3_600_000).toISOString() }], ['from more than 400 days ago', { from: new Date(Date.now() - 401 * 86_400_000).toISOString() }],
    ['expectedFils 1.5', { expectedFils: 1.5 }], ['expectedFils a string', { expectedFils: '1000' }],
    ['unknown key', { extra: 1 }], ['suggestedOpeningFils in the body', { suggestedOpeningFils: 5 }],
  ])('%s is 400 and writes nothing', async (_n, over) => {
    const b = { ...(await body(S)), ...over };
    for (const k of Object.keys(b)) if (b[k] === undefined) delete b[k];
    const res = await postCount(S.biz, b);
    expect(res.status).toBe(400);
    expect(await nCounts(S.bid)).toBe(0);
  });

  test.each([['openingFils', -1], ['openingFils', 1.5], ['openingFils', '50000'], ['openingFils', 100_000_001], ['countedFils', -1], ['countedFils', 1.5],
    ['countedFils', '5'], ['countedFils', 100_000_001]])('%s %p is 400 and writes nothing', async (key, value) => {
    const res = await postCount(S.biz, { ...(await body(S)), [key]: value });
    expect(res.status).toBe(400);
    if (typeof value === 'number') expect(res.body.error).toBe('Enter the cash as an amount from 0 to 100,000 JD.');
    expect(await nCounts(S.bid)).toBe(0);
  });

  test('0 and 100000000 are accepted for both amounts', async () => {
    const zero = await body(S, { openingFils: 0, countedFils: 0 });
    expect((await postCount(S.biz, zero)).status).toBe(201);
    const big = await body(S, { openingFils: 100_000_000, countedFils: 100_000_000 });
    const res = await postCount(S.biz, big);
    expect(res.status).toBe(201);
    expect(res.body.count).toMatchObject({ openingFils: 100_000_000, countedFils: 100_000_000 });
  });
});

describe('what counts as cash', () => {
  test('a card sale and a card refund move nothing; a cash sale after a count lands in the next one', async () => {
    const S = await shop();
    const cardBill = (await card(S, 2)).body.bill;
    expect((await refund(S, cardBill.id, 1, 1000)).status).toBe(201);
    expect((await getCounts(S.biz, S.from)).body.current).toMatchObject({ salesFils: 0, refundFils: 0 });
    expect((await cash(S, 3)).status).toBe(201);
    const b1 = await body(S, { countedFils: 3000 });
    expect((await postCount(S.biz, b1)).body.count).toMatchObject({ number: 1, salesFils: 3000, differenceFils: 0 });
    expect((await getCounts(S.biz, S.from)).body.current).toMatchObject({ lastNumber: 1, salesFils: 0, openingFils: 3000 });
    await cash(S, 1);
    expect((await getCounts(S.biz, S.from)).body.current.salesFils).toBe(1000);
  });

  test('a bill from before `from` is in no count; a reward bill opened before a count and paid after it lands in the next', async () => {
    const S = await shop();
    await cash(S, 5); // before `from`
    await sleep(30);
    S.from = new Date().toISOString();
    await sleep(30);
    await cash(S, 1);
    expect((await getCounts(S.biz, S.from)).body.current.salesFils).toBe(1000);

    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 500 });
    const opened = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item, qty: 2, credit: 500 }));
    expect(opened.status).toBe(201); // opened (not paid) before the count
    const one = await postCount(S.biz, await body(S, { countedFils: 1000 }));
    expect(one.body.count).toMatchObject({ number: 1, salesFils: 1000 });
    await L.decide(app, c, opened.body.bill.id, true);
    const paid = await L.payOpen(app, S.till, opened.body.bill.id, { payment: { method: 'cash', tenderedFils: 5000 }, totalFils: 1500 });
    expect(paid.status).toBe(200);
    expect((await getCounts(S.biz, S.from)).body.current).toMatchObject({ lastNumber: 1, salesFils: 1500 }); // in the next count, once
  });
});

describe('count_changed (409) and replays', () => {
  test.each([
    ['a cash sale', async (S) => { await cash(S); }],
    ['a cash refund', async (S) => { await refund(S, S.bill.id, 1, 1000); }],
    ['another saved count', async (S) => { await postCount(S.biz, await body(S)); }],
  ])('%s while counting: 409 with the fresh figures, nothing written, even with an edited opening', async (_n, act) => {
    const S = await shop();
    S.bill = (await cash(S, 2)).body.bill;
    const stale = await body(S, { openingFils: 7000, countedFils: 1 }); // the owner edited the opening
    const before = await nCounts(S.bid);
    await act(S);
    const afterAct = await nCounts(S.bid);
    const res = await postCount(S.biz, stale);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'count_changed', error: 'Sales changed while you were counting. Check the expected cash again.' });
    expect(res.body.current).toMatchObject({ lastNumber: afterAct });
    expect(await nCounts(S.bid)).toBe(afterAct);
    expect(afterAct).toBeGreaterThanOrEqual(before);
  });

  test('a card sale in between is not a change; an edited opening alone never causes count_changed', async () => {
    const S = await shop();
    await cash(S);
    const b = await body(S, { openingFils: 4000, countedFils: 5000 });
    await card(S);
    expect((await postCount(S.biz, b)).status).toBe(201);
  });

  test('a cash sale and a cash refund of the same amount cancel out: the count saves with the server figures', async () => {
    const S = await shop();
    const bill = (await cash(S, 2)).body.bill;
    const b = await body(S); // sales 2000
    await cash(S, 1);
    await refund(S, bill.id, 1, 1000); // +1000 sales, -1000 net: expected unchanged
    const res = await postCount(S.biz, b);
    expect(res.status).toBe(201);
    expect(res.body.count).toMatchObject({ salesFils: 3000, refundFils: 1000, expectedFils: 2000 });
  });

  test('a replay is 200 with the FIRST count, even with an edited opening; nothing new is saved', async () => {
    const S = await shop();
    await cash(S);
    const b = await body(S, { countedFils: 900 });
    const first = await postCount(S.biz, b);
    expect(first.status).toBe(201);
    const replay = await postCount(S.biz, { ...b, openingFils: 9999, countedFils: 1 });
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({ count: first.body.count, replayed: true });
    expect(await nCounts(S.bid)).toBe(1);
  });

  test('lost reply: a new clientId with the old lastNumber and an edited opening is 409 and there is still one count', async () => {
    const S = await shop();
    await cash(S);
    const b = await body(S);
    expect((await postCount(S.biz, b)).status).toBe(201);
    const again = await postCount(S.biz, { ...b, clientId: uuid(), openingFils: 3000, expectedFils: b.expectedFils + 3000 });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('count_changed');
    expect(await nCounts(S.bid)).toBe(1);
  });

  test('two saves with different clientIds make two counts', async () => {
    const S = await shop();
    expect((await postCount(S.biz, await body(S))).body.count.number).toBe(1);
    expect((await postCount(S.biz, await body(S))).body.count.number).toBe(2);
  });

  test.each([['no cash sales waiting', false], ['cash sales waiting', true]])('two counts at once give one 201 and one 409 (%s)', async (_n, sales) => {
    const S = await shop();
    if (sales) await cash(S);
    const [x, y] = [await body(S), await body(S)];
    const sale = sales ? cash(S) : Promise.resolve();
    const res = await Promise.all([postCount(S.biz, x), postCount(S.biz, y), sale]);
    const statuses = res.slice(0, 2).map((r) => r.status).sort();
    expect(statuses).toEqual(sales ? expect.arrayContaining([409]) : [201, 409]);
    expect(await nCounts(S.bid)).toBeLessThanOrEqual(1);
    expect(await nCounts(S.bid)).toBe(res.slice(0, 2).filter((r) => r.status === 201).length);
  });

  test('two identical posts at once are one count and one replay', async () => {
    const S = await shop();
    const b = await body(S);
    const res = await Promise.all([postCount(S.biz, b), postCount(S.biz, b)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await nCounts(S.bid)).toBe(1);
  });
});

describe('S149 scope, S150 append-only, S149 limit', () => {
  test('a cashier is 403 on both routes', async () => {
    const S = await shop();
    expect((await getCounts(S.till, S.from)).status).toBe(403);
    expect((await postCount(S.till, await body(S))).status).toBe(403);
  });

  test('another business sees nothing, and owner B reusing owner A\'s clientId gets a new count of B\'s own', async () => {
    const A = await shop();
    const B = await shop();
    await cash(A, 4);
    const sentA = await body(A);
    const a = await postCount(A.biz, sentA);
    expect(a.status).toBe(201);
    expect((await getCounts(B.biz, B.from)).body).toMatchObject({ current: { lastNumber: 0, salesFils: 0 }, counts: [] });
    const b = await postCount(B.biz, { ...(await body(B)), clientId: sentA.clientId });
    expect(b.status).toBe(201);
    expect(b.body.count.id).not.toBe(a.body.count.id);
    expect(b.body.count.salesFils).toBe(0);
  });

  test('a saved count cannot be updated, and a business with a count can still be deleted', async () => {
    const S = await shop();
    const res = await postCount(S.biz, await body(S));
    await expect(prisma.$executeRaw`UPDATE nexus_cash_counts SET "countedFils" = 1 WHERE id = ${res.body.count.id}`).rejects.toThrow(/append-only/);
    await P.cleanupPos();
    expect(await nCounts(S.bid)).toBe(0);
  });

  test('a limiter on the POST too: with posDashboard at 2, the 3rd POST is 429', async () => {
    const limited = createApp({ rateLimit: { posDashboard: { limit: 2 } }, testRoutes: true });
    const S = await shop();
    const send = () => request(limited).post('/api/pos/cash-counts').set(P.bearer(S.biz.token)).send({});
    expect((await send()).status).toBe(400);
    expect((await send()).status).toBe(400);
    expect((await send()).status).toBe(429);
  });
});
