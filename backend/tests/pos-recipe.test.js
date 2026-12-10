// Phase 20: recipes (D1), item kinds (S77), the one-statement save (S75, S76, S82, D-Q1).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock, approve } = require('./posBillHelpers');

jest.setTimeout(180_000);
let app, owner, cashier, bun, cheese, burger;
const put = (who, id, body) => request(app).put(`/api/pos/items/${id}/recipe`).set(P.bearer(who.token)).send(body);
const get = (who, id) => request(app).get(`/api/pos/items/${id}/recipe`).set(P.bearer(who.token));
const patch = (id, body, who = owner) => request(app).patch(`/api/pos/items/${id}`).set(P.bearer(who.token)).send(body);
const menu = (who, name = 'Burger') => P.addItem(app, who, { name, priceFils: 3000, kind: 'menu_item' });
const lines = (...pairs) => ({ lines: pairs.map(([i, qty]) => ({ itemId: i.id, qty })) });
const names = (res) => res.body.recipe.map((r) => [r.name, r.qty]);

beforeAll(async () => {
  app = makeApp();
  owner = await P.ownerReady(app, { type: 'restaurant', category: 'Food' });
  await approve(owner.business.id);
  cashier = await P.addCashier(app, owner, 'till1');
});
beforeEach(async () => {
  bun = await P.addItem(app, owner, { name: 'Bun' });
  cheese = await P.addItem(app, owner, { name: 'Cheese' });
  burger = await menu(owner);
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('item kinds: menu_item is created without stock; tracking and kind changes are refused (S77)', async () => {
  expect(burger).toMatchObject({ kind: 'menu_item', trackStock: false, serialTracked: false });
  const bad = await request(app).post('/api/pos/items').set(P.bearer(owner.token))
    .send({ name: 'X', priceFils: 1, kind: 'menu_item', trackStock: true });
  expect(bad.status).toBe(400);
  for (const body of [{ trackStock: true }, { serialTracked: true }]) {
    const r = await patch(burger.id, body);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("Menu items don't keep stock. Their recipe does.");
  }
  expect((await patch(burger.id, { kind: 'product' })).status).toBe(400);
  expect((await patch(burger.id, { priceFils: 3500 })).body.item.priceFils).toBe(3500);
  const prod = await request(app).get('/api/pos/items?kind=product').set(P.bearer(owner.token));
  expect(prod.body.items.every((i) => i.kind === 'product')).toBe(true);
  const menus = await request(app).get('/api/pos/items?kind=menu_item').set(P.bearer(owner.token));
  expect(menus.body.items.some((i) => i.id === burger.id)).toBe(true);
  expect((await request(app).get('/api/pos/items?kind=x').set(P.bearer(owner.token))).status).toBe(400);
});

test('PUT replaces the recipe, sorted by name; GET matches; [] clears', async () => {
  const napkin = await P.addItem(app, owner, { name: 'Napkin' });
  expect(names(await get(owner, burger.id))).toEqual([]);
  const first = await put(owner, burger.id, lines([bun, 1], [cheese, 30]));
  expect(first.status).toBe(200);
  expect(names(first)).toEqual([['Bun', 1], ['Cheese', 30]]);
  expect(first.body.recipe[0]).toMatchObject({ itemId: bun.id, trackStock: true, serialTracked: false, active: true, stockQty: 0 });
  const second = await put(owner, burger.id, lines([bun, 2], [napkin, 5]));
  expect(names(second)).toEqual([['Bun', 2], ['Napkin', 5]]);
  expect(names(await get(cashier, burger.id))).toEqual([['Bun', 2], ['Napkin', 5]]);
  expect(names(await put(owner, burger.id, { lines: [] }))).toEqual([]);
  expect(names(await get(owner, burger.id))).toEqual([]);
  expect(names(await get(owner, bun.id))).toEqual([]); // a product has none
});

test('D-Q1 / S82: an unchanged line stays whatever its ingredient became; a changed line is checked', async () => {
  for (const [label, change] of [
    ['archived', (i) => patch(i.id, { active: false })],
    ['untracked', (i) => patch(i.id, { trackStock: false })],
    ['serial-tracked', (i) => patch(i.id, { serialTracked: true })],
  ]) {
    const m = await menu(owner, `M ${label}`);
    const b = await P.addItem(app, owner, { name: `B ${label}` });
    const c = await P.addItem(app, owner, { name: `C ${label}` });
    expect((await put(owner, m.id, lines([b, 1], [c, 30]))).status).toBe(200);
    expect((await change(c)).status).toBe(200);
    const keep = await put(owner, m.id, lines([b, 2], [c, 30]));
    expect(keep.status).toBe(200);
    expect(names(keep)).toEqual([[`B ${label}`, 2], [`C ${label}`, 30]]);
    const bad = await put(owner, m.id, lines([b, 3], [c, 40]));
    expect(bad.status).toBe(409);
    expect(bad.body).toMatchObject({ code: 'bad_ingredient', itemIds: [c.id] });
    expect(names(await get(owner, m.id))).toEqual([[`B ${label}`, 2], [`C ${label}`, 30]]);
  }
});

test('refusals: not a menu item, bad ingredients, one 404 (S76)', async () => {
  const prodPut = await put(owner, bun.id, lines([cheese, 1]));
  expect(prodPut.status).toBe(409);
  expect(prodPut.body.code).toBe('not_menu_item');

  const other = await P.ownerReady(app, { type: 'restaurant', category: 'Food' });
  const foreign = await P.addItem(app, other, { name: 'Foreign' });
  const archived = await P.addItem(app, owner, { name: 'Gone' });
  await patch(archived.id, { active: false });
  const untracked = await P.addItem(app, owner, { name: 'Free', trackStock: false });
  const serial = await P.addItem(app, owner, { name: 'Phone', serialTracked: true });
  const otherMenu = await menu(owner, 'Salad');
  for (const bad of [foreign, archived, untracked, serial, otherMenu, burger, { id: '3f2b8c1e-4a5d-4e6f-8a7b-9c0d1e2f3a4b' }]) {
    const r = await put(owner, burger.id, lines([bad, 1]));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'bad_ingredient', itemIds: [bad.id] });
  }
  const foreignMenu = await put(owner, foreign.id, lines([bun, 1]));
  const malformed = await put(owner, 'nope', lines([bun, 1]));
  expect(foreignMenu.status).toBe(404);
  expect(foreignMenu.body).toEqual(malformed.body);
  expect((await get(owner, foreign.id)).body).toEqual((await get(owner, 'nope')).body);
  expect(await prisma.$queryRaw`SELECT 1 FROM nexus_recipe_lines WHERE "menuItemId" = ${burger.id}`).toHaveLength(0);
});

