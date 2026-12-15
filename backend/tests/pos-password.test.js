// Extra 2 (#7): the POS owner's forgot / reset password and Settings change password (S130-S138).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const prisma = require('../src/lib/prisma');
const mailer = require('./mailerMock');
const { makeApp, cleanup, PASSWORD, uniqueEmail } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(180_000);
const NEW = 'Nexus@2027!';
const RESET_FAILED = 'That code is wrong or has expired. Check it, or send a new one.';
const app = makeApp({ resetFloorMs: 0 });

const forgot = (body, a = app) => request(a).post('/api/pos/auth/forgot-password').send(body);
const reset = (body, a = app) => request(a).post('/api/pos/auth/reset-password').send(body);
const me = (token) => request(app).get('/api/pos/me').set(P.bearer(token));
const change = (who, body, a = app) => request(a).patch('/api/pos/auth/password').set(P.bearer(who.token)).send(body);
// Skip the 60 s resend wait.
const allowResend = (owner) => prisma.staffCode.updateMany({
  where: { staffId: owner.staff.id, type: 'reset' }, data: { lastSentAt: new Date(Date.now() - 61_000) },
});
const codeFor = (owner) => mailer.lastResetCodeFor(owner.email);
const issue = async (owner) => {
  const r = await forgot({ businessCode: owner.business.code, email: owner.email });
  expect(r.status).toBe(200);
  return codeFor(owner);
};

afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

