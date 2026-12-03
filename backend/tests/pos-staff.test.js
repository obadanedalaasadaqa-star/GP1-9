// Phase 16, T5: cashiers, owner-only routes, session ends, weak passwords and the staff cap.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const bcrypt = require('bcryptjs');
const mailer = require('./mailerMock');
const prisma = require('../src/lib/prisma');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(90_000);
let app, owner, cashier, item;
const as = (token) => ({ get: (u) => request(app).get(u).set(P.bearer(token)) });

beforeAll(async () => {
  app = makeApp();
  owner = await P.ownerReady(app);
  cashier = await P.addCashier(app, owner, 'cashier1');
  item = await P.addItem(app, owner);
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('the cashier has no email, no mail is sent, and the same username → 409 here, 201 elsewhere', async () => {
  expect(cashier.staff).toMatchObject({ role: 'cashier', email: null, username: 'cashier1', active: true });
  expect(mailer.sent.filter((m) => m.to === null || m.to === undefined)).toHaveLength(0);
  const dup = await request(app).post('/api/pos/staff').set(P.bearer(owner.token))
    .send({ firstName: 'X', lastName: 'Y', username: 'CASHIER1', password: P.PASSWORD });
  expect(dup.status).toBe(409);
  expect(dup.body.error).toBe('This username is already taken in your business.');
  const other = await P.ownerReady(app);
  const there = await request(app).post('/api/pos/staff').set(P.bearer(other.token))
    .send({ firstName: 'X', lastName: 'Y', username: 'cashier1', password: P.PASSWORD });
  expect(there.status).toBe(201);
});

test('the cashier reads /items and /items/:id', async () => {
  expect((await as(cashier.token).get('/api/pos/items')).status).toBe(200);
  expect((await as(cashier.token).get(`/api/pos/items/${item.id}`)).status).toBe(200);
});

test('the cashier gets 403 owner_only on every owner route, with no mail', async () => {
  const before = mailer.sendVerificationEmail.mock.calls.length;
  const routes = [
    ['post', '/api/pos/auth/send-code', {}],
    ['post', '/api/pos/auth/verify-email', { code: '123456' }],
    ['patch', '/api/pos/business', { name: 'Mine' }],
    ['get', '/api/pos/staff'],
    ['post', '/api/pos/staff', { firstName: 'A', lastName: 'B', username: 'abc', password: P.PASSWORD }],
    ['patch', `/api/pos/staff/${cashier.staff.id}`, { active: false }],
    ['post', '/api/pos/items', { name: 'X', priceFils: 1 }],
    ['patch', `/api/pos/items/${item.id}`, { name: 'Y' }],
    ['post', `/api/pos/items/${item.id}/stock`, { kind: 'restock', qty: 1 }],
  ];
  for (const [method, url, body] of routes) {
    const res = await request(app)[method](url).set(P.bearer(cashier.token)).send(body);
    expect([url, res.status, res.body.code]).toEqual([url, 403, 'owner_only']);
  }
  expect(mailer.sendVerificationEmail.mock.calls.length).toBe(before);
});

test('deactivate ends the session; reactivate keeps the old token dead; a new login works', async () => {
  const c = await P.addCashier(app, owner);
  const off = await request(app).patch(`/api/pos/staff/${c.staff.id}`).set(P.bearer(owner.token)).send({ active: false });
  expect(off.status).toBe(200);
  expect(off.body.staff.active).toBe(false);
  expect((await as(c.token).get('/api/pos/me')).status).toBe(401);
  const on = await request(app).patch(`/api/pos/staff/${c.staff.id}`).set(P.bearer(owner.token)).send({ active: true });
  expect(on.status).toBe(200);
  expect((await as(c.token).get('/api/pos/me')).status).toBe(401);
  const login = await P.loginStaff(app, owner.business.code, c.username);
  expect(login.status).toBe(200);
  expect((await as(login.body.token).get('/api/pos/me')).status).toBe(200);
});

test('a password reset ends the session and the new password works', async () => {
  const c = await P.addCashier(app, owner);
  const res = await request(app).patch(`/api/pos/staff/${c.staff.id}`).set(P.bearer(owner.token))
    .send({ password: 'Newpass#2027' });
  expect(res.status).toBe(200);
  expect((await as(c.token).get('/api/pos/me')).status).toBe(401);
  expect((await P.loginStaff(app, owner.business.code, c.username, 'Newpass#2027')).status).toBe(200);
  expect((await P.loginStaff(app, owner.business.code, c.username)).status).toBe(401);
});

test('the owner row cannot be changed; another business\'s staff id → 404', async () => {
  const self = await request(app).patch(`/api/pos/staff/${owner.staff.id}`).set(P.bearer(owner.token)).send({ active: false });
  expect(self.status).toBe(400);
  expect(self.body.error).toBe("The owner can't be changed here.");
  const other = await P.ownerReady(app);
  const theirs = await P.addCashier(app, other);
  const res = await request(app).patch(`/api/pos/staff/${theirs.staff.id}`).set(P.bearer(owner.token)).send({ active: false });
  expect(res.status).toBe(404);
  const row = await prisma.businessStaff.findUnique({ where: { id: theirs.staff.id } });
  expect(row.active).toBe(true);
});

test('weak passwords (S27): POST /staff → 400 and no row; PATCH → 400 and nothing changes', async () => {
  const count = await prisma.businessStaff.count({ where: { businessId: owner.business.id } });
  const add = await request(app).post('/api/pos/staff').set(P.bearer(owner.token))
    .send({ firstName: 'W', lastName: 'K', username: 'weakling', password: 'cashier1' });
  expect(add.status).toBe(400);
  expect(add.body.error).toMatch(/^Password must contain /);
  expect(await prisma.businessStaff.count({ where: { businessId: owner.business.id } })).toBe(count);

  const c = await P.addCashier(app, owner);
  const before = await prisma.businessStaff.findUnique({ where: { id: c.staff.id } });
  const patch = await request(app).patch(`/api/pos/staff/${c.staff.id}`).set(P.bearer(owner.token)).send({ password: 'short' });
  expect(patch.status).toBe(400);
  const after = await prisma.businessStaff.findUnique({ where: { id: c.staff.id } });
  expect(after.password).toBe(before.password);
  expect(after.tokenVersion).toBe(before.tokenVersion);
  expect(await bcrypt.compare(P.PASSWORD, after.password)).toBe(true);
  expect((await as(c.token).get('/api/pos/me')).status).toBe(200);
});

test('staff cap (posCaps.staff 2): pending → 409 and no row; active → 201 (D11)', async () => {
  const capped = makeApp({ posCaps: { staff: 2 } });
  const o = await P.ownerReady(capped);
  await P.addCashier(capped, o, 'first1');
  const third = await request(capped).post('/api/pos/staff').set(P.bearer(o.token))
    .send({ firstName: 'T', lastName: 'H', username: 'third', password: P.PASSWORD });
  expect(third.status).toBe(409);
  expect(third.body.error).toBe('A business can have up to 50 staff.');
  expect(await prisma.businessStaff.count({ where: { businessId: o.business.id } })).toBe(2);
  await P.setStatus(o.business.id, 'active');
  const again = await request(capped).post('/api/pos/staff').set(P.bearer(o.token))
    .send({ firstName: 'T', lastName: 'H', username: 'third', password: P.PASSWORD });
  expect(again.status).toBe(201);
});

test('GET /staff lists only this business, owner first', async () => {
  const res = await request(app).get('/api/pos/staff').set(P.bearer(owner.token));
  expect(res.status).toBe(200);
  expect(res.body.staff[0].role).toBe('owner');
  const ids = await prisma.businessStaff.findMany({ where: { businessId: owner.business.id }, select: { id: true } });
  expect(res.body.staff.map((s) => s.id).sort()).toEqual(ids.map((r) => r.id).sort());
});
