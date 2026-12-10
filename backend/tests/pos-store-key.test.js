// Phase 24, D2 (S105 to S108): the owner's store key for the receipt API.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { makeApp, registerUser, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(120_000);
let app, admin, customer, owner;
const mk = (o) => request(app).post('/api/pos/business/store-key').set(P.bearer(o.token));
const send = (key) => request(app).post('/api/store/receipts').set('X-Store-Key', key)
  .send({ customerSerial: customer.user.serialNumber, items: [{ name: 'Milk', qty: 2, unitPrice: 0.85 }], totalAmount: 1.7 });
const me = (key) => request(app).get('/api/store/me').set('X-Store-Key', key);
const setStatus = (o, status) => request(app).post(`/api/admin/businesses/${o.business.id}/status`)
  .set('X-Admin-Key', admin.key).send({ status });

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  app = makeApp();
  admin = await P.createTestAdmin();
  customer = await registerUser(app);
  owner = await P.ownerReady(app, { businessName: 'Key Mart' });
});
afterAll(async () => {
  jest.restoreAllMocks();
  await P.cleanupPos();
  await cleanup();
});

test('201 exactly { storeKey }, a nxs_sk_ key, and only its hash is stored (S108); a cashier gets 403', async () => {
  const o = await P.ownerReady(app);
  const res = await mk(o);
  expect(res.status).toBe(201);
  expect(Object.keys(res.body)).toEqual(['storeKey']);
  expect(res.body.storeKey).toMatch(/^nxs_sk_[0-9a-f]{48}$/);
  const store = await prisma.store.findFirst({ where: { business: { id: o.business.id } } });
  expect(store.apiKeyHash).toBe(crypto.createHash('sha256').update(res.body.storeKey).digest('hex'));
  expect(store.apiKeyHash).not.toBe(res.body.storeKey);
  const cash = await P.addCashier(app, o);
  const denied = await mk(cash);
  expect([denied.status, denied.body.code]).toEqual([403, 'owner_only']);
});

test('made while pending → 403; approved by the admin API → the same key works at once (S105)', async () => {
  const o = await P.ownerReady(app, { businessName: 'Pending Mart' });
  const { storeKey } = (await mk(o)).body;
  const refused = await send(storeKey);
  expect([refused.status, refused.body]).toEqual([403, { error: 'This business is not approved to send receipts.' }]);
  expect((await setStatus(o, 'active')).status).toBe(200);
  const ok = await send(storeKey);
  expect(ok.status).toBe(201);
  expect(await prisma.receipt.findFirst({ where: { userId: customer.user.id, storeName: 'Pending Mart' } })).toMatchObject({ category: 'Supermarket' });
});

test('/api/store/me keeps its three keys (S105); a business A key always sends as A', async () => {
  const a = await P.ownerReady(app, { businessName: 'Mart A' });
  const b = await P.ownerReady(app, { businessName: 'Mart B' });
  await setStatus(a, 'active'); await setStatus(b, 'active');
  const ka = (await mk(a)).body.storeKey;
  const kb = (await mk(b)).body.storeKey;
  const res = await me(ka);
  expect(Object.keys(res.body).sort()).toEqual(['category', 'id', 'name']);
  expect(res.body.name).toBe('Mart A');
  expect((await me(kb)).body.name).toBe('Mart B');
});

test('replacing the key stops the old one at once, even with the cache warm (S107)', async () => {
  const o = await P.ownerReady(app);
  await setStatus(o, 'active');
  const k1 = (await mk(o)).body.storeKey;
  expect((await me(k1)).status).toBe(200); // warms the cache
  const k2 = (await mk(o)).body.storeKey;
  expect((await me(k1)).status).toBe(401);
  expect((await me(k2)).status).toBe(200);
});

test('a suspension stops a warm key at once (S107)', async () => {
  const o = await P.ownerReady(app);
  await setStatus(o, 'active');
  const k = (await mk(o)).body.storeKey;
  expect((await me(k)).status).toBe(200);
  expect((await setStatus(o, 'suspended')).status).toBe(200);
  expect((await me(k)).status).toBe(403);
});

test('a refused real key costs quota like a wrong one: limit 2 → 403, 403, 429 (S106)', async () => {
  const limited = makeApp({ rateLimit: { storeAuth: { limit: 2 } } });
  const o = await P.ownerReady(limited);
  const { storeKey } = (await request(limited).post('/api/pos/business/store-key').set(P.bearer(o.token))).body;
  const call = () => request(limited).get('/api/store/me').set('X-Store-Key', storeKey);
  expect([(await call()).status, (await call()).status, (await call()).status]).toEqual([403, 403, 429]);
});

test('the key is in no log line (S108)', async () => {
  const lines = [];
  console.log.mockImplementation((...a) => lines.push(a.join(' ')));
  const err = jest.spyOn(console, 'error').mockImplementation((...a) => lines.push(a.join(' ')));
  const { storeKey } = (await mk(owner)).body;
  err.mockRestore();
  console.log.mockImplementation(() => {});
  expect(lines.some((l) => l.includes('[pos] store-key'))).toBe(true);
  expect(lines.join('\n')).not.toContain(storeKey);
});