describe('forgot password', () => {
  test('one 200 body for every case; only the known owner gets mail; a resend inside 60 s sends none (S133)', async () => {
    const owner = await P.ownerReady(app);
    const other = await P.ownerReady(app);
    const pending = await P.registerBusiness(app); // unverified owner of a pending business
    const before = mailer.sentReset.length;
    const cases = [
      { businessCode: owner.business.code, email: owner.email },
      { businessCode: ` ${owner.business.code.toLowerCase()} `, email: ` ${owner.email.toUpperCase()} ` },
      { businessCode: owner.business.code, email: 'nobody@nexus.test' },
      { businessCode: 'ZZZZZZ', email: owner.email },
      { businessCode: other.business.code, email: owner.email }, // right email, another business
      { businessCode: pending.business.code, email: pending.email },
    ];
    const bodies = [];
    for (const c of cases) {
      const res = await forgot(c);
      expect(res.status).toBe(200);
      bodies.push(res.text);
    }
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0])).toEqual({ message: 'If an account uses that email, we sent it a code.', expiresInSeconds: 600 });
    // owner (the second request was inside 60 s, so no second mail) and the pending owner
    const sentTo = mailer.sentReset.slice(before).map((m) => m.to).sort();
    expect(sentTo).toEqual([owner.email, pending.email].sort());
    expect(mailer.sentReset.slice(before).every((m) => /^\d{6}$/.test(m.code))).toBe(true);
  });

  test('a bad body is a 400 and never a 401 (S130)', async () => {
    const owner = await P.ownerReady(app);
    const bad = [
      {}, { email: owner.email }, { businessCode: 'abc', email: owner.email }, { businessCode: ['ABC234'], email: owner.email },
      { businessCode: owner.business.code }, { businessCode: owner.business.code, email: ['a@b.c'] },
    ];
    for (const b of bad) expect((await forgot(b)).status).toBe(400);
    expect((await request(app).post('/api/pos/auth/forgot-password').send([])).status).toBe(400);
    const noCode = await forgot({ email: owner.email });
    expect(noCode.body).toEqual({ error: 'Enter your business code.' });
    const ar = await request(app).post('/api/pos/auth/forgot-password').set('Accept-Language', 'ar').send({ email: owner.email });
    expect(ar.body.error).toBe('أدخل رمز المنشأة.');
  });

  test('the 6th request in an hour for one email gets 429 even with different business codes (S134)', async () => {
    const limited = makeApp({ resetFloorMs: 0, rateLimit: {} });
    const email = uniqueEmail();
    const codes = ['ABC234', 'ABC235', 'ABC236', 'ABC237', 'ABC238', 'ABC239'];
    const statuses = [];
    for (const businessCode of codes) statuses.push((await forgot({ businessCode, email }, limited)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});

describe('reset password', () => {
  test('the right code signs in, ends the old session, verifies the email and mails a notice (S131, S135)', async () => {
    const owner = await P.registerBusiness(app); // email not verified yet
    const code = await issue(owner);
    const notices = mailer.sentPasswordChanged.length;
    const res = await reset({ businessCode: owner.business.code, email: owner.email, code, newPassword: NEW });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['business', 'staff', 'token']);
    const loginRes = await P.loginStaff(app, owner.business.code, owner.username, NEW);
    expect(loginRes.status).toBe(200);
    expect(Object.keys(res.body.staff).sort()).toEqual(Object.keys(loginRes.body.staff).sort());
    expect(Object.keys(res.body.business).sort()).toEqual(Object.keys(loginRes.body.business).sort());
    expect(res.body.staff.emailVerified).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/password|tokenVersion|storeId/);
    expect((await me(owner.token)).status).toBe(401);
    expect((await me(res.body.token)).status).toBe(200);
    expect((await P.loginStaff(app, owner.business.code, owner.username, owner.password)).status).toBe(401);
    expect(mailer.sentPasswordChanged.length).toBe(notices + 1);
    // the code is burnt (S135)
    const again = await reset({ businessCode: owner.business.code, email: owner.email, code, newPassword: 'Nexus@2028!' });
    expect(again.status).toBe(400);
    expect(again.body).toEqual({ error: RESET_FAILED });
  });

  test('wrong codes are one 400; 5 wrong tries burn the code; bad bodies are 400 without using a try', async () => {
    const owner = await P.ownerReady(app);
    const code = await issue(owner);
    const wrong = code === '000000' ? '111111' : '000000';
    const base = { businessCode: owner.business.code, email: owner.email, newPassword: NEW };
    // validation failures use no try
    for (const b of [{ code: '12' }, { code: ['123456'] }, { code, newPassword: 'short' }, { code, businessCode: 'no' }]) {
      expect((await reset({ ...base, ...b })).status).toBe(400);
    }
    for (let i = 0; i < 5; i++) {
      const res = await reset({ ...base, code: wrong });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: RESET_FAILED });
    }
    expect((await reset({ ...base, code })).body).toEqual({ error: RESET_FAILED });
    // unknown business, unknown email: the same body
    expect((await reset({ ...base, businessCode: 'ZZZZZZ', code })).body).toEqual({ error: RESET_FAILED });
    expect((await reset({ ...base, email: 'nobody@nexus.test', code })).body).toEqual({ error: RESET_FAILED });
  });

  test('a code for owner A does not work for owner B with the same email at another business (S131)', async () => {
    const email = uniqueEmail();
    const a = await P.ownerReady(app, { email });
    const b = await P.ownerReady(app, { email });
    const code = await issue(a);
    const res = await reset({ businessCode: b.business.code, email, code, newPassword: NEW });
    expect(res.status).toBe(400);
    expect((await P.loginStaff(app, b.business.code, b.username, b.password)).status).toBe(200);
    expect((await reset({ businessCode: a.business.code, email, code, newPassword: NEW })).status).toBe(200);
  });

  test('a code issued to the old address fails after an email change', async () => {
    const owner = await P.ownerReady(app);
    const code = await issue(owner);
    const email = uniqueEmail();
    await prisma.businessStaff.update({ where: { id: owner.staff.id }, data: { email } });
    expect((await reset({ businessCode: owner.business.code, email, code, newPassword: NEW })).status).toBe(400);
  });

  test('app and POS reset codes never cross (S132)', async () => {
    const owner = await P.ownerReady(app);
    const reg = await request(app).post('/api/auth/register')
      .send({ firstName: 'Test', lastName: 'User', email: owner.email, password: PASSWORD });
    expect(reg.status).toBe(201);
    require('./helpers').track(reg.body.user.id);
    const userEmail = mailer.sentReset.length;
    expect((await request(app).post('/api/auth/forgot-password').send({ email: owner.email })).status).toBe(200);
    expect(mailer.sentReset.length).toBe(userEmail + 1);
    const userCode = codeFor(owner);
    // the POS owner has no POS code yet, and the user's code is not one
    const posRes = await reset({ businessCode: owner.business.code, email: owner.email, code: userCode, newPassword: NEW });
    expect(posRes.status).toBe(400);
    // a POS code does not reset the app account
    const posCode = await issue(owner);
    const appRes = await request(app).post('/api/auth/reset-password').send({ email: owner.email, code: posCode, newPassword: NEW });
    expect(appRes.status).toBe(400);
    // each still works on its own side
    expect((await reset({ businessCode: owner.business.code, email: owner.email, code: posCode, newPassword: NEW })).status).toBe(200);
  });

  test('the reset limiters answer 429 (S134)', async () => {
    const limited = makeApp({ resetFloorMs: 0, rateLimit: { posResetEmail: { limit: 2 } } });
    const email = uniqueEmail();
    const s = [];
    for (let i = 0; i < 3; i++) s.push((await reset({ businessCode: 'ABC234', email, code: '123456', newPassword: NEW }, limited)).status);
    expect(s).toEqual([400, 400, 429]);
  });
});

