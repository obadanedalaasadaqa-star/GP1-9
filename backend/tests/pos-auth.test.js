// Phase 16, T2-T4: POS sign-up, verification, sign-in and token separation.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const http = require('http');
const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const mailer = require('./mailerMock');
const prisma = require('../src/lib/prisma');
const storeKeys = require('../src/lib/storeKeys');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { makeApp, registerUser, cleanup } = require('./helpers');
const P = require('./posHelpers');

const SLOW = 90_000;
jest.setTimeout(SLOW);
let app;
const register = (body) => request(app).post('/api/pos/auth/register').send(body);
const validBody = (over = {}) => ({
  businessName: 'Fresh Mart', type: 'retail', category: 'Supermarket', firstName: 'Lina', lastName: 'Haddad',
  username: 'lina', email: P.posEmail(), password: P.PASSWORD, language: 'en', ...over,
});
const mailsTo = (email) => mailer.sent.filter((m) => m.to === email).length;

beforeAll(() => { app = makeApp(); });
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

describe('T2 register', () => {
  test('201: pending business with a code, a linked store, an unverified owner and exactly one mail', async () => {
    const body = validBody({ specialty: '‮Pet shop‬', category: 'Other' });
    const res = await register(body);
    expect(res.status).toBe(201);
    P.trackBusiness(res.body.business.id);
    const { business, staff } = res.body;
    expect(business.status).toBe('pending');
    expect(business.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(business.specialty).toBe('Pet shop');
    expect(staff).toMatchObject({ role: 'owner', username: 'lina', emailVerified: false, email: body.email });
    const row = await prisma.business.findUnique({ where: { id: business.id }, include: { store: true } });
    expect(row.store.name).toBe('Fresh Mart');
    expect(row.store.category).toBe('Other');
    expect(row.specialty).toBe('Pet shop');
    expect(mailsTo(body.email)).toBe(1);
  });

  test.each([
    ['a missing business name', { businessName: '' }],
    ['a 61-char business name', { businessName: 'x'.repeat(61) }],
    ['a bad type', { type: 'bank' }],
    ['Bills', { category: 'Bills' }],
    ['an unknown category', { category: 'constructor' }],
    ['a 41-char specialty', { specialty: 'x'.repeat(41) }],
    ['a missing first name', { firstName: '' }],
    ['a 2-char username', { username: 'ab' }],
    ['a username with a space', { username: 'li na' }],
    ['a bad email', { email: 'not-an-email' }],
    ['a weak password', { password: 'cashier1' }],
  ])('400 for %s, no row and no mail', async (_label, over) => {
    const body = validBody(over);
    const before = mailer.sendVerificationEmail.mock.calls.length;
    const count = await prisma.business.count();
    const res = await register(body);
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe('string');
    expect(mailer.sendVerificationEmail.mock.calls.length).toBe(before);
    expect(await prisma.business.count()).toBe(count);
  });

  test.each([['Other'], ['Services']])('category %s → 201', async (category) => {
    const res = await register(validBody({ category }));
    expect(res.status).toBe(201);
    P.trackBusiness(res.body.business.id);
  });

  test('the same email twice gives two businesses with different codes', async () => {
    const email = P.posEmail();
    const a = await register(validBody({ email }));
    const b = await register(validBody({ email }));
    expect([a.status, b.status]).toEqual([201, 201]);
    P.trackBusiness(a.body.business.id);
    P.trackBusiness(b.body.business.id);
    expect(a.body.business.code).not.toBe(b.body.business.code);
    expect(mailsTo(email)).toBe(2);
  });

  test('a customer email may be used', async () => {
    const customer = await registerUser(app);
    const res = await register(validBody({ email: customer.email }));
    expect(res.status).toBe(201);
    P.trackBusiness(res.body.business.id);
  });

  test('per-address cap: the 3rd register with one email → 429 and no mail (S24)', async () => {
    const capped = makeApp({ rateLimit: { posRegisterEmail: { limit: 2 }, posRegister: { limit: 100 } } });
    const email = P.posEmail();
    for (let i = 0; i < 2; i++) {
      const res = await request(capped).post('/api/pos/auth/register').send(validBody({ email }));
      expect(res.status).toBe(201);
      P.trackBusiness(res.body.business.id);
    }
    const third = await request(capped).post('/api/pos/auth/register').send(validBody({ email }));
    expect(third.status).toBe(429);
    expect(mailsTo(email)).toBe(2);
  });

  test('a business code clash retries once with a new code', async () => {
    const first = await P.registerBusiness(app);
    const spy = jest.spyOn(storeKeys, 'generateBusinessCode').mockReturnValueOnce(first.business.code);
    try {
      const res = await register(validBody());
      expect(res.status).toBe(201);
      P.trackBusiness(res.body.business.id);
      expect(res.body.business.code).not.toBe(first.business.code);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('T3 verify, login, errors and secrets', () => {
  let owner;
  beforeAll(async () => { owner = await P.registerBusiness(app, { username: 'Owner.One' }); }, SLOW);

  test('an unverified owner gets 403 unverified on GET /items and POST /staff', async () => {
    const items = await request(app).get('/api/pos/items').set(P.bearer(owner.token));
    expect(items.status).toBe(403);
    expect(items.body.code).toBe('unverified');
    const staff = await request(app).post('/api/pos/staff').set(P.bearer(owner.token))
      .send({ firstName: 'A', lastName: 'B', username: 'abc', password: P.PASSWORD });
    expect(staff.status).toBe(403);
    expect(staff.body.code).toBe('unverified');
    const me = await request(app).get('/api/pos/me').set(P.bearer(owner.token));
    expect(me.status).toBe(200);
  });

  test('verify-email: a wrong code counts an attempt, the right one verifies', async () => {
    const code = mailer.lastCodeFor(owner.email);
    const wrong = code === '000000' ? '111111' : '000000';
    const bad = await request(app).post('/api/pos/auth/verify-email').set(P.bearer(owner.token)).send({ code: wrong });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Incorrect code. 4 attempts left.');
    const ok = await request(app).post('/api/pos/auth/verify-email').set(P.bearer(owner.token)).send({ code });
    expect(ok.status).toBe(200);
    expect(ok.body.staff.emailVerified).toBe(true);
    const items = await request(app).get('/api/pos/items').set(P.bearer(owner.token));
    expect(items.status).toBe(200);
  });

  test('send-code after verifying → 400 already verified, no mail', async () => {
    const before = mailer.sent.length;
    const res = await request(app).post('/api/pos/auth/send-code').set(P.bearer(owner.token));
    expect(res.status).toBe(400);
    expect(mailer.sent.length).toBe(before);
  });

  test('login works with a lowercase code and an uppercase username', async () => {
    const res = await P.loginStaff(app, ` ${owner.business.code.toLowerCase()} `, 'OWNER.ONE');
    expect(res.status).toBe(200);
    expect(res.body.staff.username).toBe('owner.one');
    expect(res.body.business.code).toBe(owner.business.code);
  });

  test('every login miss gives a byte-identical 401 body (S3)', async () => {
    const other = await P.registerBusiness(app, { username: 'other' });
    const cashier = await (async () => {
      await P.verifyOwner(other.staff.id);
      return P.addCashier(app, other, 'gone');
    })();
    await prisma.businessStaff.update({ where: { id: cashier.staff.id }, data: { active: false } });
    const cases = [
      ['ZZZZZ2', 'owner.one', P.PASSWORD], // unknown code
      [owner.business.code, 'nobody', P.PASSWORD], // unknown username
      [owner.business.code, 'other', P.PASSWORD], // a username from another business
      [owner.business.code, 'owner.one', 'Wrong@2026'], // wrong password
      [other.business.code, 'gone', P.PASSWORD], // inactive staff
      ['K7', 'owner.one', P.PASSWORD], // malformed code
      [owner.business.code, 'a b', P.PASSWORD], // malformed username
    ];
    const bodies = [];
    for (const [c, u, p] of cases) {
      const res = await P.loginStaff(app, c, u, p);
      expect(res.status).toBe(401);
      bodies.push(res.text);
    }
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0]).error).toBe('Invalid business code, username or password.');
  });

  test('missing fields → 400', async () => {
    const res = await request(app).post('/api/pos/auth/login').send({ businessCode: 'ABCDEF' });
    expect(res.status).toBe(400);
  });

  test('Arabic Accept-Language gives Arabic errors', async () => {
    const res = await request(app).post('/api/pos/auth/login').set('Accept-Language', 'ar')
      .send({ businessCode: 'ZZZZZ2', username: 'x', password: 'y' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('رمز المنشأة أو اسم المستخدم أو كلمة المرور غير صحيحة.');
  });

  test('no secret key at any depth in register, login, /me, GET /staff and POST /items (S15)', async () => {
    const reg = await P.registerBusiness(app);
    await P.verifyOwner(reg.staff.id);
    const login = await P.loginStaff(app, reg.business.code, reg.username);
    const me = await request(app).get('/api/pos/me').set(P.bearer(reg.token));
    const staff = await request(app).get('/api/pos/staff').set(P.bearer(reg.token));
    const item = await request(app).post('/api/pos/items').set(P.bearer(reg.token)).send({ name: 'Milk', priceFils: 900 });
    for (const body of [{ token: reg.token, staff: reg.staff, business: reg.business }, login.body, me.body, staff.body, item.body]) {
      const keys = P.allKeys(body);
      for (const k of P.SECRET_KEYS) expect(keys.has(k)).toBe(false);
    }
    expect(item.status).toBe(201);
  });
});

describe('T4 staff and customer tokens never stand in for each other', () => {
  test('a customer JWT on /api/pos/me → 401; a staff token on /api/user/me → 401', async () => {
    const customer = await registerUser(app);
    const owner = await P.registerBusiness(app);
    expect((await request(app).get('/api/pos/me').set(P.bearer(customer.token))).status).toBe(401);
    expect((await request(app).get('/api/user/me').set(P.bearer(owner.token))).status).toBe(401);
  });

  test('a staff token on the Socket.IO handshake → unauthorized', async () => {
    const owner = await P.registerBusiness(app);
    const server = http.createServer(app);
    initRealtime(server);
    await new Promise((r) => server.listen(0, r));
    const socket = connectClient(`http://localhost:${server.address().port}`, {
      auth: { token: owner.token }, transports: ['websocket'], reconnection: false, forceNew: true,
    });
    try {
      const err = await new Promise((resolve, reject) => {
        socket.once('connect', () => reject(new Error('connected unexpectedly')));
        socket.once('connect_error', resolve);
      });
      expect(err.message).toBe('unauthorized');
    } finally {
      socket.close();
      await closeRealtime();
      await new Promise((r) => server.close(r));
    }
  });
});
