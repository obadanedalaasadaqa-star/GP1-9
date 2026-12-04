// Phase 16, T16: server-side catalogue paging and search (D4, D6).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { encodeCursor } = require('../src/lib/posItems');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(120_000);
let app, A, B, expectedActive;
const list = (o, qs = '') => request(app).get(`/api/pos/items${qs}`).set(P.bearer(o.token));

beforeAll(async () => {
  app = makeApp();
  A = await P.ownerReady(app);
  B = await P.ownerReady(app);
  const rows = [];
  for (let i = 0; i < 120; i++) {
    rows.push({ name: `Item ${String(i).padStart(3, '0')}`, category: i % 2 ? 'Dairy' : 'Snacks', barcode: `628${String(i).padStart(6, '0')}`, active: i >= 5 });
  }
  rows.push({ name: 'حليب المراعي', category: 'ألبان', barcode: 'AR-1', active: true });
  rows.push({ name: '50% off juice', category: null, barcode: null, active: true });
  for (let i = 0; i < 4; i++) rows.push({ name: 'Same name', category: 'Twins', barcode: `TW-${i}`, active: true });
  rows.push({ name: 'Archived phone', category: 'Phones', barcode: 'ARCH-1', active: false });
  rows.push({ name: 'Milk', category: 'Dairy', barcode: 'MILK-1', active: true });
  rows.push({ name: 'Bread', category: 'Bakery', barcode: 'BREAD-1', active: true });
  rows.push({ name: 'Eggs', category: 'Dairy', barcode: 'EGG-1', active: true });
  await prisma.catalogItem.createMany({ data: rows.map((r) => ({ ...r, businessId: A.business.id, priceFils: 1000 })) });
  await prisma.catalogItem.createMany({
    data: ['Milk', 'Item 001', 'B only', 'Same name', 'Bread'].map((name, i) => ({
      businessId: B.business.id, name, priceFils: 1, barcode: i === 0 ? 'B-MILK' : `628${String(i).padStart(6, '0')}`,
    })),
  });
  expectedActive = rows.filter((r) => r.active).length; // 130 rows, 6 archived
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('page 1: 50 rows, the total, a cursor; following cursors gives every row once, in name, id order', async () => {
  const first = await list(A);
  expect(first.status).toBe(200);
  expect(first.body.items).toHaveLength(50);
  expect(first.body.total).toBe(expectedActive);
  expect(typeof first.body.nextCursor).toBe('string');
  const seen = [...first.body.items];
  let cursor = first.body.nextCursor;
  while (cursor) {
    const page = await list(A, `?cursor=${encodeURIComponent(cursor)}`);
    expect(page.status).toBe(200);
    expect(page.body.total).toBeNull();
    seen.push(...page.body.items);
    cursor = page.body.nextCursor;
  }
  expect(seen).toHaveLength(expectedActive);
  expect(new Set(seen.map((i) => i.id)).size).toBe(expectedActive);
  const db = await prisma.$queryRaw`SELECT id FROM nexus_catalog_items
    WHERE "businessId" = ${A.business.id} AND active ORDER BY name, id`;
  expect(seen.map((i) => i.id)).toEqual(db.map((r) => r.id));
});

test('same names across a page edge are not skipped or repeated', async () => {
  const seen = [];
  let cursor = null;
  do {
    const page = await list(A, `?q=same&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    seen.push(...page.body.items.map((i) => i.id));
    cursor = page.body.nextCursor;
  } while (cursor);
  expect(seen).toHaveLength(4);
  expect(new Set(seen).size).toBe(4);
});

test.each([['?limit=0'], ['?limit=101'], ['?limit=abc'], ['?cursor=garbage'],
  [`?cursor=${encodeCursor('Item', 'not-a-uuid')}`], [`?q=${'x'.repeat(81)}`], ['?q=a&q=b']])('%s → 400', async (qs) => {
  expect((await list(A, qs)).status).toBe(400);
});

test('q matches name and category (any case) and a barcode prefix', async () => {
  const name = await list(A, '?q=MILK');
  expect(name.body.items.map((i) => i.name)).toEqual(['Milk']);
  const cat = await list(A, '?q=dairy');
  expect(cat.body.total).toBe(60 - 2 + 2); // 60 odd items, minus archived 1 and 3, plus Milk and Eggs
  const code = await list(A, '?q=62800001');
  expect(code.body.items.every((i) => i.barcode.startsWith('62800001'))).toBe(true);
  expect(code.body.total).toBe(10); // 628000010..628000019
  expect((await list(A, '?q=000000')).body.total).toBe(0); // the middle of a barcode is not a prefix
});

test('q=% matches only the literal %; an Arabic q matches', async () => {
  const pct = await list(A, `?q=${encodeURIComponent('%')}`);
  expect(pct.body.items.map((i) => i.name)).toEqual(['50% off juice']);
  const ar = await list(A, `?q=${encodeURIComponent('حليب')}`);
  expect(ar.body.items.map((i) => i.name)).toEqual(['حليب المراعي']);
});

test('?archived=1 pages the archived rows', async () => {
  const res = await list(A, '?archived=1');
  expect(res.body.total).toBe(6);
  expect(res.body.items.every((i) => i.active === false)).toBe(true);
});

test('?barcode= exact (also archived), [] for unknown or partial, never B\'s item', async () => {
  expect((await list(A, '?barcode=ARCH-1')).body.items.map((i) => i.name)).toEqual(['Archived phone']);
  expect((await list(A, '?barcode=ARCH')).body.items).toEqual([]);
  expect((await list(A, '?barcode=NOPE')).body).toEqual({ items: [], nextCursor: null, total: 0 });
  expect((await list(A, '?barcode=B-MILK')).body.items).toEqual([]);
  const mine = await list(A, '?barcode=628000001');
  expect(mine.body.items).toHaveLength(1);
  expect(mine.body.items[0].name).toBe('Item 001');
});

test('B\'s rows never appear on any of A\'s pages', async () => {
  const bIds = new Set((await prisma.catalogItem.findMany({ where: { businessId: B.business.id } })).map((i) => i.id));
  for (const qs of ['', '?q=milk', '?q=same', '?limit=100', '?archived=1', '?q=bread']) {
    const res = await list(A, qs);
    expect(res.body.items.some((i) => bIds.has(i.id))).toBe(false);
  }
});

test('EXPLAIN: the page query uses the paging index; q can use a trigram index', async () => {
  const bid = A.business.id;
  const plan = async (sql) => (await prisma.$transaction([
    prisma.$executeRawUnsafe('SET LOCAL enable_seqscan = off'),
    prisma.$queryRawUnsafe(sql, bid),
  ]))[1].map((r) => r['QUERY PLAN']).join('\n');
  const page = await plan(`EXPLAIN SELECT id FROM nexus_catalog_items WHERE "businessId" = $1 AND active = true
    ORDER BY name, id LIMIT 51`);
  expect(page).toContain('nexus_catalog_items_page_idx');
  const trgm = await prisma.$queryRaw`SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'`;
  if (!trgm.length) {
    console.warn('pg_trgm missing: trigram index check skipped');
    return;
  }
  // Phase 17: made independent of table stats (deliberate edit of a Phase 16 test). The planner may
  // prefer the paging index on a small or empty table, so the paging index is dropped inside a
  // transaction that is rolled back; the plan then shows whether the trigram index CAN serve ILIKE '%q%'.
  const ROLLBACK = new Error('rollback');
  let search = '';
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('DROP INDEX nexus_catalog_items_page_idx');
    await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
    const rows = await tx.$queryRawUnsafe(`EXPLAIN SELECT id FROM nexus_catalog_items WHERE name ILIKE '%milk%'`);
    search = rows.map((r) => r['QUERY PLAN']).join('\n');
    throw ROLLBACK;
  }).catch((e) => { if (e !== ROLLBACK) throw e; });
  expect(search).toContain('nexus_catalog_items_name_trgm_idx');
});