describe('change password in Settings', () => {
  test('success returns a working token, ends the old one and deletes a pending reset code (S138)', async () => {
    const owner = await P.ownerReady(app);
    const code = await issue(owner);
    const res = await change(owner, { currentPassword: owner.password, newPassword: NEW });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['staff', 'token']);
    expect((await me(owner.token)).status).toBe(401);
    expect((await me(res.body.token)).status).toBe(200);
    expect((await P.loginStaff(app, owner.business.code, owner.username, NEW)).status).toBe(200);
    expect((await P.loginStaff(app, owner.business.code, owner.username, owner.password)).status).toBe(401);
    // the reset code mailed before the change can't undo it
    const late = await reset({ businessCode: owner.business.code, email: owner.email, code, newPassword: 'Nexus@2030!' });
    expect(late.status).toBe(400);
  });

  test('wrong, same and weak passwords are 400, never 401', async () => {
    const owner = await P.ownerReady(app);
    const wrong = await change(owner, { currentPassword: 'Wrong@2026', newPassword: NEW });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toEqual({ error: 'Current password is incorrect.', code: 'wrong_password' });
    expect((await change(owner, { currentPassword: owner.password, newPassword: owner.password })).status).toBe(400);
    expect((await change(owner, { currentPassword: owner.password, newPassword: 'short' })).status).toBe(400);
    expect((await change(owner, { currentPassword: owner.password })).status).toBe(400);
    expect((await change(owner, { currentPassword: ['x'], newPassword: NEW })).status).toBe(400);
    expect((await me(owner.token)).status).toBe(200);
  });

  test('a cashier gets 403 owner_only and no compare runs; no token gets 401', async () => {
    const owner = await P.ownerReady(app);
    const cashier = await P.addCashier(app, owner);
    const res = await change(cashier, { currentPassword: cashier.password, newPassword: NEW });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('owner_only');
    expect((await P.loginStaff(app, owner.business.code, cashier.username, cashier.password)).status).toBe(200);
    expect((await request(app).patch('/api/pos/auth/password').send({})).status).toBe(401);
  });

  test('the 6th wrong current password in 15 minutes gets 429', async () => {
    const limited = makeApp({ resetFloorMs: 0, rateLimit: {} });
    const owner = await P.ownerReady(limited);
    const s = [];
    for (let i = 0; i < 6; i++) s.push((await change(owner, { currentPassword: 'Wrong@2026', newPassword: NEW }, limited)).status);
    expect(s).toEqual([400, 400, 400, 400, 400, 429]);
  });
});
