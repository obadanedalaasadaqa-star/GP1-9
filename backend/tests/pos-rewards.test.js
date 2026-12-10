// Phase 18: rewards CRUD and the earn rule (D1, D2), S57.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const { createApp } = require('../src/app');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(120_000);
let app, A, B, itemB;
const post = (who, body) => request(app).post('/api/pos/rewards').set(P.bearer(who.token)).send(body);

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true, posCaps: { rewards: 2 } });
  A = await L.shop(app);
  B = await L.shop(app);
  itemB = B.item;
});
afterAll(async () => { await P.cleanupPos(); await cleanup(); });

test('owner CRUD; cashier reads active only and cannot write; archive keeps the row', async () => {
  const credit = await post(A.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
  expect(credit.status).toBe(201);
  expect(credit.body.reward).toMatchObject({ kind: 'credit', pointsCost: 10, valueFils: 1000, item: null, active: true });
  const item = await post(A.biz, { kind: 'item', pointsCost: 25, itemId: A.item.id });
  expect(item.body.reward.item).toMatchObject({ id: A.item.id, name: 'Dog food' });

  expect((await post(A.till, { kind: 'credit', pointsCost: 1, valueFils: 1 })).status).toBe(403);
  const patch = (who, id, b) => request(app).patch(`/api/pos/rewards/${id}`).set(P.bearer(who.token)).send(b);
  expect((await patch(A.till, credit.body.reward.id, { active: false })).status).toBe(403);

  expect((await patch(A.biz, credit.body.reward.id, { pointsCost: 12 })).body.reward.pointsCost).toBe(12);
  expect((await patch(A.biz, item.body.reward.id, { valueFils: 5 })).status).toBe(400);
  expect((await patch(A.biz, credit.body.reward.id, {})).body.error).toBe('Nothing to change.');
  expect((await patch(A.biz, credit.body.reward.id, { active: false })).body.reward.active).toBe(false);

  const cashier = await request(app).get('/api/pos/rewards').set(P.bearer(A.till.token));
  expect(cashier.body.rewards.map((r) => r.id)).toEqual([item.body.reward.id]);
  const all = await request(app).get('/api/pos/rewards?all=1').set(P.bearer(A.biz.token));
  expect(all.body.rewards).toHaveLength(2);
  expect((await request(app).get('/api/pos/rewards?all=1').set(P.bearer(A.till.token))).status).toBe(403);
});

test('S57: the third reward is refused at a cap of 2; an item of another business is 404', async () => {
  expect((await post(A.biz, { kind: 'credit', pointsCost: 1, valueFils: 1 })).status).toBe(409);
  const r = await post(B.biz, { kind: 'credit', pointsCost: 1, valueFils: 1 });
  expect((await post(B.biz, { kind: 'credit', pointsCost: 2, valueFils: 1 })).status).toBe(201);
  expect((await post(B.biz, { kind: 'credit', pointsCost: 3, valueFils: 1 })).body.code).toBe('reward_cap');
  expect(r.status).toBe(201);
  const other = await post(A.biz, { kind: 'item', pointsCost: 1, itemId: itemB.id });
  expect(other.status).toBe(404);
});

test('business B cannot read or patch A\'s reward (byte-identical 404)', async () => {
  const [rA] = (await request(app).get('/api/pos/rewards?all=1').set(P.bearer(A.biz.token))).body.rewards;
  const a = await request(app).patch(`/api/pos/rewards/${rA.id}`).set(P.bearer(B.biz.token)).send({ active: false });
  const b = await request(app).patch('/api/pos/rewards/00000000-0000-4000-8000-000000000000').set(P.bearer(B.biz.token)).send({ active: false });
  expect(a.status).toBe(404);
  expect(a.text).toBe(b.text);
  const listB = (await request(app).get('/api/pos/rewards?all=1').set(P.bearer(B.biz.token))).body.rewards;
  expect(listB.some((r) => r.id === rA.id)).toBe(false);
});

test('the earn rule is set through PATCH /business and shows in /me', async () => {
  const patch = (b) => request(app).patch('/api/pos/business').set(P.bearer(A.biz.token)).send(b);
  const ok = await patch({ loyaltyEarnPoints: 2, loyaltyEarnPerJd: 5 });
  expect(ok.body.business).toMatchObject({ loyaltyEarnPoints: 2, loyaltyEarnPerJd: 5 });
  const me = await request(app).get('/api/pos/me').set(P.bearer(A.biz.token));
  expect(me.body.business).toMatchObject({ loyaltyEarnPoints: 2, loyaltyEarnPerJd: 5 });
  expect((await patch({ loyaltyEarnPoints: 1001 })).status).toBe(400);
  expect((await patch({ loyaltyEarnPerJd: 0 })).status).toBe(400);
  expect((await patch({ loyaltyEarnPoints: 0 })).body.business.loyaltyEarnPoints).toBe(0);
});

test('a reward can be a free service (Phase 21)', async () => {
  const shop = await L.shop(app);
  const svc = await P.addItem(app, shop.biz, { name: 'Car wash', priceFils: 3000, kind: 'service' });
  const res = await post(shop.biz, { kind: 'item', pointsCost: 50, itemId: svc.id });
  expect(res.status).toBe(201);
  expect(res.body.reward.item).toMatchObject({ id: svc.id, name: 'Car wash' });
});