test('a service has no recipe and is never an ingredient (S85)', async () => {
  const svc = await P.addItem(app, owner, { name: 'Labour', priceFils: 5000, kind: 'service' });
  const own = await put(owner, svc.id, lines([bun, 1]));
  expect(own.status).toBe(409);
  expect(own.body.code).toBe('not_menu_item');
  const asIngredient = await put(owner, burger.id, lines([svc, 1]));
  expect(asIngredient.status).toBe(409);
  expect(asIngredient.body).toMatchObject({ code: 'bad_ingredient', itemIds: [svc.id] });
  expect((await get(owner, svc.id)).body.recipe).toEqual([]);
});

test('400 for bad bodies', async () => {
  const id = bun.id;
  const bodies = [
    { lines: [{ itemId: id, qty: 0 }] }, { lines: [{ itemId: id, qty: 100_001 }] }, { lines: [{ itemId: id, qty: 1.5 }] },
    { lines: [{ itemId: id, qty: '1' }] }, { lines: [{ itemId: id, qty: 1 }, { itemId: id, qty: 2 }] },
    { lines: [{ itemId: id, qty: 1, extra: 1 }] }, { lines: [], extra: 1 }, { lines: {} }, [],
    { lines: Array.from({ length: 31 }, () => ({ itemId: id, qty: 1 })) },
  ];
  for (const b of bodies) expect((await put(owner, burger.id, b)).status).toBe(400);
});

test('a cashier can read but not save; a suspended business is refused; Arabic errors', async () => {
  expect((await put(cashier, burger.id, lines([bun, 1]))).status).toBe(403);
  expect((await get(cashier, burger.id)).status).toBe(200);
  const ar = await request(app).put(`/api/pos/items/${bun.id}/recipe`).set(P.bearer(owner.token))
    .set('Accept-Language', 'ar').send(lines([cheese, 1]));
  expect(ar.body.error).toBe('الوصفة لأصناف القائمة فقط.');
  const qar = await request(app).put(`/api/pos/items/${burger.id}/recipe`).set(P.bearer(owner.token))
    .set('Accept-Language', 'ar').send({ lines: [{ itemId: bun.id, qty: 0 }] });
  expect(qar.body.error).toBe('يلزم أن تكون كمية كل مكوّن عددًا صحيحًا من 1 إلى 100,000.');
  const s = await P.ownerReady(app, { type: 'restaurant', category: 'Food' });
  const m = await menu(s);
  await P.setStatus(s.business.id, 'suspended');
  expect((await put(s, m.id, { lines: [] })).status).toBe(403);
});

test('S75: a recipe save and a sale of the same ingredient never deadlock', async () => {
  const till = await P.addCashier(app, owner, 'tillrace');
  // the ingredient must sort BEFORE the menu item, the order that used to cross locks (ids are random: try a few)
  let lowIng = null;
  for (let i = 0; i < 40 && !lowIng; i += 1) {
    const x = await P.addItem(app, owner, { name: `Race ${i}`, priceFils: 500 });
    if (x.id < burger.id) lowIng = x;
  }
  if (!lowIng) return; // uuids are random; 40 misses is practically impossible
  await restock(app, owner, lowIng, 1000);
  for (let round = 0; round < 20; round += 1) {
    const save = put(owner, burger.id, round % 2 ? { lines: [] } : lines([lowIng, 1]));
    const pay = sell(app, till, payBody([line(lowIng, 1), line(burger, 1)]));
    const [s1, s2] = await Promise.all([save, pay]);
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(201);
  }
  const stock = (await prisma.catalogItem.findUnique({ where: { id: lowIng.id } })).stockMilli;
  const [sum] = await prisma.$queryRaw`SELECT COALESCE(sum("qtyMilli"), 0)::int AS s FROM nexus_stock_movements WHERE "itemId" = ${lowIng.id}`;
  expect(stock).toBe(sum.s);
});
