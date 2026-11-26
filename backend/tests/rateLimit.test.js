jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const http = require('http');
const request = require('supertest');
const { createApp } = require('../src/app');
const prisma = require('../src/lib/prisma');
const mailer = require('./mailerMock');
const {
  PASSWORD, makeApp, uniqueEmail, track, registerUser, createTestStore, cleanup,
} = require('./helpers');

// Users are created on the unlimited app, so the limited apps' register
// limiter never affects them. Each createApp() has its own counters.
const auth = (token) => ({ Authorization: `Bearer ${token}` });
// Many DB round trips per test; the default 30 s is too tight on the pooler.
const SLOW = 90_000;
const login = (app, email, password) =>
  request(app).post('/api/auth/login').send({ email, password });

let u1, u2;
beforeAll(async () => {
  u1 = await registerUser(makeApp());
  u2 = await registerUser(makeApp());
}, SLOW);
afterAll(cleanup);

// Silence the "[rate-limit] ... blocked" log lines during tests.
beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

describe('login limiter', () => {
  test('the 4th failed login gets a JSON 429 with RateLimit headers', async () => {
    const app = createApp({ rateLimit: { login: { limit: 3 } } });
    for (let i = 0; i < 3; i++) {
      const res = await login(app, u1.email, 'Wrong@2026');
      expect(res.status).toBe(401);
    }
    const blocked = await login(app, u1.email, 'Wrong@2026');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['content-type']).toMatch(/json/);
    expect(blocked.body.error).toBe('Too many login attempts. Try again in a few minutes.');
    expect(blocked.headers).toHaveProperty('ratelimit');
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^\[rate-limit\] login blocked ip=\S+ user=-$/));
  });

  test('successful logins do not count toward the limit', async () => {
    const app = createApp({ rateLimit: { login: { limit: 3 } } });
    expect((await login(app, u1.email, 'Wrong@2026')).status).toBe(401);
    expect((await login(app, u1.email, 'Wrong@2026')).status).toBe(401);
    for (let i = 0; i < 3; i++) {
      expect((await login(app, u1.email, PASSWORD)).status).toBe(200);
    }
    expect((await login(app, u1.email, 'Wrong@2026')).status).toBe(401);
    expect((await login(app, u1.email, 'Wrong@2026')).status).toBe(429);
  }, SLOW);
});

describe('verifyCode limiter', () => {
  test('is counted per user, not per IP', async () => {
    const app = createApp({ rateLimit: { verifyCode: { limit: 2 } } });
    const verify = (u) =>
      request(app).post('/api/user/email/verify').set(auth(u.token)).send({ code: '12a' });

    expect((await verify(u1)).status).toBe(400);
    expect((await verify(u1)).status).toBe(400);
    const blocked = await verify(u1);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Too many attempts. Try again later.');

    // Same IP, different user: still allowed.
    expect((await verify(u2)).status).toBe(400);
  });
});

