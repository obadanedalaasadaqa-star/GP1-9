// Phase 18: the app routes /api/user/loyalty (D3, D6), S49, S55.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell } = require('./posBillHelpers');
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
