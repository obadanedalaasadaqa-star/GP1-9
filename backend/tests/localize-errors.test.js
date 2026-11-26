// T-B4 (Phase 14, B2–B6) and T-B10 (C1): Arabic error texts, never on the
// store side, with the same status, code and shape, and no enumeration.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const http = require('http');
const { createApp } = require('../src/app');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { translateError } = require('../src/lib/i18n/localizeErrors');
const { FORGOT_SENT } = require('../src/lib/passwordReset');
const crypto = require('crypto');
const { IdTokenInvalid, isTrustedEmail } = require('../src/lib/idToken');
const { JwksUnavailable } = require('../src/lib/jwks');
const { normalizeEmail } = require('../src/lib/email');
const { makeApp, uniqueEmail, registerUser, verifyUser, cleanup } = require('./helpers');

const SLOW = 90_000;
const app = makeApp({ resetFloorMs: 0, idTokenVerifiers: { google: async () => { throw new Error('bad'); } } });
const AR = { 'Accept-Language': 'ar' };
const auth = (token) => ({ Authorization: `Bearer ${token}` });
let user;

beforeAll(async () => { user = await registerUser(app); }, SLOW);
afterAll(cleanup);

test('wrong password: same 401, Arabic error; without the header today\'s body', async () => {
  const en = await request(app).post('/api/auth/login').send({ email: user.email, password: 'Wrong@2026' });
  const ar = await request(app).post('/api/auth/login').set(AR).send({ email: user.email, password: 'Wrong@2026' });
  expect(en.status).toBe(401);
  expect(ar.status).toBe(401);
  expect(en.body).toEqual({ error: 'Invalid email or password.' });
  expect(ar.body).toEqual({ error: translateError('Invalid email or password.') });
  expect(ar.body.error).not.toBe(en.body.error);
  expect(ar.headers.vary).toMatch(/Accept-Language/i); // B6
}, SLOW);

test('B3: unknown email vs wrong password are the same body in Arabic', async () => {
  const a = await request(app).post('/api/auth/login').set(AR).send({ email: uniqueEmail(), password: 'Wrong@2026' });
  const b = await request(app).post('/api/auth/login').set(AR).send({ email: user.email, password: 'Wrong@2026' });
  expect(a.status).toBe(b.status);
  expect(a.body).toEqual(b.body);
}, SLOW);

test('B3: Google failures are one Arabic body; forgot is FORGOT_BODY byte for byte (known and unknown)', async () => {
  const g1 = await request(app).post('/api/auth/google').set(AR).send({ idToken: 'fake.x.sig' });
  const g2 = await request(app).post('/api/auth/google').set(AR).send({ idToken: 'fake.y.sig' });
  expect(g1.body).toEqual(g2.body);
  const known = await request(app).post('/api/auth/forgot-password').set(AR).send({ email: user.email });
  const unknown = await request(app).post('/api/auth/forgot-password').set(AR).send({ email: uniqueEmail() });
  expect(known.status).toBe(unknown.status);
  expect(known.text).toBe(unknown.text);
  expect(known.body.message).toBe(FORGOT_SENT); // Q-S1: success messages stay English
  const strip = (h) => Object.fromEntries(Object.entries(h).filter(([k]) => !/^(date|ratelimit|x-ratelimit|etag)/i.test(k)));
  expect(strip(known.headers)).toEqual(strip(unknown.headers));
}, SLOW);

test('B3: reset with a wrong code, known vs unknown email, same Arabic body', async () => {
  const send = (email) => request(app).post('/api/auth/reset-password').set(AR)
    .send({ email, code: '000000', newPassword: 'Nexus@2027!' });
  const a = await send(user.email);
  const b = await send(uniqueEmail());
  expect(a.status).toBe(b.status);
  expect(a.body).toEqual(b.body);
}, SLOW);

test('no token on an authed route: Arabic 401 text; without the header today\'s', async () => {
  const ar = await request(app).get('/api/user/me').set(AR);
  const en = await request(app).get('/api/user/me');
  expect(ar.status).toBe(401);
  expect(ar.body.error).toBe(translateError(en.body.error));
  expect(ar.body.error).not.toBe(en.body.error);
}, SLOW);

