// Phase 18: the app routes /api/user/loyalty (D3, D6), S49, S55.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock } = require('./posBillHelpers');
const { pointsForReceipts } = require('../src/lib/loyaltyQueries');
const L = require('./loyaltyHelpers');

jest.setTimeout(120_000);
let app, S, c, reward, item;
const FORBIDDEN = ['customerId', 'staffId', 'clientId', 'serialNumber', 'email', 'loyaltyPoints', 'claimCodeHash', 'storeId', 'password', 'tokenVersion'];
const get = (path, token = c.token) => request(app).get(`/api/user/loyalty${path}`).set(L.auth(token));

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true });
  S = await L.shop(app);
  c = await L.customer(app);
  await L.givePoints(S.bid, c.user.id, 50);
  reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
  item = await L.addReward(app, S.biz, { kind: 'item', pointsCost: 30, itemId: S.item.id });
  const archived = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 5, valueFils: 100 });
  await request(app).patch(`/api/pos/rewards/${archived.id}`).set(P.bearer(S.biz.token)).send({ active: false });
});
afterAll(async () => { await P.cleanupPos(); await cleanup(); });

test('cards: only the user\'s businesses, active rewards only, a suspended business shows active false; no forbidden keys (S55)', async () => {
  const other = await L.customer(app);
  expect((await get('', other.token)).body.cards).toEqual([]);
  const res = await get('');
  expect(res.status).toBe(200);
  const [card] = res.body.cards;
  expect(card).toMatchObject({ businessId: S.bid, name: 'Test Mart', specialty: 'Pet shop', active: true, points: 50 });
  expect(card.rewards.map((r) => r.pointsCost)).toEqual([10, 30]);
  expect(card.rewards[1].itemName).toBe('Dog food');
  for (const k of FORBIDDEN) expect(P.allKeys(res.body).has(k)).toBe(false);
  await prisma.business.update({ where: { id: S.bid }, data: { status: 'suspended' } });
  expect((await get('')).body.cards[0]).toMatchObject({ active: false, points: 50 });
  await prisma.business.update({ where: { id: S.bid }, data: { status: 'active' } });
});

test('requests list only own pending unexpired; decide: 404 trio byte-identical, closed, expired, decline cancels the bill', async () => {
  const body = L.openBody({ customer: c, reward, item: S.item });
  const o = await sell(app, S.till, body);
  const id = o.body.bill.id;
  const list = await get('/requests');
  expect(list.body.requests).toHaveLength(1);
  expect(list.body.requests[0]).toMatchObject({ id, businessName: 'Test Mart', points: 10, balance: 50, totalFils: 7000, kind: 'credit' });
  for (const k of FORBIDDEN) expect(P.allKeys(list.body).has(k)).toBe(false);
  const stranger = await L.customer(app);
  expect((await get('/requests', stranger.token)).body.requests).toEqual([]);

  const d = (who, rid, b = { approve: true }) => request(app).post(`/api/user/loyalty/requests/${rid}`).set(L.auth(who.token)).send(b);
  const a = await d(stranger, id);
  const b = await d(c, '00000000-0000-4000-8000-000000000000');
  const bad = await d(c, 'not-a-uuid');
  expect(a.status).toBe(404);
  expect([b.text, bad.text]).toEqual([a.text, a.text]);
  expect((await d(c, id, { approve: 'yes' })).status).toBe(400);

  expect((await d(c, id, { approve: false })).body).toEqual({ status: 'declined' });
  const bill = await prisma.bill.findUnique({ where: { id }, include: { lines: true } });
  expect(bill).toMatchObject({ status: 'cancelled', approval: 'declined' });
  expect(bill.lines.every((l) => l.voided)).toBe(true);
  const second = await d(c, id);
  expect(second.status).toBe(409);
  expect(second.body.code).toBe('closed');
  expect((await get('/requests')).body.requests).toEqual([]);

  const o2 = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
  await prisma.$executeRaw`UPDATE nexus_bills SET "approvalUntil" = NOW() - interval '1 second' WHERE id = ${o2.body.bill.id}`;
  expect((await get('/requests')).body.requests).toEqual([]);
  expect((await d(c, o2.body.bill.id)).body.code).toBe('expired');
});

test('S55: a staff token gets 401 on all three routes; a decide never logs the serial or first name', async () => {
  const t = S.till.token;
  expect((await get('', t)).status).toBe(401);
  expect((await get('/requests', t)).status).toBe(401);
  expect((await request(app).post('/api/user/loyalty/requests/x').set(L.auth(t)).send({ approve: true })).status).toBe(401);
  const logs = [];
  const spies = ['log', 'error', 'warn', 'info'].map((m) => jest.spyOn(console, m).mockImplementation((...a) => logs.push(a)));
  await prisma.$executeRaw`UPDATE nexus_bills SET status = 'cancelled' WHERE "customerId" = ${c.user.id} AND status = 'open'`;
  const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
  await request(app).post(`/api/user/loyalty/requests/${o.body.bill.id}`).set(L.auth(c.token)).send({ approve: true });
  spies.forEach((s) => s.mockRestore());
  expect(JSON.stringify(logs)).not.toContain(c.user.serialNumber);
  expect(JSON.stringify(logs)).not.toContain(c.user.firstName);
});

test('the loyalty limiter gives 429', async () => {
  const lim = createApp({ rateLimit: { loyalty: { limit: 2 } }, testRoutes: true });
  const g = () => request(lim).get('/api/user/loyalty').set(L.auth(c.token));
  await g(); await g();
  expect((await g()).status).toBe(429);
});

