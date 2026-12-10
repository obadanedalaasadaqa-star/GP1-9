// Phase 22: POST /api/pos/ai/report (D1, S89, S91, S94). fakeAi only: no real model call.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');
const { makeFakeAi, json, wait } = require('./fakeAi');
const { TEXTS } = require('../src/lib/ai');

jest.setTimeout(180_000);
const ai = makeFakeAi();
const app = createApp({ rateLimit: false, aiClient: ai.client });
const report = (who, body = { period: '1m' }, a = app, headers = {}) =>
  request(a).post('/api/pos/ai/report').set(P.bearer(who.token)).set(headers).send(body);
const usage = (bid) => prisma.$queryRaw`SELECT kind, count, "inputTokens" FROM nexus_business_ai_usage WHERE "businessId" = ${bid}`;
const sale = (shop, item = shop.item, qty = 2) => sell(app, shop.till, payBody([line(item, qty)]));
const sales = async (shop, n) => { for (let i = 0; i < n; i++) await sale(shop); };
const facts = (i = 0) => JSON.parse(ai.seen[i].messages[0].content);
// The model quotes the net it was given.
const good = (req) => {
  const f = JSON.parse(req.messages[0].content);
  return json({ headline: `Net sales were ${f.net} JD.`, narrative: `You had ${f.bills} bills this month.`, tips: ['Restock your best seller.'] });
};

