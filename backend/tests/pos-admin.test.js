// Phase 16, T9: the Nexus team's admin API (S13, S14) and the suspended matrix (S4).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { makeApp, createTestStore, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(120_000);
let app, admin;
const asAdmin = (key = admin.key) => ({
  get: (u) => request(app).get(u).set('X-Admin-Key', key),
  status: (id, status) => request(app).post(`/api/admin/businesses/${id}/status`).set('X-Admin-Key', key).send({ status }),
});

beforeAll(async () => {
  app = makeApp();
  admin = await P.createTestAdmin();
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('no key, a wrong key, a store key and a staff Bearer token → 401', async () => {
  const shop = await createTestStore();
  const owner = await P.registerBusiness(app);
  expect((await request(app).get('/api/admin/me')).status).toBe(401);
  expect((await asAdmin('nxs_ak_wrong').get('/api/admin/me')).status).toBe(401);
  expect((await asAdmin(shop.key).get('/api/admin/me')).status).toBe(401);
  expect((await request(app).get('/api/admin/me').set(P.bearer(owner.token))).status).toBe(401);
  const me = await asAdmin().get('/api/admin/me');
  expect(me.status).toBe(200);
  expect(me.body.admin).toEqual({ id: admin.admin.id, name: admin.admin.name });
});

test('a deleted admin row revokes the key at once', async () => {
  const temp = await P.createTestAdmin();
  expect((await asAdmin(temp.key).get('/api/admin/me')).status).toBe(200);
  await prisma.platformAdmin.delete({ where: { id: temp.admin.id } });
  expect((await asAdmin(temp.key).get('/api/admin/me')).status).toBe(401);
});

test('the list by status has code and specialty; a bad status → 400', async () => {
  const owner = await P.registerBusiness(app, { specialty: 'Pet shop', businessName: 'Admin List Mart' });
  const res = await asAdmin().get('/api/admin/businesses?status=pending');
  expect(res.status).toBe(200);
  const row = res.body.businesses.find((b) => b.id === owner.business.id);
  expect(row).toMatchObject({
    code: owner.business.code, specialty: 'Pet shop', name: 'Admin List Mart', ownerName: 'Lina Haddad',
    ownerEmail: owner.email, ownerVerified: false, itemCount: 0, status: 'pending',
  });
  expect(P.allKeys(res.body).has('storeId')).toBe(false);
  expect((await asAdmin().get('/api/admin/businesses?status=deleted')).status).toBe(400);
});

test('approve: unverified owner → 409 and still pending; verified → active', async () => {
  const owner = await P.registerBusiness(app);
  const no = await asAdmin().status(owner.business.id, 'active');
  expect(no.status).toBe(409);
  expect(no.body.error).toBe("The owner hasn't verified their email yet.");
  expect((await prisma.business.findUnique({ where: { id: owner.business.id } })).status).toBe('pending');
  await P.verifyOwner(owner.staff.id);
  const yes = await asAdmin().status(owner.business.id, 'active');
  expect(yes.status).toBe(200);
  expect(yes.body.business.status).toBe('active');
  const row = await prisma.business.findUnique({ where: { id: owner.business.id } });
  expect(row.statusChangedBy).toBe(admin.admin.id);
  expect(row.statusChangedAt).not.toBeNull();
});

test('disallowed moves and no-ops → 400; unknown ids → 404', async () => {
  const owner = await P.ownerReady(app);
  expect((await asAdmin().status(owner.business.id, 'pending')).status).toBe(400);
  expect((await asAdmin().status(owner.business.id, 'bogus')).status).toBe(400);
  expect((await asAdmin().status(owner.business.id, 'active')).status).toBe(200);
  expect((await asAdmin().status(owner.business.id, 'active')).status).toBe(400); // no-op
  expect((await asAdmin().status(owner.business.id, 'suspended')).status).toBe(200);
  expect((await asAdmin().status(owner.business.id, 'suspended')).status).toBe(400); // no-op
  expect((await asAdmin().status('00000000-0000-4000-8000-000000000000', 'active')).status).toBe(404);
  expect((await asAdmin().status('nope', 'active')).status).toBe(404);
});

test('suspended matrix: owner and cashier get 403 suspended everywhere but /me; unsuspend restores (S4)', async () => {
  const owner = await P.ownerReady(app);
  const cashier = await P.addCashier(app, owner);
  const item = await P.addItem(app, owner);
  expect((await asAdmin().status(owner.business.id, 'suspended')).status).toBe(200);

  const ownerRoutes = [
    ['get', '/api/pos/items'], ['post', '/api/pos/items', { name: 'X', priceFils: 1 }],
    ['post', `/api/pos/items/${item.id}/stock`, { kind: 'restock', qty: 1 }],
    ['get', '/api/pos/staff'], ['patch', '/api/pos/business', { name: 'Y' }],
  ];
  for (const [m, url, body] of ownerRoutes) {
    const res = await request(app)[m](url).set(P.bearer(owner.token)).send(body);
    expect([url, res.status, res.body.code]).toEqual([url, 403, 'suspended']);
  }
  const cash = await request(app).get('/api/pos/items').set(P.bearer(cashier.token));
  expect([cash.status, cash.body.code]).toEqual([403, 'suspended']);
  for (const t of [owner.token, cashier.token]) {
    const me = await request(app).get('/api/pos/me').set(P.bearer(t));
    expect(me.status).toBe(200);
    expect(me.body.business.status).toBe('suspended');
  }
  expect((await asAdmin().status(owner.business.id, 'active')).status).toBe(200);
  expect((await request(app).get('/api/pos/items').set(P.bearer(cashier.token))).status).toBe(200);
});
