// T-B2 (Phase 14, A3/A5/A6, D1): the stored language, PATCH /user/language,
// and the language of the emails. Fake Google verifier, mail mock.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const mailer = require('./mailerMock');
const { isTrustedEmail } = require('../src/lib/idToken');
const { normalizeEmail } = require('../src/lib/email');
const {
  PASSWORD, makeApp, uniqueEmail, track, registerUser, verifyUser, createTestStore, cleanup,
} = require('./helpers');

const SLOW = 90_000;
const fakeGoogle = (claims) => `fake.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
const fakeVerifier = jest.fn(async (token) => {
  const c = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  const email = normalizeEmail(c.email);
  return {
    subject: c.sub, email, emailVerified: true, trustedEmail: isTrustedEmail(email, c.hd),
    givenName: 'Test', familyName: 'Google',
  };
});
const app = makeApp({ resetFloorMs: 0, idTokenVerifiers: { google: fakeVerifier } });
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const AR = { 'Accept-Language': 'ar-JO' };

async function register(headers = {}) {
  const email = uniqueEmail();
  const res = await request(app).post('/api/auth/register').set(headers)
    .send({ firstName: 'Test', lastName: 'User', email, password: PASSWORD });
  expect(res.status).toBe(201);
  track(res.body.user.id);
  return { email, token: res.body.token, user: res.body.user };
}

afterAll(cleanup);

test('register with Arabic stores ar, the code email goes in ar; without the header en', async () => {
  const ar = await register(AR);
  expect(ar.user.language).toBe('ar');
  expect(mailer.sent.find((s) => s.to === ar.email).lang).toBe('ar');
  const en = await register();
  expect(en.user.language).toBe('en');
  expect(mailer.sent.find((s) => s.to === en.email).lang).toBe('en');
}, SLOW);

test('PATCH /user/language: 200 with the user, /me shows it; nothing else changes', async () => {
  const u = await register();
  const before = await prisma.user.findUnique({ where: { id: u.user.id } });
  const res = await request(app).patch('/api/user/language').set(auth(u.token)).send({ language: 'ar' });
  expect(res.status).toBe(200);
  expect(res.body.user.language).toBe('ar');
  expect((await request(app).get('/api/user/me').set(auth(u.token))).body.language).toBe('ar');
  const after = await prisma.user.findUnique({ where: { id: u.user.id } });
  for (const k of ['tokenVersion', 'email', 'passwordSet', 'loginTwoFactor', 'password']) {
    expect(after[k]).toEqual(before[k]);
  }
}, SLOW);

test('PATCH /user/language: bad bodies are 400; no token is 401', async () => {
  const u = await register();
  for (const body of [[], '"ar"', {}, { language: 1 }, { language: 'fr' }, { language: ['ar'] }]) {
    const req = request(app).patch('/api/user/language').set(auth(u.token));
    const res = typeof body === 'string'
      ? await req.set('Content-Type', 'application/json').send(body)
      : await req.send(body);
    expect(res.status).toBe(400);
    // A bare JSON string never reaches the route: express.json (strict)
    // refuses it first with its own 400.
    expect(res.body).toEqual({ error: typeof body === 'string' ? 'Invalid JSON body.' : 'Pick English or Arabic.' });
  }
  const ar = await request(app).patch('/api/user/language').set(auth(u.token)).set(AR).send({ language: 'de' });
  expect(ar.body).toEqual({ error: 'يلزم اختيار English أو العربية.' });
  expect((await request(app).patch('/api/user/language').send({ language: 'ar' })).status).toBe(401);
}, SLOW);

test('Google: create with ar stores ar; sign-in with ar keeps an en user en; login keeps it', async () => {
  const sub = `sub_${Date.now()}${crypto.randomInt(0, 1e6)}`;
  const email = uniqueEmail();
  const created = await request(app).post('/api/auth/google').set(AR).send({ idToken: fakeGoogle({ sub, email }) });
  expect(created.status).toBe(201);
  track(created.body.user.id);
  expect(created.body.user.language).toBe('ar');

  const en = await register();
  await request(app).patch('/api/user/language').set(auth(en.token)).send({ language: 'en' });
  const login = await request(app).post('/api/auth/login').set(AR).send({ email: en.email, password: PASSWORD });
  expect(login.status).toBe(200);
  expect(login.body.user.language).toBe('en');

  // Google sign-in for the same sub again, in Arabic: language unchanged.
  await prisma.user.update({ where: { id: created.body.user.id }, data: { language: 'en' } });
  const again = await request(app).post('/api/auth/google').set(AR).send({ idToken: fakeGoogle({ sub, email }) });
  expect(again.status).toBe(200);
  expect(again.body.user.language).toBe('en');
}, SLOW);

test('D1: forgot-password with an ar header for an en account sends the code in en', async () => {
  const u = await register();
  const res = await request(app).post('/api/auth/forgot-password').set(AR).send({ email: u.email });
  expect(res.status).toBe(200);
  const sent = mailer.sentReset.filter((s) => s.to === u.email).at(-1);
  expect(sent.lang).toBe('en');
}, SLOW);

test('A5: the store reply has no language; an ar user gets the receipt email in ar', async () => {
  const u = await register();
  await verifyUser(u.user.id);
  await prisma.user.update({ where: { id: u.user.id }, data: { language: 'ar' } });
  const { key } = await createTestStore();
  const serial = (await prisma.user.findUnique({ where: { id: u.user.id } })).serialNumber;
  const res = await request(app).post('/api/store/receipts').set({ 'X-Store-Key': key })
    .send({ customerSerial: serial, items: [{ name: 'Milk', qty: 1, unitPrice: 1.25 }], totalAmount: 1.25, emailCopy: true });
  expect(res.status).toBe(201);
  expect(JSON.stringify(res.body)).not.toMatch(/language/);
  await new Promise((r) => setTimeout(r, 300));
  const copy = mailer.sentReceipts.filter((s) => s.to === u.email).at(-1);
  expect(copy.lang).toBe('ar');
}, SLOW);
