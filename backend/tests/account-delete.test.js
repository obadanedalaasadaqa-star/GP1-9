// Extra 4: DELETE /api/user/me (S157 to S167). Fake Google verifier, mail mock, local nexus_test only.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const http = require('http');
const crypto = require('crypto');
const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { IdTokenInvalid } = require('../src/lib/idToken');
const { JwksUnavailable } = require('../src/lib/jwks');
const { deleteAccount } = require('../src/lib/deleteAccount');
const { signChallenge } = require('../src/lib/token');
const { registerUser, verifyUser, makeApp, uniqueEmail, track, cleanup } = require('./helpers');
const P = require('./posHelpers');
const L = require('./loyaltyHelpers');
const { sell, line, payBody } = require('./posBillHelpers');

jest.setTimeout(120_000);
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const fakeGoogle = (claims) => `fake.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
const newSub = () => `sub_${Date.now()}${crypto.randomInt(0, 1_000_000)}`;
const fakeVerifier = jest.fn(async (token) => {
  if (token === 'fake.bad.sig') throw new IdTokenInvalid();
  if (token === 'fake.down.sig') throw new JwksUnavailable();
  const c = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  return { subject: c.sub, email: c.email, emailVerified: true, trustedEmail: false, givenName: 'T', familyName: 'G' };
});
const idTokenVerifiers = { google: fakeVerifier };
let app;
const del = (token, body, a = app) => {
  const r = request(a).delete('/api/user/me').set(auth(token));
  return body === undefined ? r : typeof body === 'string' ? r.type('json').send(body) : r.send(body);
};
const exists = async (id) => (await prisma.user.count({ where: { id } })) === 1;
const googleUser = async (a = app) => {
  const claims = { sub: newSub(), email: uniqueEmail(), email_verified: true };
  const res = await request(a).post('/api/auth/google').send({ idToken: fakeGoogle(claims) });
  expect(res.status).toBe(201);
  track(res.body.user.id);
  return { claims, token: res.body.token, user: res.body.user };
};

beforeAll(() => { app = makeApp({ idTokenVerifiers }); });
beforeEach(() => fakeVerifier.mockClear());
afterAll(async () => { await P.cleanupPos(); await cleanup(); });

describe('confirm (S157)', () => {
  test('the right password gives 204; the old token is refused; a new account with the same email starts empty', async () => {
    const u = await registerUser(app);
    await prisma.budget.create({ data: { userId: u.user.id, category: 'Food', monthlyLimit: 50 } });
    const res = await del(u.token, { currentPassword: u.password });
    expect(res.status).toBe(204);
    expect(await exists(u.user.id)).toBe(false);
    expect((await request(app).get('/api/user/me').set(auth(u.token))).status).toBe(401);
    const again = await request(app).post('/api/auth/register')
      .send({ firstName: 'T', lastName: 'U', email: u.email, password: u.password });
    expect(again.status).toBe(201);
    track(again.body.user.id);
    expect(await prisma.budget.count({ where: { userId: again.body.user.id } })).toBe(0);
  });

  test('a wrong password is 401 wrong_password and nothing is deleted', async () => {
    const u = await registerUser(app);
    const res = await del(u.token, { currentPassword: 'Wrong@2026' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('wrong_password');
    expect(await exists(u.user.id)).toBe(true);
  });

  test('S157 bodies: every bad shape is 400 and the user stays', async () => {
    const u = await registerUser(app);
    const bodies = [undefined, {}, [], '5', '"text"', { currentPassword: u.password, idToken: 'a.b.c' }, { currentPassword: u.password, extra: 1 },
      { currentPassword: 5 }, { currentPassword: [u.password] }, { currentPassword: '' }, { currentPassword: 'x'.repeat(1025) },
      { idToken: 'not a token' }, { other: 'x' }];
    for (const b of bodies) {
      const res = await del(u.token, b);
      expect([b, res.status]).toEqual([b, 400]);
    }
    expect(await exists(u.user.id)).toBe(true);
  });

  test('a password account that has Google linked cannot use its own valid Google token (400)', async () => {
    const u = await registerUser(app);
    const sub = newSub();
    await prisma.authIdentity.create({ data: { userId: u.user.id, provider: 'google', subject: sub, email: u.email } });
    const res = await del(u.token, { idToken: fakeGoogle({ sub, email: u.email }) });
    expect(res.status).toBe(400);
    expect(fakeVerifier).not.toHaveBeenCalled();
    expect(await exists(u.user.id)).toBe(true);
  });

  test('a Google-only account: its own token 204, a password 409 no_password', async () => {
    const g = await googleUser();
    const pw = await del(g.token, { currentPassword: 'Nexus@2026' });
    expect([pw.status, pw.body.code]).toEqual([409, 'no_password']);
    const res = await del(g.token, { idToken: fakeGoogle(g.claims) });
    expect(res.status).toBe(204);
    expect(await exists(g.user.id)).toBe(false);
  });

  test('S158: another subject (even with the same email) is 401 wrong_google; bad token 401; keys down 503; nothing is created', async () => {
    const g = await googleUser();
    fakeVerifier.mockClear();
    const before = [await prisma.user.count(), await prisma.authIdentity.count()];
    const other = await del(g.token, { idToken: fakeGoogle({ ...g.claims, sub: newSub() }) });
    expect([other.status, other.body.code]).toEqual([401, 'wrong_google']);
    const bad = await del(g.token, { idToken: 'fake.bad.sig' });
    expect([bad.status, bad.body.code]).toEqual([401, 'google_failed']);
    expect((await del(g.token, { idToken: 'fake.down.sig' })).status).toBe(503);
    expect([await prisma.user.count(), await prisma.authIdentity.count()]).toEqual(before);
    expect(await exists(g.user.id)).toBe(true);
    expect(fakeVerifier).toHaveBeenCalledTimes(3); // the injected verifier is the one used
  });

  test('S158: without the idTokenVerifiers option the default verifier still reaches this route (401, not 503)', async () => {
    const plain = makeApp();
    const g = await googleUser(app);
    const res = await del(g.token, { idToken: fakeGoogle(g.claims) }, plain);
    expect([res.status, res.body.code]).toEqual([401, 'google_failed']);
  });

  test('two-step sign-in accounts delete with the password only', async () => {
    const u = await registerUser(app);
    await verifyUser(u.user.id);
    await prisma.user.update({ where: { id: u.user.id }, data: { loginTwoFactor: true } });
    expect((await del(u.token, { currentPassword: u.password })).status).toBe(204);
  });
});

describe('limits (S157, S164)', () => {
  test('3 wrong tries here and 2 on change password share one budget: the next is 429', async () => {
    const limited = makeApp({ rateLimit: {}, idTokenVerifiers });
    const u = await registerUser(app);
    for (let i = 0; i < 3; i += 1) expect((await del(u.token, { currentPassword: 'Wrong@2026' }, limited)).status).toBe(401);
    for (let i = 0; i < 2; i += 1) {
      const r = await request(limited).patch('/api/user/password').set(auth(u.token)).send({ currentPassword: 'Wrong@2026', newPassword: 'Other@2027' });
      expect(r.status).toBe(401);
    }
    expect((await del(u.token, { currentPassword: u.password }, limited)).status).toBe(429);
    expect(await exists(u.user.id)).toBe(true);
  });

  test('accountDelete: the third delete from one network is 429 and the account stays; wrong passwords do not use it up', async () => {
    const limited = makeApp({ rateLimit: { accountDelete: { limit: 2 } }, idTokenVerifiers });
    const [a, b, c] = [await registerUser(app), await registerUser(app), await registerUser(app)];
    expect((await del(a.token, { currentPassword: 'Wrong@2026' }, limited)).status).toBe(401);
    expect((await del(a.token, { currentPassword: a.password }, limited)).status).toBe(204);
    expect((await del(b.token, { currentPassword: b.password }, limited)).status).toBe(204);
    const third = await del(c.token, { currentPassword: c.password }, limited);
    expect(third.status).toBe(429);
    expect(third.body.error).toBe('Too many accounts deleted from this network. Try again later.');
    expect(await exists(c.user.id)).toBe(true);
  });
});

describe('sessions and failure (S159, S163)', () => {
  test('S159: deleteAccount with an old session version changes nothing, an open bill included', async () => {
    const S = await L.shop(app);
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 50);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
    const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
    expect(o.status).toBe(201);
    const old = (await prisma.user.findUnique({ where: { id: c.user.id } })).tokenVersion;
    await prisma.user.update({ where: { id: c.user.id }, data: { tokenVersion: { increment: 1 } } });
    expect(await deleteAccount(c.user.id, old)).toBe(false);
    expect(await exists(c.user.id)).toBe(true);
    const bill = await prisma.bill.findUnique({ where: { id: o.body.bill.id } });
    expect(bill).toMatchObject({ status: 'open', customerId: c.user.id });
    expect(await prisma.billLine.count({ where: { billId: bill.id, voided: true } })).toBe(0);
  });

  test('a delete whose transaction fails: 500, the user still signs in, and the log holds no email, password or token', async () => {
    const u = await registerUser(app);
    const logs = [];
    const spies = ['log', 'error', 'warn'].map((m) => jest.spyOn(console, m).mockImplementation((...a) => logs.push(a.map(String).join(' '))));
    const tx = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(Object.assign(new Error(`boom ${u.email}`), { code: 'P2034' }));
    const res = await del(u.token, { currentPassword: u.password });
    tx.mockRestore();
    spies.forEach((s) => s.mockRestore());
    expect(res.status).toBe(500);
    const text = logs.join('\n');
    expect(text).not.toContain(u.email);
    expect(text).not.toContain(u.password);
    expect(text).not.toContain(u.token);
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: u.password })).status).toBe(200);
  });

  test('a two-step challenge issued before the delete is refused afterwards', async () => {
    const u = await registerUser(app);
    const full = await prisma.user.findUnique({ where: { id: u.user.id } });
    const challengeToken = signChallenge(full);
    expect((await del(u.token, { currentPassword: u.password })).status).toBe(204);
    const res = await request(app).post('/api/auth/login/send-code').send({ challengeToken });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  test('the open socket is closed', async () => {
    const real = makeApp({ idTokenVerifiers });
    const server = http.createServer(real);
    initRealtime(server);
    await new Promise((r) => server.listen(0, r));
    const u = await registerUser(real);
    const socket = connectClient(`http://localhost:${server.address().port}`, {
      auth: { token: u.token }, transports: ['websocket'], reconnection: false, forceNew: true,
    });
    await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
    const gone = new Promise((resolve) => socket.once('disconnect', resolve));
    expect((await del(u.token, { currentPassword: u.password }, real)).status).toBe(204);
    expect(await gone).toBe('io server disconnect');
    socket.disconnect();
    await closeRealtime();
    await new Promise((r) => server.close(r));
  });
});

