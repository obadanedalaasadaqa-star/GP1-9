// Phase 16, T14: POS limiters (S10a, S16, S24, S27) on a mini Express app, no DB.
const express = require('express');
const request = require('supertest');
const { makeLimiters, DEFAULT_LIMITS } = require('../../src/lib/rateLimit');

// req.staff / req.business from headers, like posAuth would set them.
function miniApp(limiter) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.get('x-staff')) {
      req.staff = { id: req.get('x-staff'), businessId: req.get('x-business') };
      req.business = { status: req.get('x-status') ?? 'pending' };
    }
    next();
  });
  app.post('/w', limiter, (req, res) => res.status(Number(req.get('x-reply') ?? 200)).json({ ok: true }));
  return app;
}
const write = (app, staff, business, status = 'pending', ip = '203.0.113.1') => request(app).post('/w')
  .set({ 'x-staff': staff, 'x-business': business, 'x-status': status, 'X-Forwarded-For': ip });

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

test('the POS limiters exist with the planned keys', () => {
  const l = makeLimiters();
  for (const k of ['posRegister', 'posRegisterEmail', 'posLogin', 'posSendCode', 'posVerifyCode', 'posWrite', 'posWriteDay', 'posAiChat', 'posAiReport', 'adminKey', 'adminDashboard']) {
    expect(typeof l[k]).toBe('function');
  }
  expect(DEFAULT_LIMITS.posRegisterEmail).toMatchObject({ byEmail: true, limit: 3, windowMs: 24 * 3600 * 1000 });
  expect(DEFAULT_LIMITS.posWriteDay).toMatchObject({ byBusiness: true, limit: 2000 });
  for (const k of ['posAiChat', 'posAiReport']) expect(DEFAULT_LIMITS[k]).toMatchObject({ byStaff: true, limit: 10, windowMs: 10 * 60 * 1000 });
  expect(DEFAULT_LIMITS.adminDashboard).toMatchObject({ byAdmin: true, limit: 30, windowMs: 10 * 60 * 1000 });
  expect(DEFAULT_LIMITS.posWrite).toMatchObject({ byStaff: true, limit: 120, windowMs: 60 * 1000 });
  // S27: IP only (no per-account key) and failures only.
  expect(DEFAULT_LIMITS.posLogin).toMatchObject({ byUser: false, skipSuccessfulRequests: true });
  expect(DEFAULT_LIMITS.posLogin.byEmail).toBeUndefined();
  expect(DEFAULT_LIMITS.posLogin.byStaff).toBeUndefined();
});

test('posWriteDay: one bucket per pending business; other businesses and active ones are not blocked; log has staff=', async () => {
  const app = miniApp(makeLimiters({ posWriteDay: { limit: 1 } }).posWriteDay);
  expect((await write(app, 's1', 'b1')).status).toBe(200);
  const blocked = await write(app, 's2', 'b1');
  expect(blocked.status).toBe(429);
  expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^\[rate-limit\] posWriteDay blocked .* staff=s2$/));
  expect((await write(app, 's3', 'b2')).status).toBe(200);
  for (let i = 0; i < 5; i++) expect((await write(app, 's4', 'b3', 'active')).status).toBe(200);
});

test('posWrite is keyed by staff member', async () => {
  const app = miniApp(makeLimiters({ posWrite: { limit: 1 } }).posWrite);
  expect((await write(app, 's1', 'b1', 'active')).status).toBe(200);
  expect((await write(app, 's1', 'b1', 'active')).status).toBe(429);
  expect((await write(app, 's2', 'b1', 'active')).status).toBe(200);
});

test('posRegisterEmail is keyed by email: one email on two IPs shares a bucket, another email does not', async () => {
  const app = miniApp(makeLimiters({ posRegisterEmail: { limit: 1 } }).posRegisterEmail);
  const reg = (email, ip) => request(app).post('/w').set('X-Forwarded-For', ip).send({ email });
  expect((await reg('a@nexus.test', '203.0.113.1')).status).toBe(200);
  expect((await reg(' A@nexus.test ', '198.51.100.7')).status).toBe(429);
  expect((await reg('b@nexus.test', '203.0.113.1')).status).toBe(200);
});

test('posLogin: IP only (two usernames share a bucket) and only failures count', async () => {
  const app = miniApp(makeLimiters({ posLogin: { limit: 2 } }).posLogin);
  const login = (username, reply, ip = '203.0.113.9') => request(app).post('/w')
    .set({ 'X-Forwarded-For': ip, 'x-reply': String(reply) }).send({ businessCode: 'ABCDEF', username });
  for (let i = 0; i < 3; i++) expect((await login('ok', 200)).status).toBe(200);
  expect((await login('ali', 401)).status).toBe(401);
  expect((await login('sara', 401)).status).toBe(401);
  expect((await login('omar', 401)).status).toBe(429);
  expect((await login('ali', 401, '198.51.100.2')).status).toBe(401);
});