describe('sendCode limiter', () => {
  const setLastSent = (u, date) => prisma.verificationCode.update({
    where: { userId_type: { userId: u.user.id, type: 'email' } },
    data: { lastSentAt: date },
  });
  // Skip the route's own 60 s resend wait by backdating the last send.
  const allowResend = (u) => setLastSent(u, new Date(Date.now() - 2 * 60 * 1000));

  test('only successfully sent codes count toward the limit', async () => {
    const app = createApp({ rateLimit: { sendCode: { limit: 2 } } });
    const sendCode = () =>
      request(app).post('/api/user/email/send-code').set(auth(u1.token));

    // Mark a code as just sent: these are the route's "Please wait" 429s,
    // which must not use up the limit.
    await setLastSent(u1, new Date());
    for (let i = 0; i < 3; i++) {
      const res = await sendCode();
      expect(res.status).toBe(429);
      expect(res.body.waitSeconds).toBeGreaterThan(0);
    }

    await allowResend(u1);
    expect((await sendCode()).status).toBe(200);
    await allowResend(u1);
    expect((await sendCode()).status).toBe(200);

    await allowResend(u1);
    const blocked = await sendCode();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Too many code requests. Try again later.');
    expect(blocked.body.waitSeconds).toBeUndefined();
  }, SLOW);

  test('a request the client aborts still counts toward the limit', async () => {
    const app = createApp({ rateLimit: { sendCode: { limit: 2 } } });
    const server = app.listen(0);
    try {
      // Hold the mailer so the client can abort while the route is mid-send.
      let release;
      const mailerCalled = new Promise((resolve) => {
        mailer.sendVerificationEmail.mockImplementationOnce(() => {
          resolve();
          return new Promise((r) => { release = r; });
        });
      });
      const serverClosed = new Promise((resolve) => {
        server.once('request', (_req, res) => res.once('close', resolve));
      });

      await allowResend(u2);
      const req = http.request({
        port: server.address().port,
        method: 'POST',
        path: '/api/user/email/send-code',
        headers: auth(u2.token),
      });
      req.on('error', () => {}); // ECONNRESET from destroy() is expected
      req.end();

      await mailerCalled;
      req.destroy();
      await serverClosed;
      release();
      await new Promise((r) => setTimeout(r, 100)); // let the handler finish

      // The aborted send used 1 of the 2, so the 2nd send is already blocked.
      await allowResend(u2);
      expect((await request(app).post('/api/user/email/send-code').set(auth(u2.token))).status).toBe(200);
      await allowResend(u2);
      const blocked = await request(app).post('/api/user/email/send-code').set(auth(u2.token));
      expect(blocked.status).toBe(429);
      expect(blocked.body.error).toBe('Too many code requests. Try again later.');
    } finally {
      await new Promise((r) => server.close(r));
    }
  }, SLOW);
});

describe('two-step sign-in limiters (default limits)', () => {
  let t1, t2;
  // Users with a verified email and two-step sign-in on (set in the DB).
  const twoFactorUser = async () => {
    const u = await registerUser(makeApp());
    await prisma.user.update({ where: { id: u.user.id }, data: { emailVerified: true, loginTwoFactor: true } });
    return u;
  };
  const challengeFor = async (app, u) => (await login(app, u.email, u.password)).body.challengeToken;
  const allowLoginResend = (u) => prisma.verificationCode.updateMany({
    where: { userId: u.user.id, type: 'login' },
    data: { lastSentAt: new Date(Date.now() - 2 * 60 * 1000) },
  });

  beforeAll(async () => {
    t1 = await twoFactorUser();
    t2 = await twoFactorUser();
  }, SLOW);

  test('loginSendCode blocks the 6th send per user with a JSON 429', async () => {
    const app = createApp();
    const c1 = await challengeFor(app, t1);
    const send = (c) => request(app).post('/api/auth/login/send-code').send({ challengeToken: c });
    for (let i = 0; i < 5; i++) {
      await allowLoginResend(t1);
      expect((await send(c1)).status).toBe(200);
    }
    await allowLoginResend(t1);
    const blocked = await send(c1);
    expect(blocked.status).toBe(429);
    expect(blocked.headers['content-type']).toMatch(/json/);
    expect(blocked.body.error).toBe('Too many sign-in codes. Try again later.');
    expect(blocked.body.waitSeconds).toBeUndefined();

    // Same IP, another user: still allowed.
    expect((await send(await challengeFor(app, t2))).status).toBe(200);
  }, SLOW * 2);

  test('loginVerifyCode blocks the 11th check per user', async () => {
    const app = createApp();
    const c1 = await challengeFor(app, t1);
    const verify = (c) => request(app).post('/api/auth/login/verify').send({ challengeToken: c, code: '12a' });
    for (let i = 0; i < 10; i++) expect((await verify(c1)).status).toBe(400);
    const blocked = await verify(c1);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Too many attempts. Try again later.');
    expect((await verify(await challengeFor(app, t2))).status).toBe(400);
  }, SLOW);

  test('S-8: security blocks the 11th PATCH /api/user/security per user', async () => {
    const app = createApp();
    const turnOff = (u) => request(app).patch('/api/user/security').set(auth(u.token))
      .send({ loginTwoFactor: false, currentPassword: 'Wrong@2026' });
    for (let i = 0; i < 10; i++) expect((await turnOff(t1)).status).toBe(401);
    const blocked = await turnOff(t1);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Too many attempts. Try again later.');
    expect((await turnOff(t2)).status).toBe(401);
  }, SLOW * 2);
});