describe('what the shop keeps (Q3, S160, S161)', () => {
  test('an open reward bill is cancelled and its serial freed; a paid bill and a refund still work; a till account with the same email still signs in', async () => {
    const S = await L.shop(app);
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 50);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
    const paid = await sell(app, S.till, payBody([line(S.item, 2)], { customerCode: c.user.serialNumber }));
    expect(paid.status).toBe(201);
    const open = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
    expect(open.status).toBe(201);
    const stockBefore = (await prisma.catalogItem.findUnique({ where: { id: S.item.id } })).stockMilli;

    expect((await del(c.token, { currentPassword: c.password })).status).toBe(204);

    const bills = await prisma.bill.findMany({ where: { businessId: S.bid }, orderBy: { number: 'asc' } });
    expect(bills.map((b) => [b.status, b.customerId, b.receiptId])).toEqual([['paid', null, null], ['cancelled', null, null]]);
    expect(paid.body.bill.totalFils).toBe(bills[0].totalFils);
    expect(await prisma.billLine.count({ where: { billId: bills[1].id, voided: false } })).toBe(0);
    // paying the cancelled bill: refused, stock unchanged
    const pay = await L.payOpen(app, S.till, bills[1].id, { payment: { method: 'card' }, totalFils: 7000 });
    expect([404, 409]).toContain(pay.status);
    expect((await prisma.catalogItem.findUnique({ where: { id: S.item.id } })).stockMilli).toBe(stockBefore);
    // refunding the paid bill after the delete works and writes no points
    const refund = await request(app).post(`/api/pos/bills/${bills[0].id}/refund`).set(P.bearer(S.biz.token))
      .send({ clientId: crypto.randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 8000 });
    expect(refund.status).toBe(201);
    expect(await prisma.loyaltyEntry.count({ where: { businessId: S.bid, kind: 'refund' } })).toBe(0);
    // a till account with the same email text keeps working
    const owner = await P.loginStaff(app, S.biz.business.code, S.biz.username, S.biz.password);
    expect(owner.status).toBe(200);
  });
  test('S161: a bill claimed by a deleted account can not be claimed again', async () => {
    const S = await L.shop(app);
    const a = await L.customer(app);
    const b = await L.customer(app);
    const bill = (await sell(app, S.till, payBody([line(S.item, 1)]))).body.bill;
    const claim = (c) => request(app).post('/api/user/receipts/claim').set(L.auth(c.token)).send({ code: bill.claimCode });
    expect((await claim(a)).status).toBe(201);
    expect((await del(a.token, { currentPassword: a.password })).status).toBe(204);
    expect((await claim(b)).status).toBe(409);
    expect(await prisma.bill.findUnique({ where: { id: bill.id } })).toMatchObject({ customerId: null, claimedAt: expect.any(Date) });
  });
});