let A; let B; let cust;
beforeAll(async () => {
  A = await L.shop(app);
  B = await L.shop(app);
  await prisma.businessStaff.update({ where: { id: A.till.staff.id }, data: { lastName: 'Lastmarker' } });
  const zz = await P.addItem(app, B.biz, { name: 'ZZ-B-ONLY', priceFils: 7000 });
  await restock(app, B.biz, zz, 10);
  await sale(B, zz, 3);
  await sales(A, 4); // 4 bills x 16.000
  cust = await L.customer(app);
  await L.givePoints(A.bid, cust.user.id, 10);
});
afterAll(async () => { await P.cleanupPos(); await cleanup(); });
beforeEach(() => {
  ai.reset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('D1 happy path: the facts equal the dashboard numbers for the same bounds, one report slot used', async () => {
  ai.always(good);
  const res = await report(A.biz);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({
    status: 'ready', headline: 'Net sales were 64.000 JD.', tips: ['Restock your best seller.'], remainingToday: 9,
    period: { from: expect.stringMatching(/^\d{4}-\d{2}-01$/), to: expect.any(String), soFar: true },
  });
  const f = facts();
  const dash = await request(app).get('/api/pos/dashboard').set(P.bearer(A.biz.token))
    .query({ bounds: `${new Date(Date.now() - 86400_000 * 40).toISOString()},${new Date(Date.now() + 3600_000).toISOString()}` });
  expect(f.net).toBe((dash.body.sales.netFils / 1000).toFixed(3));
  expect(f).toMatchObject({ previousNet: '0.000', change: 'new', currency: 'JD' });
  const [row] = await usage(A.bid);
  expect(row.kind).toBe('biz_report');
  expect(Number(row.count)).toBe(1);
  expect(row.inputTokens).toBeGreaterThan(0);
});

test('fewer than 3 bills: not_enough_data, no model call and no usage row', async () => {
  const shop = await L.shop(app);
  await sales(shop, 2);
  const res = await report(shop.biz);
  expect(res.body).toMatchObject({ status: 'not_enough_data', bills: 2, minBills: 3, period: { soFar: true } });
  expect(ai.create).not.toHaveBeenCalled();
  expect(await usage(shop.bid)).toHaveLength(0);
});

test('isolation: B\'s items never reach A\'s facts', async () => {
  ai.always(good);
  await report(A.biz);
  expect(JSON.stringify(ai.seen)).not.toContain('ZZ-B-ONLY');
  expect(JSON.stringify(ai.seen)).toContain('Dog food');
});

test('gates: cashier, pending, suspended, unverified, no token never reach the model; the cap is 429', async () => {
  const pending = await P.ownerReady(app);
  const suspended = await L.shop(app);
  await P.setStatus(suspended.bid, 'suspended');
  const unverified = await P.registerBusiness(app);
  expect((await report(A.till)).body.code).toBe('owner_only');
  expect((await report(pending)).body).toEqual({ error: 'Ask AI opens once Nexus approves this business.', code: 'not_active' });
  expect((await report(suspended.biz)).body.code).toBe('suspended');
  expect((await report(unverified)).body.code).toBe('unverified');
  expect((await request(app).post('/api/pos/ai/report').send({ period: '1m' })).status).toBe(401);
  expect(ai.create).not.toHaveBeenCalled();

  const shop = await L.shop(app);
  await sales(shop, 3);
  const capped = createApp({ rateLimit: false, aiClient: ai.client, aiCaps: { business: { reportPerDay: 1 } } });
  ai.always(good);
  expect((await report(shop.biz, { period: '1m' }, capped)).status).toBe(200);
  const second = await report(shop.biz, { period: '1m' }, capped);
  expect(second.status).toBe(429);
  expect(second.body.error).toBe("This business has reached today's limit of AI reports. Try again tomorrow.");
});

test('no key is 503; a bad period or time zone is 400 (Arabic text on request)', async () => {
  expect((await report(A.biz, { period: '1m' }, createApp({ rateLimit: false, aiClient: null }))).status).toBe(503);
  const bad = await report(A.biz, { period: '2m' });
  expect(bad.status).toBe(400);
  expect((await report(A.biz, { period: '2m' }, app, { 'Accept-Language': 'ar' })).body.error).not.toBe(bad.body.error);
  expect((await report(A.biz, { period: '1m', tzOffsetMinutes: 'x' })).status).toBe(400);
  expect(ai.create).not.toHaveBeenCalled();
});

test('two parallel identical requests share one model call and one slot', async () => {
  ai.always(async (req) => { await wait(150); return good(req); });
  const shop = await L.shop(app);
  await sales(shop, 3);
  const [a, b] = await Promise.all([report(shop.biz), report(shop.biz)]);
  expect([a.status, b.status]).toEqual([200, 200]);
  expect(ai.create).toHaveBeenCalledTimes(1);
  expect(Number((await usage(shop.bid))[0].count)).toBe(1);
});

test('the guard: an invented number is 502 and the paid tokens are recorded', async () => {
  const shop = await L.shop(app);
  await sales(shop, 3);
  ai.always(() => json({ headline: 'You sold 777 JD.', narrative: 'Great month.', tips: ['Keep going.'] }));
  const res = await report(shop.biz);
  expect(res.status).toBe(502);
  expect(res.body.error).toBe(TEXTS.report.failed);
  expect((await usage(shop.bid))[0].inputTokens).toBeGreaterThan(0);
});

test('S89: first name only; no ids, code, storeId or customer data reach the provider', async () => {
  ai.always(good);
  await report(A.biz);
  const dump = JSON.stringify(ai.seen);
  expect(dump).toContain('Sami');
  const store = await prisma.business.findUnique({ where: { id: A.bid }, select: { storeId: true } });
  for (const secret of ['Lastmarker', A.bid, A.biz.business.code, store.storeId, A.till.staff.id, A.biz.staff.id, A.item.id, cust.user.id, cust.user.email]) {
    expect(dump).not.toContain(secret);
  }
});

test('S91: two businesses with identical facts report in parallel: 2 model calls, one usage row each', async () => {
  const x = await L.shop(app);
  const y = await L.shop(app);
  await sales(x, 3);
  await sales(y, 3);
  ai.always(async (req) => { await wait(150); return good(req); });
  const [rx, ry] = await Promise.all([report(x.biz), report(y.biz)]);
  expect([rx.status, ry.status]).toEqual([200, 200]);
  expect(ai.create).toHaveBeenCalledTimes(2);
  expect(await usage(x.bid)).toHaveLength(1);
  expect(await usage(y.bid)).toHaveLength(1);
});

test('S94: the burst limiter answers before any aggregate, on a business with too few bills', async () => {
  const limited = createApp({ rateLimit: { posAiReport: { limit: 2 } }, aiClient: ai.client });
  const shop = await L.shop(app);
  await sales(shop, 1);
  for (let i = 0; i < 2; i++) expect((await report(shop.biz, { period: '1m' }, limited)).body.status).toBe('not_enough_data');
  const third = await report(shop.biz, { period: '1m' }, limited);
  expect(third.status).toBe(429);
  expect(third.body.error).toBe('Too many reports. Try again in a few minutes.');
  expect(ai.create).not.toHaveBeenCalled();
});