describe('passwordCheck limiter', () => {
  const changePassword = (app, u, currentPassword, newPassword = 'Other@2026') =>
    request(app).patch('/api/user/password').set(auth(u.token))
      .send({ currentPassword, newPassword });
  const changeEmail = (app, u, currentPassword) =>
    request(app).patch('/api/user/me').set(auth(u.token))
      .send({ firstName: 'Test', lastName: 'User', email: uniqueEmail(), currentPassword });

  test('PATCH /password: the 6th wrong password gets 429, even with the right one', async () => {
    const app = createApp();
    for (let i = 0; i < 5; i++) expect((await changePassword(app, u1, 'Wrong@2026')).status).toBe(401);
    const blocked = await changePassword(app, u1, PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Too many wrong passwords. Try again in 15 minutes.');
    // Counted per user: u2 still gets a normal answer.
    expect((await changePassword(app, u2, 'Wrong@2026')).status).toBe(401);
  }, SLOW * 2);

  test('PATCH /me email change: the 6th wrong password gets 429', async () => {
    const app = createApp();
    for (let i = 0; i < 5; i++) expect((await changeEmail(app, u1, 'Wrong@2026')).status).toBe(401);
    expect((await changeEmail(app, u1, 'Wrong@2026')).status).toBe(429);
  }, SLOW * 2);

  test('a name-only edit still works while the limit is reached', async () => {
    const u = await registerUser(makeApp());
    const app = createApp({ rateLimit: { passwordCheck: { limit: 1 } } });
    expect((await changePassword(app, u, 'Wrong@2026')).status).toBe(401);
    expect((await changeEmail(app, u, 'Wrong@2026')).status).toBe(429);
    const rename = await request(app).patch('/api/user/me').set(auth(u.token))
      .send({ firstName: 'Test', lastName: 'User' });
    expect(rename.status).toBe(200);
  }, SLOW * 2);

  test('name edits, validation errors and right passwords are not counted', async () => {
    const u = await registerUser(makeApp());
    const app = createApp({ rateLimit: { passwordCheck: { limit: 2 } } });
    const rename = () => request(app).patch('/api/user/me').set(auth(u.token))
      .send({ firstName: 'Test', lastName: 'User' });
    for (let i = 0; i < 3; i++) expect((await rename()).status).toBe(200);
    expect((await changePassword(app, u, PASSWORD, 'short')).status).toBe(400);
    expect((await changePassword(app, u, 'Wrong@2026')).status).toBe(401); // 1st counted
    // Each change ends older sessions: continue with the returned token.
    const first = await changePassword(app, u, PASSWORD, 'Other@2026');
    expect(first.status).toBe(200);
    u.token = first.body.token;
    const second = await changePassword(app, u, 'Other@2026', PASSWORD);
    expect(second.status).toBe(200);
    u.token = second.body.token;
    expect((await changePassword(app, u, 'Wrong@2026')).status).toBe(401); // 2nd counted
    expect((await changePassword(app, u, 'Wrong@2026')).status).toBe(429);
  }, SLOW * 2);
});

describe('register limiter', () => {
  test('the 2nd register gets 429 when the limit is 1', async () => {
    const app = createApp({ rateLimit: { register: { limit: 1 } } });
    const body = () => ({
      firstName: 'Test', lastName: 'User', email: uniqueEmail(), password: PASSWORD,
    });

    const first = await request(app).post('/api/auth/register').send(body());
    expect(first.status).toBe(201);
    track(first.body.user.id);

    const second = await request(app).post('/api/auth/register').send(body());
    expect(second.status).toBe(429);
    expect(second.body.error).toBe('Too many accounts created from this network. Try again later.');
  });
});

describe('store limiters', () => {
  const ITEMS = [{ name: 'Milk', qty: 1, unitPrice: 1 }];
  const sendReceipt = (app, key, customerSerial) => request(app).post('/api/store/receipts')
    .set('X-Store-Key', key).send({ customerSerial, items: ITEMS, totalAmount: 1 });

  test('storeAuth only counts 401s: 3 wrong keys, then 429', async () => {
    const shop = await createTestStore();
    const app = createApp({ rateLimit: { storeAuth: { limit: 3 } } });

    // A valid key with an unknown serial (404) does not count.
    for (let i = 0; i < 4; i++) {
      expect((await sendReceipt(app, shop.key, 'NXS-00000-00000')).status).toBe(404);
    }
    for (let i = 0; i < 3; i++) {
      const res = await request(app).get('/api/store/me').set('X-Store-Key', 'nxs_sk_wrong');
      expect(res.status).toBe(401);
    }
    const blocked = await request(app).get('/api/store/me').set('X-Store-Key', 'nxs_sk_wrong');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Too many wrong store keys. Try again in a few minutes.');
  }, SLOW);

  test('storeReceipts is counted per store', async () => {
    const shopA = await createTestStore();
    const shopB = await createTestStore();
    const app = createApp({ rateLimit: { storeReceipts: { limit: 2 } } });
    const serial = u1.user.serialNumber;

    expect((await sendReceipt(app, shopA.key, serial)).status).toBe(201);
    expect((await sendReceipt(app, shopA.key, serial)).status).toBe(201);
    const blocked = await sendReceipt(app, shopA.key, serial);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe('Too many receipts from this store. Try again in a minute.');

    // Same IP, another store: still allowed.
    expect((await sendReceipt(app, shopB.key, serial)).status).toBe(201);
  }, SLOW);
});

// Audit L8: IP limiters group IPv6 addresses by /64.
describe('IPv6 /64 keys', () => {
  test('register: two addresses of one /64 use up its bucket; another /64 is separate', async () => {
    const app = createApp({ rateLimit: { register: { limit: 2 } } });
    const register = (ip) => request(app).post('/api/auth/register').set('X-Forwarded-For', ip)
      .send({ firstName: 'Test', lastName: 'User', email: uniqueEmail(), password: PASSWORD });
    for (const ip of ['2001:db8:1:2::a', '2001:db8:1:2::b']) {
      const res = await register(ip);
      expect(res.status).toBe(201);
      track(res.body.user.id);
    }
    expect((await register('2001:db8:1:2::c')).status).toBe(429);
    const other = await register('2001:db8:1:3::a');
    expect(other.status).not.toBe(429);
    if (other.body.user) track(other.body.user.id);
  }, SLOW);
});

// Phase 10: forgot / reset password limiters. They key on the typed email
// (normalized, hashed), so a 429 means the same for real and unknown addresses.
describe('forgot / reset password limiters', () => {
  const forgot = (app, email) => request(app).post('/api/auth/forgot-password').send({ email });
  const reset = (app, email) => request(app).post('/api/auth/reset-password')
    .send({ email, code: '000000', newPassword: 'Nexus@2027!' });
  const TOO_MANY_RESETS = 'Too many reset requests. Try again later.';

  test('L1 per email: the 3rd request for one email is 429; another email is still 200', async () => {
    const app = createApp({ rateLimit: { forgotPasswordEmail: { limit: 2 } }, resetFloorMs: 0 });
    expect((await forgot(app, u1.email)).status).toBe(200);
    expect((await forgot(app, u1.email)).status).toBe(200);
    const blocked = await forgot(app, u1.email);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: TOO_MANY_RESETS });
    expect((await forgot(app, u2.email)).status).toBe(200);
  }, SLOW);

  test('L2 an unknown email hits 429 at the same count, same body', async () => {
    const app = createApp({ rateLimit: { forgotPasswordEmail: { limit: 2 } }, resetFloorMs: 0 });
    const nobody = uniqueEmail();
    expect((await forgot(app, nobody)).status).toBe(200);
    expect((await forgot(app, nobody)).status).toBe(200);
    const blocked = await forgot(app, nobody);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: TOO_MANY_RESETS });
  }, SLOW);

  test('L3 per IP across different emails', async () => {
    const app = createApp({ rateLimit: { forgotPasswordIp: { limit: 2 } }, resetFloorMs: 0 });
    expect((await forgot(app, uniqueEmail())).status).toBe(200);
    expect((await forgot(app, uniqueEmail())).status).toBe(200);
    expect((await forgot(app, uniqueEmail())).status).toBe(429);
  }, SLOW);

  test('L4 reset per email and per IP', async () => {
    const byEmail = createApp({ rateLimit: { resetPasswordEmail: { limit: 2 } }, resetFloorMs: 0 });
    expect((await reset(byEmail, u1.email)).status).toBe(400);
    expect((await reset(byEmail, u1.email)).status).toBe(400);
    const blocked = await reset(byEmail, u1.email);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: 'Too many attempts. Try again later.' });
    expect((await reset(byEmail, u2.email)).status).toBe(400);

    const byIp = createApp({ rateLimit: { resetPasswordIp: { limit: 2 } }, resetFloorMs: 0 });
    expect((await reset(byIp, uniqueEmail())).status).toBe(400);
    expect((await reset(byIp, uniqueEmail())).status).toBe(400);
    expect((await reset(byIp, uniqueEmail())).status).toBe(429);
  }, SLOW);

  test('L5 the 429 log line holds no email', async () => {
    const app = createApp({ rateLimit: { forgotPasswordEmail: { limit: 1 } }, resetFloorMs: 0 });
    await forgot(app, u1.email);
    expect((await forgot(app, u1.email)).status).toBe(429);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringMatching(/^\[rate-limit\] forgotPasswordEmail blocked ip=\S+ user=-$/));
    expect(JSON.stringify(console.log.mock.calls).toLowerCase()).not.toContain(u1.email.toLowerCase());
  }, SLOW);

  test('T11 case and space variants share one bucket', async () => {
    const app = createApp({ rateLimit: { forgotPasswordEmail: { limit: 2 } }, resetFloorMs: 0 });
    const email = uniqueEmail();
    expect((await forgot(app, email)).status).toBe(200);
    expect((await forgot(app, `  ${email.toUpperCase()} `)).status).toBe(200);
    expect((await forgot(app, email)).status).toBe(429);
  }, SLOW);

  test('T12 the daily per-email cap blocks at its limit', async () => {
    const app = createApp({
      rateLimit: { forgotPasswordEmail: { limit: 100 }, forgotPasswordEmailDay: { limit: 3 } }, resetFloorMs: 0,
    });
    const email = uniqueEmail();
    for (let i = 0; i < 3; i++) expect((await forgot(app, email)).status).toBe(200);
    const blocked = await forgot(app, email);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: TOO_MANY_RESETS });
    expect((await forgot(app, uniqueEmail())).status).toBe(200);
  }, SLOW);

  test('the daily cap is on by default (10 a day)', () => {
    const { DEFAULT_LIMITS } = require('../src/lib/rateLimit');
    expect(DEFAULT_LIMITS.forgotPasswordEmailDay).toMatchObject({ windowMs: 24 * 60 * 60 * 1000, limit: 10, byEmail: true });
  });
});

