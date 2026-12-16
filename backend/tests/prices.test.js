// Extra 4: GET /api/user/prices (S171, S172) and queryPrices.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { queryPrices } = require('../src/lib/spendingQueries');
const { registerUser, makeApp, cleanup } = require('./helpers');

jest.setTimeout(120_000);
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const ago = (days) => new Date(Date.now() - days * 86400000);
let app;
const prices = (u) => request(app).get('/api/user/prices').set(auth(u.token));
const buy = (u, storeName, days, lines, extra = {}) => prisma.receipt.create({
  data: { userId: u.user.id, source: 'user', storeName, category: 'Food', totalAmount: 10, items: [], pointsEarned: 0, createdAt: ago(days), lineItems: lines, ...extra },
});
const it = (name, unitPrice, extra = {}) => ({ name, qty: 1, unitPrice, ...extra });

beforeAll(() => { app = makeApp(); });
afterAll(cleanup);

test('two stores: the latest price at each store, cheapest first, no ids in the reply', async () => {
  const u = await registerUser(app);
  await buy(u, 'Carrefour', 30, [it('Milk 1L', 1.4)]);
  await buy(u, 'carrefour ', 5, [it('MILK  1l', 1.1)]); // same store (trim, case), same item (case, spaces): the newer price wins
  await buy(u, 'Zain Mart', 10, [it('milk 1l', 0.95)]);
  await buy(u, 'Only here', 3, [it('Bread', 0.5)]); // one store: nothing to compare
  const res = await prices(u);
  expect(res.status).toBe(200);
  expect(res.body.products).toHaveLength(1);
  const [p] = res.body.products;
  expect(p.name).toBe('MILK  1l');
  expect(p.stores.map((s) => [s.storeName, s.price])).toEqual([['Zain Mart', 0.95], ['carrefour', 1.1]]);
  expect(Object.keys(p.stores[0]).sort()).toEqual(['date', 'price', 'storeName']);
  expect(JSON.stringify(res.body)).not.toMatch(/userId|receiptId|"id"/);
});

test('empty when there is nothing to compare', async () => {
  const u = await registerUser(app);
  expect((await prices(u)).body).toEqual({ products: [] });
});

test('tax, service, delivery, discount and reward lines; before-tax receipts; damaged JSON', async () => {
  const u = await registerUser(app);
  await buy(u, 'A', 4, [it('Rice', 2), it('Service charge', 3), it('خدمة', 3), it('Delivery fee', 4), it('Rice discount', 1, { kind: 'discount' }), it('Points reward', 1, { kind: 'credit' })]);
  await buy(u, 'B', 3, [it('Rice', 1.8), it('Service charge', 2), it('Delivery fee', 3), it('خدمة', 2), it('Rice discount', 1, { kind: 'discount' })]);
  await buy(u, 'C', 2, [it('Tea', 1), it('TAX', 0.16)]); // scanned tax line: C's prices are before tax
  await buy(u, 'D', 1, [it('Tea', 5), it('VAT 16%', 0.8)]);
  await buy(u, 'E', 1, [it('Soap', 2), it('Soap', 1, { kind: 'tax' })]);
  await buy(u, 'F', 1, [it('Soap', 1.5)]);
  await buy(u, 'I', 1, [it('Soap', 0.5), it('Tax (16%)', 0.08)]); // brackets: still a tax line, so I's Soap is before tax
  await buy(u, 'G', 1, [{ name: 5, unitPrice: 2 }, 'plain text', null, { name: 'Rice', unitPrice: 'x' }, { name: 'Rice', unitPrice: 0 }, { name: 'Rice', unitPrice: -1 }]);
  await prisma.receipt.create({ data: { userId: u.user.id, source: 'user', storeName: 'H', category: 'Food', totalAmount: 1, items: [], lineItems: { not: 'an array' } } });
  await prisma.$executeRaw`UPDATE nexus_receipts SET "lineItems" = '"text"'::jsonb WHERE "userId" = ${u.user.id} AND "storeName" = 'H'`;
  const res = await prices(u);
  expect(res.status).toBe(200);
  expect(res.body.products.map((p) => [p.name, p.stores.map((s) => s.storeName)])).toEqual([['Rice', ['B', 'A']]]);
});

test('S171: another user\'s cheaper price never appears', async () => {
  const u = await registerUser(app);
  const o = await registerUser(app);
  await buy(u, 'Shop 1', 4, [it('Eggs', 3)]);
  await buy(o, 'Shop 2', 3, [it('Eggs', 1)]);
  expect((await prices(u)).body).toEqual({ products: [] });
  await buy(u, 'Shop 3', 2, [it('Eggs', 2.5)]);
  expect((await prices(u)).body.products[0].stores.map((s) => s.price)).toEqual([2.5, 3]);
});

test('older than 12 months is ignored; S172: only the newest [cap] receipts are read; products capped at 50', async () => {
  const u = await registerUser(app);
  await buy(u, 'Old', 400, [it('Jam', 1)]);
  await buy(u, 'New', 4, [it('Jam', 2)]);
  expect((await prices(u)).body).toEqual({ products: [] });
  await buy(u, 'Mid', 3, [it('Jam', 3)]);
  expect((await queryPrices(u.user.id)).products).toHaveLength(1);
  expect((await queryPrices(u.user.id, { cap: 1 })).products).toHaveLength(0); // only the newest receipt is read

  const m = await registerUser(app);
  const lines = Array.from({ length: 60 }, (_, i) => it(`Thing ${i}`, 1 + i / 100));
  await buy(m, 'S1', 2, lines);
  await buy(m, 'S2', 1, lines.map((l) => ({ ...l, unitPrice: l.unitPrice + 1 })));
  expect((await prices(m)).body.products).toHaveLength(50);
});
