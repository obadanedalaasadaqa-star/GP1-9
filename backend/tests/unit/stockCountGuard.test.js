// Phase 17 (Phase 16 review): a stock count works at the widest delta, now that sales can make stock negative.
jest.mock('../../src/lib/mailer', () => require('../mailerMock'));
const prisma = require('../../src/lib/prisma');
const stockQueries = require('../../src/lib/stockQueries');
const { makeApp, cleanup } = require('../helpers');
const P = require('../posHelpers');

jest.setTimeout(60_000);
let app, owner, item;
beforeAll(async () => {
  app = makeApp();
  owner = await P.ownerReady(app);
  item = await P.addItem(app, owner);
});
afterAll(async () => { await P.cleanupPos(); await cleanup(); });

const count = (countedMilli) => stockQueries.count({ bid: owner.business.id, itemId: item.id, staffId: owner.staff.id, countedMilli, note: null });

test('counting from -1,000,000 units up to +1,000,000 writes a ledger delta of 2,000,000,000 without overflowing', async () => {
  await prisma.catalogItem.update({ where: { id: item.id }, data: { stockMilli: -1_000_000_000 } });
  const [row] = await count(1_000_000_000);
  expect(row.outOfRange).toBe(false);
  expect(row.stockMilli).toBe(1_000_000_000);
  const mv = await prisma.stockMovement.findFirst({ where: { itemId: item.id }, orderBy: { createdAt: 'desc' } });
  expect(mv.qtyMilli).toBe(2_000_000_000);
});

test('a count outside the bound is refused and writes nothing', async () => {
  await prisma.catalogItem.update({ where: { id: item.id }, data: { stockMilli: 5 } });
  const before = await prisma.stockMovement.count({ where: { itemId: item.id } });
  const [row] = await count(1_000_000_001);
  expect(row.outOfRange).toBe(true);
  expect(await prisma.stockMovement.count({ where: { itemId: item.id } })).toBe(before);
  expect((await prisma.catalogItem.findUnique({ where: { id: item.id } })).stockMilli).toBe(5);
});
