// Phase 16, T6: catalogue items (paging and search are in pos-catalogue.test.js).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(90_000);
let app, owner;
const post = (o, body) => request(app).post('/api/pos/items').set(P.bearer(o.token)).send(body);
const patch = (o, id, body) => request(app).patch(`/api/pos/items/${id}`).set(P.bearer(o.token)).send(body);

beforeAll(async () => {
  app = makeApp();
  owner = await P.ownerReady(app);
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('create, edit, archive; GET /items/:id still returns the archived item', async () => {
  const created = await post(owner, { name: 'Almarai milk 1L', category: 'Dairy', priceFils: 1250, barcode: ' 6281007031153 ' });
  expect(created.status).toBe(201);
  const { item } = created.body;
  expect(item).toMatchObject({
    kind: 'product', name: 'Almarai milk 1L', category: 'Dairy', priceFils: 1250, taxRateBp: null,
    barcode: '6281007031153', trackStock: true, serialTracked: false, stockMilli: 0, active: true,
  });
  const edited = await patch(owner, item.id, { priceFils: 1300, taxRateBp: 800, category: '' });
  expect(edited.status).toBe(200);
  expect(edited.body.item).toMatchObject({ priceFils: 1300, taxRateBp: 800, category: null });
  const archived = await patch(owner, item.id, { active: false });
  expect(archived.body.item.active).toBe(false);
  const got = await request(app).get(`/api/pos/items/${item.id}`).set(P.bearer(owner.token));
  expect(got.status).toBe(200);
  expect(got.body.item.active).toBe(false);
});

test.each([
  ['a float price', { name: 'A', priceFils: 12.5 }],
  ['a string price', { name: 'A', priceFils: '1250' }],
  ['a negative price', { name: 'A', priceFils: -1 }],
  ['a price over 100,000 JD', { name: 'A', priceFils: 100_000_001 }],
  ['no name', { priceFils: 1 }],
  ['an 81-char name', { name: 'x'.repeat(81), priceFils: 1 }],
  ['a barcode with a space', { name: 'A', priceFils: 1, barcode: '12 34' }],
  ['a tax over 100%', { name: 'A', priceFils: 1, taxRateBp: 10001 }],
  ['kind gift', { name: 'A', priceFils: 1, kind: 'gift' }],
])('400 for %s', async (_label, body) => {
  const res = await post(owner, body);
  expect(res.status).toBe(400);
});

const SVC = "Services don't keep stock.";
const svc = (body = {}) => post(owner, { name: `Labour ${P.uniq()}`, priceFils: 5000, kind: 'service', ...body });

test('POST service → 201 with no stock; stock fields are refused (S83)', async () => {
  const res = await svc({ category: 'Labour' });
  expect(res.status).toBe(201);
  expect(res.body.item).toMatchObject({ kind: 'service', trackStock: false, serialTracked: false, stockMilli: 0 });
  for (const f of ['trackStock', 'serialTracked']) {
    const bad = await svc({ [f]: true });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe(SVC);
  }
});

test('PATCH a service: stock settings → 400 and nothing changes; price, name, archive → 200 (S84)', async () => {
  const item = (await svc()).body.item;
  for (const body of [{ trackStock: true }, { serialTracked: true }, { lowStockQty: 5 }]) {
    const res = await patch(owner, item.id, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(SVC);
  }
  const mixed = await patch(owner, item.id, { name: 'X', trackStock: true });
  expect(mixed.status).toBe(400);
  const row = (await request(app).get(`/api/pos/items/${item.id}`).set(P.bearer(owner.token))).body.item;
  expect(row.name).toBe(item.name);
  expect(row.lowStockQty).toBeNull();
  const ok = await patch(owner, item.id, { priceFils: 6000, name: 'Labour 2', active: false });
  expect(ok.status).toBe(200);
  expect(ok.body.item).toMatchObject({ priceFils: 6000, name: 'Labour 2', active: false, kind: 'service' });
});

test('PATCH lowStockQty: menu item → 400 menu text; tracked product → 200', async () => {
  const menu = await P.addItem(app, owner, { kind: 'menu_item' });
  const res = await patch(owner, menu.id, { lowStockQty: 5 });
  expect(res.status).toBe(400);
  expect(res.body.error).toBe("Menu items don't keep stock. Their recipe does.");
  const prod = await P.addItem(app, owner);
  expect((await patch(owner, prod.id, { lowStockQty: 5 })).body.item.lowStockQty).toBe(5);
});

test('another business gets the same 404 for a service as for a malformed id (S84)', async () => {
  const item = (await svc()).body.item;
  const other = await P.ownerReady(app);
  const foreign = await patch(other, item.id, { trackStock: true });
  const bad = await patch(other, 'not-a-uuid', { trackStock: true });
  expect(foreign.status).toBe(404);
  expect(foreign.body).toEqual(bad.body);
});

test('GET /items?kind=service lists only services; a cashier cannot create one', async () => {
  const o = await P.ownerReady(app);
  await P.addItem(app, o);
  const s = (await post(o, { name: 'Wash', priceFils: 3000, kind: 'service' })).body.item;
  const list = await request(app).get('/api/pos/items').set(P.bearer(o.token)).query({ kind: 'service' });
  expect(list.body.items.map((i) => i.id)).toEqual([s.id]);
  const cashier = await P.addCashier(app, o);
  expect((await post(cashier, { name: 'W', priceFils: 1, kind: 'service' })).status).toBe(403);
});

test('DB rule: a service can never be set to track stock', async () => {
  const item = (await svc()).body.item;
  await expect(prisma.$executeRaw`UPDATE nexus_catalog_items SET "trackStock" = true WHERE id = ${item.id}`)
    .rejects.toThrow(/nexus_catalog_items_service_stock_check/);
});

test('the same barcode twice in one business → 409; in another business → 201', async () => {
  expect((await post(owner, { name: 'A', priceFils: 1, barcode: 'DUP-1' })).status).toBe(201);
  const again = await post(owner, { name: 'B', priceFils: 1, barcode: 'DUP-1' });
  expect(again.status).toBe(409);
  expect(again.body.error).toBe('This barcode is already used by another item.');
  const other = await P.ownerReady(app);
  expect((await post(other, { name: 'A', priceFils: 1, barcode: 'DUP-1' })).status).toBe(201);
  const b = await P.addItem(app, owner, { barcode: 'DUP-2' });
  const clash = await patch(owner, b.id, { barcode: 'DUP-1' });
  expect(clash.status).toBe(409);
});

test('changing trackStock or serialTracked with stock → 409; with 0 → 200', async () => {
  const item = await P.addItem(app, owner);
  await request(app).post(`/api/pos/items/${item.id}/stock`).set(P.bearer(owner.token)).send({ kind: 'restock', qty: 3 });
  const res = await patch(owner, item.id, { trackStock: false });
  expect(res.status).toBe(409);
  expect(res.body.error).toBe('Stock tracking can only change when stock is 0.');
  expect((await patch(owner, item.id, { serialTracked: true })).status).toBe(409);
  const empty = await P.addItem(app, owner);
  const ok = await patch(owner, empty.id, { serialTracked: true });
  expect(ok.status).toBe(200);
  expect(ok.body.item).toMatchObject({ serialTracked: true, trackStock: true });
  const off = await patch(owner, empty.id, { trackStock: false });
  expect(off.body.item).toMatchObject({ serialTracked: false, trackStock: false });
});

test('a cashier gets 403 on create and edit', async () => {
  const cashier = await P.addCashier(app, owner);
  const item = await P.addItem(app, owner);
  expect((await post(cashier, { name: 'A', priceFils: 1 })).status).toBe(403);
  expect((await patch(cashier, item.id, { name: 'B' })).status).toBe(403);
});

test('item cap (posCaps.items 2): pending → 409 and no row; active → 201 (D11)', async () => {
  const capped = makeApp({ posCaps: { items: 2 } });
  const o = await P.ownerReady(capped);
  await P.addItem(capped, o);
  await P.addItem(capped, o);
  const third = await request(capped).post('/api/pos/items').set(P.bearer(o.token)).send({ name: 'C', priceFils: 1 });
  expect(third.status).toBe(409);
  expect(third.body.error).toBe('A business can have up to 5,000 items.');
  expect(await prisma.catalogItem.count({ where: { businessId: o.business.id } })).toBe(2);
  await P.setStatus(o.business.id, 'active');
  const after = await request(capped).post('/api/pos/items').set(P.bearer(o.token)).send({ name: 'C', priceFils: 1 });
  expect(after.status).toBe(201);
});

test('PATCH /business sets and clears specialty, renames the store and checks tax', async () => {
  const set = await request(app).patch('/api/pos/business').set(P.bearer(owner.token))
    .send({ name: 'Fresh Mart 2', specialty: 'Car repair', taxRateBp: 800, pricesIncludeTax: false });
  expect(set.status).toBe(200);
  expect(set.body.business).toMatchObject({ name: 'Fresh Mart 2', specialty: 'Car repair', taxRateBp: 800, pricesIncludeTax: false });
  const row = await prisma.business.findUnique({ where: { id: owner.business.id }, include: { store: true } });
  expect(row.store.name).toBe('Fresh Mart 2');
  const cleared = await request(app).patch('/api/pos/business').set(P.bearer(owner.token)).send({ specialty: '' });
  expect(cleared.body.business.specialty).toBeNull();
  const nulled = await request(app).patch('/api/pos/business').set(P.bearer(owner.token)).send({ specialty: null });
  expect(nulled.status).toBe(200);
  expect((await request(app).patch('/api/pos/business').set(P.bearer(owner.token)).send({ taxRateBp: 10001 })).status).toBe(400);
  expect((await request(app).patch('/api/pos/business').set(P.bearer(owner.token)).send({})).status).toBe(400);
});

test('lowStockQty (Phase 19): set on create, edit, clear with null, bounds, and PATCH trackStock:false clears it', async () => {
  const made = await post(owner, { name: 'Low item', priceFils: 1000, lowStockQty: 8 });
  expect(made.status).toBe(201);
  expect(made.body.item.lowStockQty).toBe(8);
  const id = made.body.item.id;
  expect((await patch(owner, id, { lowStockQty: 0 })).body.item.lowStockQty).toBe(0);
  expect((await patch(owner, id, { lowStockQty: null })).body.item.lowStockQty).toBeNull();
  for (const bad of [-1, 1.5, 1_000_001, '5']) expect((await patch(owner, id, { lowStockQty: bad })).status).toBe(400);
  await patch(owner, id, { lowStockQty: 3 });
  const listed = await request(app).get('/api/pos/items').set(P.bearer(owner.token)).query({ q: 'Low item' });
  expect(listed.body.items[0].lowStockQty).toBe(3);
  const off = await patch(owner, id, { trackStock: false });
  expect(off.body.item).toMatchObject({ trackStock: false, lowStockQty: null });
});

test('imageUrl (Phase 24, S110): stored and returned, a bad PATCH changes nothing, null clears it', async () => {
  const img = 'https://images.openfoodfacts.org/images/products/301/762/401/0701/front_en.5.200.jpg';
  const made = await post(owner, { name: 'Photo item', priceFils: 1000, imageUrl: img });
  expect(made.status).toBe(201);
  expect(made.body.item.imageUrl).toBe(img);
  const id = made.body.item.id;
  const bad = await patch(owner, id, { imageUrl: 'https://evil.example/x.jpg' });
  expect(bad.status).toBe(400);
  expect(bad.body.error).toBe('Photo must be an Open Food Facts image link.');
  const got = await request(app).get(`/api/pos/items/${id}`).set(P.bearer(owner.token));
  expect(got.body.item.imageUrl).toBe(img);
  expect((await patch(owner, id, { imageUrl: null })).body.item.imageUrl).toBeNull();
  expect((await post(owner, { name: 'No photo', priceFils: 1 })).body.item.imageUrl).toBeNull();
});

test('favourite round-trips on create and edit, a non-boolean is 400 and a cashier gets 403 (S143)', async () => {
  const made = await post(owner, { name: 'Fav cola', priceFils: 500, favourite: true });
  expect(made.status).toBe(201);
  expect(made.body.item.favourite).toBe(true);
  expect((await post(owner, { name: 'Plain', priceFils: 500 })).body.item.favourite).toBe(false);
  const off = await patch(owner, made.body.item.id, { favourite: false });
  expect(off.body.item.favourite).toBe(false);
  expect((await patch(owner, made.body.item.id, { favourite: true })).body.item.favourite).toBe(true);
  for (const bad of ['yes', 1, null, []]) expect((await patch(owner, made.body.item.id, { favourite: bad })).status).toBe(400);
  expect((await post(owner, { name: 'Bad', priceFils: 500, favourite: 'true' })).status).toBe(400);
  const cashier = await P.addCashier(app, owner);
  const res = await patch(cashier, made.body.item.id, { favourite: false });
  expect(res.status).toBe(403);
  expect((await request(app).get(`/api/pos/items/${made.body.item.id}`).set(P.bearer(owner.token))).body.item.favourite).toBe(true);
  // the catalogue delta carries it with the stock fields
  const cat = await request(app).get('/api/pos/catalog').set(P.bearer(cashier.token));
  expect(cat.body.items.find((i) => i.id === made.body.item.id)).toMatchObject({ favourite: true, stockMilli: 0, lowStockQty: null });
});
