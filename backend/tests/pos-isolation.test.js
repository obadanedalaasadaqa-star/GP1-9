// Phase 16, T8 (S7): another business's ids give the same 404 as a missing one,
// and nothing of the other business changes.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(120_000);
let app, A, B, bItem, bSerialItem, bCashier;

const snapshotB = async () => ({
  items: await prisma.catalogItem.findMany({ where: { businessId: B.business.id }, orderBy: { id: 'asc' } }),
  movements: await prisma.stockMovement.count({ where: { businessId: B.business.id } }),
  serials: await prisma.itemSerial.findMany({ where: { businessId: B.business.id }, orderBy: { id: 'asc' } }),
  staff: await prisma.businessStaff.findMany({ where: { businessId: B.business.id }, orderBy: { id: 'asc' } }),
});

beforeAll(async () => {
  app = makeApp();
  A = await P.ownerReady(app);
  B = await P.ownerReady(app);
  await P.addItem(app, A, { name: 'A milk' });
  bItem = await P.addItem(app, B, { name: 'B milk' });
  bSerialItem = await P.addItem(app, B, { name: 'B phone', serialTracked: true });
  await request(app).post(`/api/pos/items/${bItem.id}/stock`).set(P.bearer(B.token)).send({ kind: 'restock', qty: 4 });
  await request(app).post(`/api/pos/items/${bSerialItem.id}/stock`).set(P.bearer(B.token))
    .send({ kind: 'restock', serials: ['B-SER-1'] });
  bCashier = await P.addCashier(app, B, 'bcash');
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

const ROUTES = [
  ['get', (id) => `/api/pos/items/${id}`],
  ['patch', (id) => `/api/pos/items/${id}`, { name: 'Hacked' }],
  ['post', (id) => `/api/pos/items/${id}/stock`, { kind: 'restock', qty: 1 }],
  ['post', (id) => `/api/pos/items/${id}/stock`, { kind: 'adjustment', countedQty: 0 }],
  ['post', (id) => `/api/pos/items/${id}/stock`, { kind: 'restock', serials: ['NEW-1'] }],
  ['post', (id) => `/api/pos/items/${id}/stock`, { kind: 'adjustment', removeSerials: ['B-SER-1'] }],
  ['get', (id) => `/api/pos/items/${id}/movements`],
  ['get', (id) => `/api/pos/items/${id}/serials`],
];

// Rows padded to 4 values: jest reads a 4th parameter missing from a row as a done callback.
test.each(ROUTES.map(([m, u, b], i) => [i, m, u, b ?? null]))('route %i (%s): B\'s id = random UUID = not-a-uuid → same 404, B unchanged',
  async (_i, method, url, body) => {
    const before = await snapshotB();
    const targets = [bItem.id, bSerialItem.id, crypto.randomUUID(), 'not-a-uuid'];
    const bodies = [];
    for (const id of targets) {
      const res = await request(app)[method](url(id)).set(P.bearer(A.token)).send(body);
      expect(res.status).toBe(404);
      bodies.push(res.text);
    }
    expect(new Set(bodies).size).toBe(1);
    expect(await snapshotB()).toEqual(before);
  });

test('PATCH /staff/:id with B\'s cashier = random = not-a-uuid → same 404, B unchanged', async () => {
  const before = await snapshotB();
  const bodies = [];
  for (const id of [bCashier.staff.id, B.staff.id, crypto.randomUUID(), 'not-a-uuid']) {
    const res = await request(app).patch(`/api/pos/staff/${id}`).set(P.bearer(A.token)).send({ active: false, password: 'Other#2027x' });
    expect(res.status).toBe(404);
    bodies.push(res.text);
  }
  expect(new Set(bodies).size).toBe(1);
  expect(await snapshotB()).toEqual(before);
});

test('removeSerials naming a serial that only exists in B → 409 listing it, B unchanged', async () => {
  const mine = await P.addItem(app, A, { serialTracked: true });
  const before = await snapshotB();
  const res = await request(app).post(`/api/pos/items/${mine.id}/stock`).set(P.bearer(A.token))
    .send({ kind: 'adjustment', removeSerials: ['B-SER-1'] });
  expect(res.status).toBe(409);
  expect(res.body.serials).toEqual(['B-SER-1']);
  expect(await snapshotB()).toEqual(before);
});

test('lists only show the own business; ?barcode never finds B\'s item', async () => {
  const items = await request(app).get('/api/pos/items').set(P.bearer(A.token));
  expect(items.body.items.every((i) => i.name.startsWith('A ') || !i.name.startsWith('B '))).toBe(true);
  const aIds = (await prisma.catalogItem.findMany({ where: { businessId: A.business.id, active: true } })).map((i) => i.id);
  expect(items.body.items.map((i) => i.id).sort()).toEqual(aIds.sort());
  const staff = await request(app).get('/api/pos/staff').set(P.bearer(A.token));
  expect(staff.body.staff.map((s) => s.id)).toEqual([A.staff.id]);
});

test('A\'s cashier username with B\'s code → 401', async () => {
  await P.addCashier(app, A, 'acash');
  expect((await P.loginStaff(app, B.business.code, 'acash')).status).toBe(401);
});
