// Phase 17: the new limiters (S34, S35, S36, S38) on a mini Express app, no DB.
const express = require('express');
const request = require('supertest');
const { makeLimiters, DEFAULT_LIMITS } = require('../../src/lib/rateLimit');

function miniApp(limiter, { user = false } = {}) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.get('x-staff')) req.staff = { id: req.get('x-staff'), businessId: req.get('x-business') };
    if (user) req.userId = req.get('x-user');
    next();
  });
  app.post('/w', limiter, (req, res) => res.status(Number(req.get('x-reply') ?? 200)).json({ ok: true }));
  return app;
}
const post = (app, headers, body = {}, ip = '203.0.113.1') => request(app).post('/w').set({ 'X-Forwarded-For': ip, ...headers }).send(body);

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

test('the planned numbers', () => {
  expect(DEFAULT_LIMITS.posEmailCopy).toMatchObject({ byBusiness: true, limit: 50, windowMs: 24 * 3600 * 1000 });
  expect(DEFAULT_LIMITS.posCatalog).toMatchObject({ byStaff: true, limit: 30, windowMs: 10 * 60 * 1000 });
  expect(DEFAULT_LIMITS.posDashboard).toMatchObject({ byStaff: true, limit: 30, windowMs: 10 * 60 * 1000 });
  expect(DEFAULT_LIMITS.posCustomer).toMatchObject({ byStaff: true, limit: 30, windowMs: 60 * 1000 });
  expect(DEFAULT_LIMITS.claimIp).toMatchObject({ byUser: false, limit: 30, windowMs: 15 * 60 * 1000 });
  expect(DEFAULT_LIMITS.claim).toMatchObject({ byUser: true, limit: 10, windowMs: 15 * 60 * 1000 });
});

test('S34: posEmailCopy is keyed by business and skips bills without emailCopy', async () => {
  const app = miniApp(makeLimiters({ posEmailCopy: { limit: 1 } }).posEmailCopy);
  const h = (staff, biz) => ({ 'x-staff': staff, 'x-business': biz });
  for (let i = 0; i < 4; i++) expect((await post(app, h('s1', 'b1'), { emailCopy: false })).status).toBe(200); // not counted
  expect((await post(app, h('s1', 'b1'), { emailCopy: true })).status).toBe(200);
  const blocked = await post(app, h('s2', 'b1'), { emailCopy: true }); // another cashier, same business
  expect(blocked.status).toBe(429);
  expect(blocked.body.error).toMatch(/Too many email copies today/);
  expect((await post(app, h('s3', 'b2'), { emailCopy: true })).status).toBe(200);
  expect((await post(app, h('s1', 'b1'), { emailCopy: false })).status).toBe(200); // a bill without a copy still goes through
});

test('S35: posCatalog is keyed by staff', async () => {
  const app = miniApp(makeLimiters({ posCatalog: { limit: 1 } }).posCatalog);
  expect((await post(app, { 'x-staff': 's1', 'x-business': 'b1' })).status).toBe(200);
  expect((await post(app, { 'x-staff': 's1', 'x-business': 'b1' })).status).toBe(429);
  expect((await post(app, { 'x-staff': 's2', 'x-business': 'b1' })).status).toBe(200);
});

test('S69: posDashboard is keyed by staff', async () => {
  const app = miniApp(makeLimiters({ posDashboard: { limit: 1 } }).posDashboard);
  expect((await post(app, { 'x-staff': 's1', 'x-business': 'b1' })).status).toBe(200);
  expect((await post(app, { 'x-staff': 's1', 'x-business': 'b1' })).status).toBe(429);
  expect((await post(app, { 'x-staff': 's2', 'x-business': 'b1' })).status).toBe(200);
});

test('S36: posCustomer counts every request, errors included', async () => {
  const app = miniApp(makeLimiters({ posCustomer: { limit: 2 } }).posCustomer);
  const h = { 'x-staff': 's1', 'x-business': 'b1', 'x-reply': '404' };
  expect((await post(app, h)).status).toBe(404);
  expect((await post(app, h)).status).toBe(404);
  expect((await post(app, h)).status).toBe(429);
});

test('S38: claimIp and claim count every request, 404s included', async () => {
  const ip = miniApp(makeLimiters({ claimIp: { limit: 2 } }).claimIp);
  const h = { 'x-reply': '404' };
  expect([(await post(ip, h)).status, (await post(ip, h)).status, (await post(ip, h)).status]).toEqual([404, 404, 429]);
  const user = miniApp(makeLimiters({ claim: { limit: 1 } }).claim, { user: true });
  expect((await post(user, { ...h, 'x-user': 'u1' })).status).toBe(404);
  expect((await post(user, { ...h, 'x-user': 'u1' })).status).toBe(429);
  expect((await post(user, { ...h, 'x-user': 'u2' })).status).toBe(404);
});

test('S56: posRedeem is keyed by staff and counts only bodies with redeem', async () => {
  const app = miniApp(makeLimiters({ posRedeem: { limit: 1 } }).posRedeem);
  const h = (staff) => ({ 'x-staff': staff, 'x-business': 'b1' });
  for (let i = 0; i < 4; i++) expect((await post(app, h('s1'), { clientId: 'x' })).status).toBe(200); // not counted
  expect((await post(app, h('s1'), { redeem: { rewardId: 'r' } })).status).toBe(200);
  expect((await post(app, h('s1'), { redeem: { rewardId: 'r' } })).status).toBe(429);
  expect((await post(app, h('s2'), { redeem: { rewardId: 'r' } })).status).toBe(200); // another cashier has their own count
});