test('B2: the code-wait 429 keeps waitSeconds; only error changes', async () => {
  // Register just sent a code, so both calls are inside the wait. Asserted
  // unconditionally (code review #2). waitSeconds is a live countdown, so the
  // two numbers may differ by a few seconds; each text carries its own.
  const en = await request(app).post('/api/user/email/send-code').set(auth(user.token));
  const ar = await request(app).post('/api/user/email/send-code').set(auth(user.token)).set(AR);
  expect(en.status).toBe(429);
  expect(ar.status).toBe(429);
  expect(Object.keys(ar.body).sort()).toEqual(Object.keys(en.body).sort());
  expect(Object.keys(en.body).sort()).toEqual(['error', 'waitSeconds']);
  expect(Number.isInteger(en.body.waitSeconds)).toBe(true);
  expect(Number.isInteger(ar.body.waitSeconds)).toBe(true);
  expect(en.body.error).toBe(`Please wait ${en.body.waitSeconds}s before requesting a new code.`);
  expect(ar.body.error).toBe(translateError(`Please wait ${ar.body.waitSeconds}s before requesting a new code.`));
  expect(ar.body.error).toMatch(/^يلزم الانتظار/);
}, SLOW);

describe('B2/B3 with a claim-reading Google verifier', () => {
  // 'fake.<base64url claims>.sig' → claims; 'fake.bad.sig' / 'fake.down.sig' /
  // anything else unparsable → the verifier's failure kinds. Never calls Google.
  const fakeGoogle = (claims) => `fake.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
  const verifier = async (token) => {
    if (token === 'fake.bad.sig') throw new IdTokenInvalid();
    if (token === 'fake.down.sig') throw new JwksUnavailable();
    const c = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    const email = normalizeEmail(c.email);
    return {
      subject: c.sub, email, emailVerified: c.email_verified === true,
      trustedEmail: isTrustedEmail(email, c.hd), givenName: '', familyName: '',
    };
  };
  const gApp = makeApp({ resetFloorMs: 0, idTokenVerifiers: { google: verifier } });
  const g = (idToken, extra = {}, headers = {}) =>
    request(gApp).post('/api/auth/google').set(headers).send({ idToken, ...extra });

  test('B2: Google password_required 409 and 401: same status, code and email; only error differs', async () => {
    const u = await registerUser(gApp);
    await verifyUser(u.user.id);
    const claims = { sub: `sub_${crypto.randomInt(1e9)}`, email: u.email, email_verified: true };
    const en409 = await g(fakeGoogle(claims));
    const ar409 = await g(fakeGoogle(claims), {}, AR);
    const en401 = await g(fakeGoogle(claims), { password: 'Wrong@2026' });
    const ar401 = await g(fakeGoogle(claims), { password: 'Wrong@2026' }, AR);
    expect(en409.status).toBe(409);
    expect(en401.status).toBe(401);
    for (const [en, ar] of [[en409, ar409], [en401, ar401]]) {
      expect(ar.status).toBe(en.status);
      const { error: e1, ...restEn } = en.body;
      const { error: e2, ...restAr } = ar.body;
      expect(restEn).toEqual({ code: 'password_required', email: u.email });
      expect(restAr).toEqual(restEn);
      expect(e2).toBe(translateError(e1));
      expect(e2).not.toBe(e1);
    }
  }, SLOW);

  test('B3: every verifier failure kind keeps its status in Arabic, one fixed body per kind', async () => {
    const unverified = fakeGoogle({ sub: 'sub_unverified', email: uniqueEmail(), email_verified: false });
    for (const token of ['fake.bad.sig', 'fake.notjson.sig', 'fake.down.sig', unverified]) {
      const en = await g(token);
      const ar = await g(token, {}, AR);
      expect(ar.status).toBe(en.status);
      expect(ar.body).toEqual({ ...en.body, error: translateError(en.body.error) });
      expect(ar.body.error).not.toBe(en.body.error);
    }
    // A bad signature and a generic throw are the same 401 body.
    const bad = await g('fake.bad.sig', {}, AR);
    const junk = await g('fake.notjson.sig', {}, AR);
    expect(bad.status).toBe(401);
    expect(junk.body).toEqual(bad.body);
    expect((await g('fake.down.sig', {}, AR)).status).toBe(503);
    expect((await g(unverified, {}, AR)).status).toBe(403);
  }, SLOW);
});

test('B4: the store side stays English in any letter case; /API/AUTH is Arabic', async () => {
  for (const path of ['/api/store/receipts', '/API/STORE/receipts']) {
    const res = await request(app).post(path).set(AR).set({ 'X-Store-Key': 'nope' }).send({});
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/[A-Za-z]/);
    expect(res.body.error).not.toMatch(/[؀-ۿ]/);
  }
  const res = await request(app).post('/API/AUTH/login').set(AR).send({ email: user.email, password: 'Wrong@2026' });
  expect(res.body.error).toBe(translateError('Invalid email or password.'));
}, SLOW);

test('B5: broken JSON, Invalid request, 413 and the 500 handler in Arabic; store JSON stays English', async () => {
  const bad = await request(app).post('/api/auth/login').set(AR).set('Content-Type', 'application/json').send('{bad');
  expect(bad.status).toBe(400);
  expect(bad.body).toEqual({ error: translateError('Invalid JSON body.') });
  const store = await request(app).post('/api/store/receipts').set(AR).set('Content-Type', 'application/json').send('{bad');
  expect(store.body).toEqual({ error: 'Invalid JSON body.' });
  const uri = await request(app).get('/api/budgets/%E0').set(auth(user.token)).set(AR);
  expect(uri.status).toBe(400);
  expect(uri.body).toEqual({ error: translateError('Invalid request.') });
  const big = await request(app).post('/api/auth/login').set(AR).set('Content-Type', 'application/json')
    .send(JSON.stringify({ email: 'x'.repeat(110 * 1024) }));
  expect(big.status).toBe(413);
  expect(big.body).toEqual({ error: translateError('Request body is too large.') });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const boom = await request(app).get('/api/ai/__test-error').set(AR);
  expect(boom.status).toBe(500);
  expect(boom.body).toEqual({ error: translateError('Internal server error') });
  const boomEn = await request(app).get('/api/ai/__test-error');
  expect(boomEn.body).toEqual({ error: 'Internal server error' });
  console.error.mockRestore();
}, SLOW);

test('B5: without testRoutes the test route is not there (401 / 404, never 500)', async () => {
  const prod = createApp({ rateLimit: false });
  const noToken = await request(prod).get('/api/ai/__test-error').set(AR);
  expect(noToken.status).toBe(401);
  const withToken = await request(prod).get('/api/ai/__test-error').set(auth(user.token));
  expect(withToken.status).toBe(404);
}, SLOW);

test('a rate-limit 429 is Arabic', async () => {
  const limited = createApp({ rateLimit: { login: { limit: 1 } } });
  const send = () => request(limited).post('/api/auth/login').set(AR).send({ email: uniqueEmail(), password: 'Wrong@2026' });
  await send();
  const res = await send();
  expect(res.status).toBe(429);
  expect(res.body.error).toBe(translateError('Too many login attempts. Try again in a few minutes.'));
}, SLOW);

test('C1 (T-B10): the socket connect_error stays "unauthorized" with Accept-Language: ar', async () => {
  const server = http.createServer(createApp({ rateLimit: false }));
  initRealtime(server);
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const socket = connectClient(url, {
    auth: { token: 'bad' }, transports: ['websocket'], reconnection: false, forceNew: true,
    extraHeaders: { 'Accept-Language': 'ar' },
  });
  const err = await new Promise((resolve) => socket.once('connect_error', resolve));
  expect(err.message).toBe('unauthorized');
  socket.close();
  await closeRealtime();
  await new Promise((r) => server.close(r));
}, SLOW);
