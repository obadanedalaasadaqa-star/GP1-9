// Phase 17: the bill reads, claim-code visibility, and business isolation (S31, S32, S37).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { claimCodeFor, hashClaimCode } = require('../src/lib/claimCode');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock, approve } = require('./posBillHelpers');

jest.setTimeout(180_000);
let app, A, B, aTill1, aTill2, aItem, bItem, bSerialItem;
const get = (who, url) => request(app).get(url).set(P.bearer(who.token));

beforeAll(async () => {
  app = makeApp();
  A = await P.ownerReady(app);
  await approve(A.business.id);
  B = await P.ownerReady(app);
  aTill1 = await P.addCashier(app, A, 'read1');
  aTill2 = await P.addCashier(app, A, 'read2');
  aItem = await P.addItem(app, A, { name: 'A milk', priceFils: 1000 });
  await restock(app, A, aItem, 200);
  bItem = await P.addItem(app, B, { name: 'B milk', priceFils: 1000 });
  bSerialItem = await P.addItem(app, B, { name: 'B phone', priceFils: 5000, serialTracked: true });
  await restock(app, B, bItem, 10);
  await request(app).post(`/api/pos/items/${bSerialItem.id}/stock`).set(P.bearer(B.token)).send({ kind: 'restock', serials: ['B-SN-1'] });
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('the owner sees every bill, a cashier only their own; another cashier\'s bill is a 404', async () => {
  const mine = (await sell(app, aTill1, payBody([line(aItem, 1)]))).body.bill;
  const theirs = (await sell(app, aTill2, payBody([line(aItem, 1)]))).body.bill;
  const ownerList = (await get(A, '/api/pos/bills')).body.bills.map((b) => b.id);
  expect(ownerList).toEqual(expect.arrayContaining([mine.id, theirs.id]));
  const t1 = (await get(aTill1, '/api/pos/bills')).body.bills.map((b) => b.id);
  expect(t1).toContain(mine.id);
  expect(t1).not.toContain(theirs.id);
  expect((await get(aTill1, `/api/pos/bills/${theirs.id}`)).status).toBe(404);
  expect((await get(aTill1, `/api/pos/bills/${mine.id}`)).status).toBe(200);
  expect((await get(A, `/api/pos/bills/${theirs.id}`)).status).toBe(200);
});

test('keyset paging with limit=1 walks every bill once, newest first, with no repeats', async () => {
  const biz = await P.ownerReady(app);
  const it = await P.addItem(app, biz, { priceFils: 100 });
  await restock(app, biz, it, 20);
  const made = [];
  for (let i = 0; i < 4; i++) made.push((await sell(app, biz, payBody([line(it, 1)]))).body.bill.id);
  const seen = [];
  let cursor = null;
  for (let i = 0; i < 10; i++) {
    const res = await get(biz, `/api/pos/bills?limit=1${cursor ? `&cursor=${cursor}` : ''}`);
    expect(res.status).toBe(200);
    seen.push(...res.body.bills.map((b) => b.id));
    cursor = res.body.nextCursor;
    if (!cursor) break;
  }
  expect(seen).toEqual([...made].reverse());
  expect((await get(biz, '/api/pos/bills?limit=0')).status).toBe(400);
  expect((await get(biz, '/api/pos/bills?cursor=junk')).status).toBe(400);
});

test('detail keeps voided lines; maxQty (a line lowered from 5 to 1) is for the owner only', async () => {
  const body = payBody([line(aItem, 1, { maxQty: 5 }), line(aItem, 2, { voided: true })]);
  const bill = (await sell(app, aTill1, body)).body.bill;
  const owner = (await get(A, `/api/pos/bills/${bill.id}`)).body.bill;
  expect(owner.lines.map((l) => [l.qty, l.maxQty, l.voided])).toEqual([[1, 5, false], [2, 2, true]]);
  const cashier = (await get(aTill1, `/api/pos/bills/${bill.id}`)).body.bill;
  expect(cashier.lines.every((l) => !('maxQty' in l))).toBe(true);
  expect(cashier.lines).toHaveLength(2);
});

test('S31: another cashier posting this clientId gets 409 client_id_used with no bill; the owner and the same cashier get the bill', async () => {
  const body = payBody([line(aItem, 1)]);
  expect((await sell(app, aTill1, body)).status).toBe(201);
  const other = await sell(app, aTill2, body);
  expect(other.status).toBe(409);
  expect(other.body.code).toBe('client_id_used');
  expect(JSON.stringify(other.body)).not.toMatch(/claimCode|lines|"bill"/);
  const same = await sell(app, aTill1, body);
  expect(same.status).toBe(200);
  const owner = await sell(app, A, body);
  expect(owner.status).toBe(200);
  expect(owner.body.replayed).toBe(true);
});

test('S32: another business\'s bill id gives the same body as a random UUID and as not-a-uuid', async () => {
  const bBill = (await sell(app, B, payBody([line(bItem, 1)]))).body.bill;
  const texts = [];
  for (const id of [bBill.id, crypto.randomUUID(), 'not-a-uuid']) {
    const r = await get(A, `/api/pos/bills/${id}`);
    expect(r.status).toBe(404);
    texts.push(r.text);
  }
  expect(new Set(texts).size).toBe(1);
  expect((await get(A, '/api/pos/bills')).body.bills.map((b) => b.id)).not.toContain(bBill.id);
});

test('S32 + D13: business A cannot put B\'s items or serials on a bill, and B is unchanged', async () => {
  const before = {
    stock: (await prisma.catalogItem.findUnique({ where: { id: bItem.id } })).stockMilli,
    serial: (await prisma.itemSerial.findFirst({ where: { itemId: bSerialItem.id } })).status,
    bills: await prisma.bill.count({ where: { businessId: B.business.id } }),
  };
  const item = await sell(app, aTill1, payBody([line(bItem, 1)]));
  expect(item.status).toBe(409);
  expect(item.body).toMatchObject({ code: 'item_unavailable', itemIds: [bItem.id] });
  const ser = await sell(app, aTill1, payBody([line(bSerialItem, 1, { serial: 'B-SN-1' })]));
  expect(ser.status).toBe(409);
  const mixed = await prisma.bill.count({ where: { businessId: B.business.id } });
  expect(mixed).toBe(before.bills);
  expect((await prisma.catalogItem.findUnique({ where: { id: bItem.id } })).stockMilli).toBe(before.stock);
  expect((await prisma.itemSerial.findFirst({ where: { itemId: bSerialItem.id } })).status).toBe(before.serial);
});

test('S32 + S4: a suspended business and an unverified owner get 403 on all five routes', async () => {
  const suspended = await P.ownerReady(app);
  const unverified = await P.registerBusiness(app);
  await P.setStatus(suspended.business.id, 'suspended');
  const calls = (who) => [
    request(app).post('/api/pos/bills').set(P.bearer(who.token)).send({}),
    request(app).get('/api/pos/bills').set(P.bearer(who.token)),
    request(app).get(`/api/pos/bills/${crypto.randomUUID()}`).set(P.bearer(who.token)),
    request(app).get('/api/pos/catalog').set(P.bearer(who.token)),
    request(app).post('/api/pos/customers/lookup').set(P.bearer(who.token)).send({ code: 'NXS-00000-00000' }),
  ];
  for (const who of [suspended, unverified]) {
    const res = await Promise.all(calls(who));
    expect(res.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
  }
});

describe('S37: claimCode and claimUntil only while the bill can be claimed', () => {
  let C, tillC, itemC;
  const payNoCustomer = async () => (await sell(app, tillC, payBody([line(itemC, 1)]))).body.bill;
  beforeAll(async () => {
    C = await P.ownerReady(app);
    await approve(C.business.id);
    tillC = await P.addCashier(app, C, 'claimy');
    itemC = await P.addItem(app, C, { priceFils: 300 });
    await restock(app, C, itemC, 100);
  });
  afterEach(() => prisma.business.update({ where: { id: C.business.id }, data: { status: 'active' } }));

  test('a fresh bill of an active business shows the code and the expiry; the list never does', async () => {
    const bill = await payNoCustomer();
    expect(bill.claimCode).toBe(claimCodeFor(bill.id));
    expect(new Date(bill.claimUntil) - new Date(bill.createdAt)).toBe(30 * 86_400_000);
    const row = await prisma.bill.findUnique({ where: { id: bill.id } });
    expect(row.claimCodeHash).toBe(hashClaimCode(bill.claimCode));
    const detail = (await get(C, `/api/pos/bills/${bill.id}`)).body.bill;
    expect(detail.claimCode).toBe(bill.claimCode);
    const list = await get(C, '/api/pos/bills');
    expect(JSON.stringify(list.body)).not.toContain(bill.claimCode);
    expect(JSON.stringify(list.body)).not.toContain('claimCode');
  });

  test.each([
    ['claimed', (id) => prisma.bill.update({ where: { id }, data: { claimedAt: new Date() } })],
    ['older than 30 days', (id) => prisma.$executeRaw`UPDATE nexus_bills SET "createdAt" = NOW() - interval '31 days' WHERE id = ${id}`],
    ['a pending business', () => prisma.business.update({ where: { id: C.business.id }, data: { status: 'pending' } })],
    ['a different stored hash', (id) => prisma.bill.update({ where: { id }, data: { claimCodeHash: 'f'.repeat(64) } })],
    ['a customer attached', async (id) => {
      const u = await require('./helpers').registerUser(app);
      await prisma.bill.update({ where: { id }, data: { customerId: u.user.id } });
    }],
    ['cancelled', (id) => prisma.bill.update({ where: { id }, data: { status: 'refunded' } })],
  ])('no claimCode once %s', async (_name, change) => {
    const bill = await payNoCustomer();
    await change(bill.id);
    const detail = (await get(C, `/api/pos/bills/${bill.id}`)).body.bill;
    expect(detail.claimCode).toBeNull();
    expect(detail.claimUntil).toBeNull();
  });

  test('a pending business never gets a claim hash at pay time', async () => {
    await prisma.business.update({ where: { id: C.business.id }, data: { status: 'pending' } });
    const bill = await payNoCustomer();
    expect(bill.claimCode).toBeNull();
    expect((await prisma.bill.findUnique({ where: { id: bill.id } })).claimCodeHash).toBeNull();
  });
});

test('GET /catalog: every active item; with since, the changed rows including archived ones', async () => {
  const biz = await P.ownerReady(app);
  const x = await P.addItem(app, biz, { name: 'X', barcode: '111' });
  const y = await P.addItem(app, biz, { name: 'Y' });
  const all = await get(biz, '/api/pos/catalog');
  expect(all.status).toBe(200);
  expect(all.body.items.map((i) => i.name)).toEqual(['X', 'Y']);
  expect(Object.keys(all.body.items[0]).sort()).toEqual(['active', 'barcode', 'category', 'favourite', 'id', 'kind', 'lowStockQty', 'name', 'priceFils', 'serialTracked', 'stockMilli', 'taxRateBp', 'trackStock']);
  expect(all.body.at).toEqual(expect.any(String));
  await new Promise((r) => setTimeout(r, 1100));
  const mid = new Date().toISOString();
  await request(app).patch(`/api/pos/items/${y.id}`).set(P.bearer(biz.token)).send({ active: false });
  const delta = await get(biz, `/api/pos/catalog?since=${encodeURIComponent(mid)}`);
  expect(delta.body.items.map((i) => [i.name, i.active])).toEqual([['Y', false]]);
  expect((await get(biz, '/api/pos/catalog')).body.items.map((i) => i.id)).toEqual([x.id]);
  expect((await get(biz, '/api/pos/catalog?since=junk')).status).toBe(400);
});

test('GET /bills?number= and ?bounds= (S139): exact number, the day, paging, scope and bad params', async () => {
  const biz = await P.ownerReady(app);
  await approve(biz.business.id);
  const t1 = await P.addCashier(app, biz, 'find1');
  const t2 = await P.addCashier(app, biz, 'find2');
  const it = await P.addItem(app, biz, { priceFils: 100 });
  await restock(app, biz, it, 20);
  const from = new Date(Date.now() - 60_000).toISOString();
  const mine = (await sell(app, t1, payBody([line(it, 1)]))).body.bill;
  const theirs = (await sell(app, t2, payBody([line(it, 1)]))).body.bill;
  await sell(app, t1, payBody([line(it, 1)]));
  const to = new Date(Date.now() + 60_000).toISOString();
  const ids = async (who, q) => (await get(who, `/api/pos/bills?${q}`)).body.bills.map((b) => b.id);
  expect(await ids(biz, `number=${mine.number}`)).toEqual([mine.id]);
  expect(await ids(t1, `number=${mine.number}`)).toEqual([mine.id]);
  // a cashier can't find another cashier's bill: the same empty 200 as a number that doesn't exist
  const other = await get(t1, `/api/pos/bills?number=${theirs.number}`);
  expect(other.status).toBe(200);
  expect(other.body).toEqual({ bills: [], nextCursor: null });
  expect((await get(t1, '/api/pos/bills?number=999999')).body).toEqual(other.body);
  // another business's number
  const rival = await P.ownerReady(app);
  expect(await ids(rival, `number=${mine.number}`)).toEqual([]);
  // bounds and paging with the filters kept
  expect(await ids(biz, `bounds=${from},${to}`)).toHaveLength(3);
  expect(await ids(biz, `bounds=${new Date(Date.now() - 3_600_000).toISOString()},${new Date(Date.now() - 1_800_000).toISOString()}`)).toEqual([]);
  const page = await get(biz, `/api/pos/bills?bounds=${from},${to}&limit=2`);
  expect(page.body.bills).toHaveLength(2);
  const rest = await get(biz, `/api/pos/bills?bounds=${from},${to}&limit=2&cursor=${page.body.nextCursor}`);
  expect(rest.body.bills).toHaveLength(1);
  expect(await ids(biz, `number=${mine.number}&bounds=${from},${to}`)).toEqual([mine.id]);
  const day = 86_400_000;
  const bad = ['number=abc', 'number=1&number=2', 'number=', 'number=1234567890', 'number=-1', 'number=1.5',
    `bounds=${to},${from}`, `bounds=${new Date(Date.now() - 401 * day).toISOString()},${to}`, `bounds=${from}`, `bounds=${from},${to}&bounds=${to}`, 'bounds=junk'];
  for (const q of bad) expect([q, (await get(biz, `/api/pos/bills?${q}`)).status]).toEqual([q, 400]);
});
