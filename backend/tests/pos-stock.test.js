// Phase 16, T7: the stock ledger, serials, bounds, the pending-only serial cap and races.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(120_000);
let app, owner;
const stock = (o, id, body, a = app) => request(a).post(`/api/pos/items/${id}/stock`).set(P.bearer(o.token)).send(body);
const ledgerSum = async (itemId) => {
  const rows = await prisma.$queryRaw`SELECT COALESCE(sum("qtyMilli"), 0)::int AS s, count(*)::int AS n
    FROM nexus_stock_movements WHERE "itemId" = ${itemId}`;
  return rows[0];
};
const stockOf = async (id) => (await prisma.catalogItem.findUnique({ where: { id } })).stockMilli;

beforeAll(async () => {
  app = makeApp();
  owner = await P.ownerReady(app);
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('restock then count: stockMilli always equals the ledger sum; a same count writes no row', async () => {
  const item = await P.addItem(app, owner);
  const a = await stock(owner, item.id, { kind: 'restock', qty: 5, note: 'Delivery' });
  expect(a.status).toBe(200);
  expect(a.body.item.stockMilli).toBe(5000);
  expect((await ledgerSum(item.id)).s).toBe(5000);
  const b = await stock(owner, item.id, { kind: 'adjustment', countedQty: 3 });
  expect(b.body.item.stockMilli).toBe(3000);
  expect(await ledgerSum(item.id)).toEqual({ s: 3000, n: 2 });
  const same = await stock(owner, item.id, { kind: 'adjustment', countedQty: 3 });
  expect(same.status).toBe(200);
  expect(await ledgerSum(item.id)).toEqual({ s: 3000, n: 2 });
  const mv = await request(app).get(`/api/pos/items/${item.id}/movements`).set(P.bearer(owner.token));
  expect(mv.body.movements.map((m) => m.qtyMilli)).toEqual([-2000, 5000]);
  expect(mv.body.movements[1]).toMatchObject({ kind: 'restock', note: 'Delivery', staffName: 'Lina Haddad', serial: null });
});

test('serials: restock adds N serials and N rows; duplicates and missing serials → 409 with no rows', async () => {
  const item = await P.addItem(app, owner, { serialTracked: true });
  const add = await stock(owner, item.id, { kind: 'restock', serials: ['S-1', 'S-2', 'S-3'] });
  expect(add.status).toBe(200);
  expect(add.body.item.stockMilli).toBe(3000);
  expect(await ledgerSum(item.id)).toEqual({ s: 3000, n: 3 });

  const dup = await stock(owner, item.id, { kind: 'restock', serials: ['S-4', 'S-2'] });
  expect(dup.status).toBe(409);
  expect(dup.body).toEqual({ error: 'Some serial numbers already exist.', serials: ['S-2'] });
  expect(await ledgerSum(item.id)).toEqual({ s: 3000, n: 3 });

  const rm = await stock(owner, item.id, { kind: 'adjustment', removeSerials: ['S-1'], note: 'Damaged' });
  expect(rm.status).toBe(200);
  expect(rm.body.item.stockMilli).toBe(2000);
  const again = await stock(owner, item.id, { kind: 'adjustment', removeSerials: ['S-1', 'NOPE'] });
  expect(again.status).toBe(409);
  expect(again.body).toEqual({ error: 'Some serial numbers are not in stock.', serials: ['NOPE', 'S-1'] });
  expect(await ledgerSum(item.id)).toEqual({ s: 2000, n: 4 });
});

test('the wrong body for the item → 400; stock on an untracked item → 400', async () => {
  const plain = await P.addItem(app, owner);
  const serial = await P.addItem(app, owner, { serialTracked: true });
  const untracked = await P.addItem(app, owner, { trackStock: false });
  expect((await stock(owner, plain.id, { kind: 'restock', serials: ['X'] })).status).toBe(400);
  expect((await stock(owner, serial.id, { kind: 'restock', qty: 1 })).status).toBe(400);
  expect((await stock(owner, serial.id, { kind: 'adjustment', countedQty: 1 })).status).toBe(400);
  expect((await stock(owner, untracked.id, { kind: 'restock', qty: 1 })).status).toBe(400);
  expect((await ledgerSum(plain.id)).n + (await ledgerSum(serial.id)).n + (await ledgerSum(untracked.id)).n).toBe(0);
});

test('a service refuses all four stock modes (S85)', async () => {
  const svc = await P.addItem(app, owner, { kind: 'service' });
  for (const body of [
    { kind: 'restock', qty: 1 }, { kind: 'adjustment', countedQty: 3 },
    { kind: 'restock', serials: ['S-1'] }, { kind: 'adjustment', removeSerials: ['S-1'] },
  ]) {
    const res = await stock(owner, svc.id, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("This kind of stock change doesn't fit this item.");
  }
  expect(await ledgerSum(svc.id)).toEqual({ s: 0, n: 0 });
});

test.each([
  ['201 serials', { kind: 'restock', serials: Array.from({ length: 201 }, (_, i) => `B-${i}`) }],
  ['qty 100,001', { kind: 'restock', qty: 100_001 }],
  ['qty 0', { kind: 'restock', qty: 0 }],
  ['a 201-char note', { kind: 'restock', qty: 1, note: 'x'.repeat(201) }],
  ['a count of 1,000,001', { kind: 'adjustment', countedQty: 1_000_001 }],
  ['a float qty', { kind: 'restock', qty: 1.5 }],
  ['a list with a serial twice', { kind: 'restock', serials: ['A', 'A'] }],
  ['no kind', { qty: 1 }],
])('400 for %s, nothing written', async (_label, body) => {
  const item = await P.addItem(app, owner, { serialTracked: Boolean(body.serials) });
  const res = await stock(owner, item.id, body);
  expect(res.status).toBe(400);
  expect((await ledgerSum(item.id)).n).toBe(0);
});

test('a result beyond 1,000,000 units → 400 and nothing written', async () => {
  const item = await P.addItem(app, owner);
  await stock(owner, item.id, { kind: 'adjustment', countedQty: 1_000_000 });
  const res = await stock(owner, item.id, { kind: 'restock', qty: 1 });
  expect(res.status).toBe(400);
  expect(await stockOf(item.id)).toBe(1_000_000_000);
  expect((await ledgerSum(item.id)).n).toBe(1);
});

test('serial cap (posCaps.serials 5): pending → 409 and 0 rows; after approval → 200 (S10b)', async () => {
  const capped = makeApp({ posCaps: { serials: 5 } });
  const o = await P.ownerReady(capped);
  const item = await P.addItem(capped, o, { serialTracked: true });
  const six = Array.from({ length: 6 }, (_, i) => `CAP-${i}`);
  const res = await stock(o, item.id, { kind: 'restock', serials: six }, capped);
  expect(res.status).toBe(409);
  expect(res.body.error).toBe('This business has reached the serial number limit.');
  expect(await prisma.itemSerial.count({ where: { businessId: o.business.id } })).toBe(0);
  expect((await ledgerSum(item.id)).n).toBe(0);
  await P.setStatus(o.business.id, 'active');
  const ok = await stock(o, item.id, { kind: 'restock', serials: six }, capped);
  expect(ok.status).toBe(200);
  expect(await prisma.itemSerial.count({ where: { businessId: o.business.id } })).toBe(6);
});

test('S8: an injection-shaped serial and a quoted note are stored verbatim', async () => {
  const item = await P.addItem(app, owner, { serialTracked: true });
  const serial = "'; DROP TABLE x; --";
  const note = 'it\'s "$1"';
  expect((await stock(owner, item.id, { kind: 'restock', serials: [serial], note })).status).toBe(200);
  const mv = await request(app).get(`/api/pos/items/${item.id}/movements`).set(P.bearer(owner.token));
  expect(mv.body.movements[0]).toMatchObject({ serial, note });
});

test('S9: the DB refuses an UPDATE of a ledger row', async () => {
  const item = await P.addItem(app, owner);
  await stock(owner, item.id, { kind: 'restock', qty: 1 });
  await expect(prisma.$executeRaw`UPDATE nexus_stock_movements SET "qtyMilli" = 5 WHERE "itemId" = ${item.id}`)
    .rejects.toThrow();
  expect((await ledgerSum(item.id)).s).toBe(1000);
});

test('parallel: 10 restocks of 1 → stock 10; 5 parallel counts keep ledger sum = stockMilli', async () => {
  const item = await P.addItem(app, owner);
  const res = await Promise.all(Array.from({ length: 10 }, () => stock(owner, item.id, { kind: 'restock', qty: 1 })));
  expect(res.every((r) => r.status === 200)).toBe(true);
  expect(await stockOf(item.id)).toBe(10_000);
  await Promise.all([4, 7, 2, 9, 5].map((n) => stock(owner, item.id, { kind: 'adjustment', countedQty: n })));
  expect((await ledgerSum(item.id)).s).toBe(await stockOf(item.id));
});

test('serial race: two parallel restocks with the same serial → one 200 and one 409', async () => {
  const a = await P.addItem(app, owner, { serialTracked: true });
  const b = await P.addItem(app, owner, { serialTracked: true });
  const res = await Promise.all([
    stock(owner, a.id, { kind: 'restock', serials: ['RACE-1'] }),
    stock(owner, b.id, { kind: 'restock', serials: ['RACE-1'] }),
  ]);
  expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(res.find((r) => r.status === 409).body.serials).toEqual(['RACE-1']);
});

test('GET serials returns at most 200 plus the right total', async () => {
  const item = await P.addItem(app, owner, { serialTracked: true });
  await stock(owner, item.id, { kind: 'restock', serials: Array.from({ length: 200 }, (_, i) => `M-${String(i).padStart(3, '0')}`) });
  await stock(owner, item.id, { kind: 'restock', serials: ['M-200', 'M-201', 'M-202'] });
  const res = await request(app).get(`/api/pos/items/${item.id}/serials`).set(P.bearer(owner.token));
  expect(res.status).toBe(200);
  expect(res.body.serials).toHaveLength(200);
  expect(res.body.total).toBe(203);
  expect(res.body.serials[0]).toBe('M-000');
  expect((await request(app).get(`/api/pos/items/${item.id}/serials?status=gone`).set(P.bearer(owner.token))).status).toBe(400);
});
