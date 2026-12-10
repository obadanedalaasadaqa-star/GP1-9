// Phase 16, T9: the Nexus team's admin API (S13, S14) and the suspended matrix (S4).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { makeApp, createTestStore, cleanup } = require('./helpers');
const P = require('./posHelpers');
const L = require('./loyaltyHelpers');
const { sell, line, payBody } = require('./posBillHelpers');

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

// Phase 23: the admin's read-only view of a business dashboard.
describe('admin business dashboard', () => {
  const H = 3600_000;
  const bnd = () => `${new Date(Date.now() - 12 * H).toISOString()},${new Date(Date.now() + H).toISOString()}`;
  const view = (id, key = admin.key, q = bnd()) => request(app).get(`/api/admin/businesses/${id}/dashboard`).set('X-Admin-Key', key).query({ bounds: q });
  const owned = (who, q = bnd()) => request(app).get('/api/pos/dashboard').set(P.bearer(who.token)).query({ bounds: q });
  let A, B;

  beforeAll(async () => {
    A = await L.shop(app);
    B = await L.shop(app);
    await sell(app, A.till, payBody([line(A.item, 2)], { payment: { method: 'cash', tenderedFils: 100000 } }));
    await sell(app, B.till, payBody([line(B.item, 1)], { payment: { method: 'card' } }));
    const low = await P.addItem(app, A.biz, { name: '<img src=x onerror=alert(1)>', priceFils: 1000 });
    await request(app).patch(`/api/pos/items/${low.id}`).set(P.bearer(A.biz.token)).send({ lowStockQty: 5 });
  });

  test('no key, a wrong key, a store key and a staff token (own business id) → 401; the admin key on the owner route → 401 (S97)', async () => {
    const shop = await createTestStore();
    const url = `/api/admin/businesses/${A.bid}/dashboard`;
    expect((await request(app).get(url).query({ bounds: bnd() })).status).toBe(401);
    expect((await view(A.bid, 'nxs_ak_wrong')).status).toBe(401);
    expect((await view(A.bid, shop.key)).status).toBe(401);
    expect((await request(app).get(url).set(P.bearer(A.biz.token)).query({ bounds: bnd() })).status).toBe(401);
    expect((await request(app).get('/api/pos/dashboard').set('X-Admin-Key', admin.key).query({ bounds: bnd() })).status).toBe(401);
  });

  test('bad ids → 404, bad bounds (also an array) → 400', async () => {
    expect((await view('abc')).status).toBe(404);
    expect((await view(require('crypto').randomUUID())).status).toBe(404);
    const t = Date.now();
    const iso = (ms) => new Date(ms).toISOString();
    for (const q of ['', `${iso(t)},${iso(t + H)},${iso(t + 2 * H)}`, `${iso(t + H)},${iso(t)}`, `${iso(t - 401 * 86_400_000)},${iso(t)}`]) {
      const r = await view(A.bid, admin.key, q);
      expect([r.status, r.body.error]).toEqual([400, 'Choose a valid period.']);
    }
    const arr = await request(app).get(`/api/admin/businesses/${A.bid}/dashboard?bounds=${iso(t - H)}&bounds=${iso(t)}`).set('X-Admin-Key', admin.key);
    expect([arr.status, arr.body.error]).toEqual([400, 'Choose a valid period.']);
  });

  test('same figures as the owner, exact key sets, nothing of the other business (S98)', async () => {
    const q = bnd();
    const res = await view(A.bid, admin.key, q);
    const own = await owned(A.biz, q);
    expect(res.status).toBe(200);
    const { business, ...rest } = res.body;
    expect(rest).toEqual(own.body);
    expect(Object.keys(business).sort()).toEqual(['category', 'code', 'createdAt', 'id', 'name', 'specialty', 'status', 'type']);
    expect(Object.keys(res.body).sort()).toEqual([...Object.keys(own.body), 'business'].sort());
    expect(rest.sales.bills).toBe(1);
    const b = await view(B.bid, admin.key, q);
    expect(b.body).toEqual({ business: expect.objectContaining({ id: B.bid }), ...(await owned(B.biz, q)).body });
    expect(JSON.stringify(b.body)).not.toContain('onerror');
    expect(rest.lowStock.items.map((i) => i.name)).toContain('<img src=x onerror=alert(1)>');
  });

  test('pending and suspended businesses work; the suspended owner is still blocked', async () => {
    const pend = await P.registerBusiness(app);
    const p = await view(pend.business.id);
    expect([p.status, p.body.business.status]).toEqual([200, 'pending']);
    await P.setStatus(A.bid, 'suspended');
    const s = await view(A.bid);
    expect([s.status, s.body.business.status]).toEqual([200, 'suspended']);
    expect((await owned(A.biz)).status).toBe(403);
    await P.setStatus(A.bid, 'active');
  });

  test('viewing writes nothing', async () => {
    const count = async () => (await prisma.$queryRaw`
      SELECT (SELECT count(*)::int FROM nexus_bills) AS bills,
             (SELECT count(*)::int FROM nexus_loyalty_entries) AS loyalty,
             (SELECT string_agg(status || "updatedAt"::text, ',' ORDER BY id) FROM nexus_businesses) AS biz`)[0];
    const before = await count();
    for (let i = 0; i < 3; i++) await view(A.bid);
    expect(await count()).toEqual(before);
  });

  test('limit per admin, and 404s count too (S99)', async () => {
    const limited = makeApp({ rateLimit: { adminDashboard: { limit: 2 } } });
    const go = (id, key) => request(limited).get(`/api/admin/businesses/${id}/dashboard`).set('X-Admin-Key', key).query({ bounds: bnd() });
    expect([(await go(A.bid, admin.key)).status, (await go(A.bid, admin.key)).status, (await go(A.bid, admin.key)).status]).toEqual([200, 200, 429]);
    const other = await P.createTestAdmin();
    expect((await go(A.bid, other.key)).status).toBe(200);
    const third = await P.createTestAdmin();
    const bad = () => go(require('crypto').randomUUID(), third.key);
    expect([(await bad()).status, (await bad()).status, (await go(A.bid, third.key)).status]).toEqual([404, 404, 429]);
  });
});