describe('own receipts and scan limiters (Phase 13)', () => {
  test('B15 ownReceiptsIp: two users on one IP share the bucket', async () => {
    const app = createApp({ rateLimit: { ownReceiptsIp: { limit: 2 } } });
    const bill = { kind: 'amount', storeName: 'Electricity', category: 'Bills', totalAmount: 1 };
    const post = (u) => request(app).post('/api/user/receipts').set(auth(u.token)).send(bill);
    expect((await post(u1)).status).toBe(201);
    expect((await post(u2)).status).toBe(201);
    const blocked = await post(u1);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: 'Too many changes. Try again in a few minutes.' });
  }, SLOW);

  test('aiScan sends its code with the 429; the others have none', async () => {
    const { DEFAULT_LIMITS } = require('../src/lib/rateLimit');
    expect(DEFAULT_LIMITS.aiScan).toMatchObject({ windowMs: 10 * 60 * 1000, limit: 10, byUser: true, code: 'rate' });
    expect(DEFAULT_LIMITS.ownReceipts).toMatchObject({ limit: 60, byUser: true });
    expect(DEFAULT_LIMITS.ownReceipts.code).toBeUndefined();
    await prisma.user.update({ where: { id: u1.user.id }, data: { emailVerified: true } });
    const app = createApp({ rateLimit: { aiScan: { limit: 0 } }, aiClient: { messages: { create: jest.fn() } } });
    const res = await request(app).post('/api/ai/receipt-scan').set(auth(u1.token))
      .set('Content-Type', 'image/jpeg').send(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0xff, 0xd9]));
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'Too many scans. Wait a few minutes and try again.', code: 'rate' });
  }, SLOW);
});