test('S168: history: newest first, signed as stored, 100 at most, four keys, own rows only, one 404 body, staff token 401', async () => {
  const a = await L.customer(app);
  const b = await L.customer(app);
  const other = await L.shop(app); // a shop where only b has points
  await L.givePoints(S.bid, a.user.id, 5);
  await prisma.$executeRaw`INSERT INTO nexus_loyalty_entries ("businessId", "userId", kind, points, "createdAt") VALUES (${S.bid}, ${a.user.id}, 'redeem', -3, NOW() + interval '1 minute')`;
  await prisma.$executeRaw`INSERT INTO nexus_loyalty_entries ("businessId", "userId", kind, points, "createdAt") VALUES (${S.bid}, ${a.user.id}, 'refund', -1, NOW() + interval '2 minutes')`;
  await L.givePoints(S.bid, b.user.id, 7);
  await L.givePoints(other.bid, b.user.id, 9);
  const h = (id, who = a) => request(app).get(`/api/user/loyalty/${id}/history`).set(L.auth(who.token));

  const mine = await h(S.bid);
  expect(mine.status).toBe(200);
  expect(mine.body.entries.map((e) => [e.kind, e.points])).toEqual([['refund', -1], ['redeem', -3], ['earn', 5]]);
  for (const e of mine.body.entries) expect(Object.keys(e).sort()).toEqual(['createdAt', 'id', 'kind', 'points']);
  expect((await h(S.bid, b)).body.entries.map((e) => e.points)).toEqual([7]);

  // an account with no entries is 200 and empty; no account, an unknown business and a bad id share one 404
  await prisma.$executeRaw`INSERT INTO nexus_loyalty_accounts ("businessId", "userId", balance) VALUES (${other.bid}, ${a.user.id}, 0)`;
  expect((await h(other.bid)).body).toEqual({ entries: [] });
  const c = await L.customer(app);
  const bodies = [];
  for (const id of [S.bid, '00000000-0000-4000-8000-000000000000', 'abc']) {
    const r = await h(id, c);
    expect(r.status).toBe(404);
    bodies.push(r.text);
  }
  expect(new Set(bodies).size).toBe(1);
  expect((await request(app).get(`/api/user/loyalty/${S.bid}/history`).set(L.auth(S.till.token))).status).toBe(401);

  // at most the newest 100
  await prisma.$executeRaw`INSERT INTO nexus_loyalty_entries ("businessId", "userId", kind, points) SELECT ${S.bid}, ${b.user.id}, 'earn', 1 FROM generate_series(1, 120)`;
  expect((await h(S.bid, b)).body.entries).toHaveLength(100);
});

// Extra 1: storePoints on GET /api/user/receipts (S118, S119).
describe('storePoints on the receipt list', () => {
  const buy = (who, qty = 1, item = S.item) => sell(app, S.till, payBody([line(item, qty)], { customerCode: who.user.serialNumber }));
  const list = async (who) => (await request(app).get('/api/user/receipts').set(L.auth(who.token))).body;

  test('a paid bill gives earned and balance, a second sale moves the balance on the first receipt, a zero-point bill gives null', async () => {
    const u = await L.customer(app);
    expect((await buy(u)).status).toBe(201);
    let rows = await list(u);
    expect(rows[0].storePoints).toEqual({ earned: 8, spent: 0, refunded: 0, balance: 8 });
    expect((await buy(u, 2)).status).toBe(201);
    rows = await list(u);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.storePoints.balance)).toEqual([24, 24]);
    const cheap = await P.addItem(app, S.biz, { name: 'Gum', priceFils: 500 });
    await restock(app, S.biz, cheap, 10);
    expect((await buy(u, 1, cheap)).status).toBe(201);
    rows = await list(u);
    expect(rows[0].storePoints).toBeNull();
    expect(rows[1].storePoints.balance).toBe(24);
  });

  test('S118: two customers at one business with different balances each see only their own, and rows are not duplicated', async () => {
    const a = await L.customer(app);
    const b = await L.customer(app);
    await buy(a); await buy(b);
    await L.givePoints(S.bid, b.user.id, 100);
    const ra = await list(a); const rb = await list(b);
    expect(ra).toHaveLength(1); expect(rb).toHaveLength(1);
    expect(ra[0].storePoints.balance).toBe(8);
    expect(rb[0].storePoints.balance).toBe(108);
    expect(await pointsForReceipts(b.user.id, [ra[0].id])).toEqual([]);
    expect(JSON.stringify(ra)).not.toContain('108');
  });

  test('a reward bill shows the spent points; S119: exactly four numbers', async () => {
    const u = await L.customer(app);
    await L.givePoints(S.bid, u.user.id, 100);
    const o = await sell(app, S.till, L.openBody({ customer: u, reward, item: S.item }));
    await L.decide(app, u, o.body.bill.id, true);
    expect((await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: o.body.bill.totalFils })).status).toBe(200);
    const sp = (await list(u))[0].storePoints;
    expect(Object.keys(sp).sort()).toEqual(['balance', 'earned', 'refunded', 'spent']);
    expect(sp).toMatchObject({ earned: 7, spent: 10, refunded: 0, balance: 97 });
    for (const v of Object.values(sp)) expect(typeof v).toBe('number');
  });

  test('an own receipt gives null', async () => {
    const u = await L.customer(app);
    const res = await request(app).post('/api/user/receipts').set(L.auth(u.token)).send({ kind: 'amount', storeName: 'Mine', category: 'Food', totalAmount: 5 });
    expect(res.status).toBe(201);
    expect((await list(u))[0].storePoints).toBeNull();
  });
});
