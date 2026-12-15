// Phase 17: POST /api/pos/bills (pay, cancel, idempotency, the refusals, parallel safety).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { makeApp, registerUser, cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock, approve, snapshot } = require('./posBillHelpers');
const billQueries = require('../src/lib/billQueries');

jest.setTimeout(180_000);
let app, owner, cashier;
const stockOf = async (id) => (await prisma.catalogItem.findUnique({ where: { id } })).stockMilli;
const ledgerSum = async (itemId) => (await prisma.$queryRaw`
  SELECT COALESCE(sum("qtyMilli"), 0)::int AS s FROM nexus_stock_movements WHERE "itemId" = ${itemId}`)[0].s;

beforeAll(async () => {
  app = makeApp();
  owner = await P.ownerReady(app);
  cashier = await P.addCashier(app, owner, 'till1');
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('cash pay: change saved, stock down, the ledger carries the bill id, voided lines move nothing, numbers count up', async () => {
  const milk = await P.addItem(app, owner, { name: 'Milk', priceFils: 1250 });
  const bread = await P.addItem(app, owner, { name: 'Bread', priceFils: 350 });
  await restock(app, owner, milk, 10);
  await restock(app, owner, bread, 10);
  const body = payBody([line(milk, 2), line(bread, 3, { voided: true })], { payment: { method: 'cash', tenderedFils: 5000 } });
  const res = await sell(app, cashier, body);
  expect(res.status).toBe(201);
  expect(res.body.bill).toMatchObject({
    number: expect.any(Number), status: 'paid', totalFils: 2500, subtotalFils: 2500, paymentMethod: 'cash',
    tenderedFils: 5000, changeFils: 2500, receiptSent: false, customer: null, claimCode: null,
  });
  expect(res.body.bill.lines.map((l) => [l.name, l.qty, l.voided])).toEqual([['Milk', 2, false], ['Bread', 3, true]]);
  expect(res.body.bill.lines[0]).not.toHaveProperty('maxQty'); // a cashier never gets maxQty
  expect(await stockOf(milk.id)).toBe(8000);
  expect(await stockOf(bread.id)).toBe(10000);
  expect(await ledgerSum(milk.id)).toBe(8000);
  const mv = await prisma.stockMovement.findMany({ where: { itemId: milk.id, kind: 'sale' } });
  expect(mv).toHaveLength(1);
  expect(mv[0].billId).toBe(res.body.bill.id);
  const second = await sell(app, cashier, payBody([line(milk, 1)]));
  expect(second.body.bill.number).toBe(res.body.bill.number + 1);
});

test('cancel saves a cancelled bill with every line voided and moves no stock', async () => {
  const item = await P.addItem(app, owner);
  await restock(app, owner, item, 5);
  const res = await sell(app, cashier, {
    clientId: crypto.randomUUID(), cancel: true, totalFils: 0, lines: [line(item, 2, { voided: true })],
  });
  expect(res.status).toBe(201);
  expect(res.body.bill).toMatchObject({ status: 'cancelled', totalFils: 0, paymentMethod: null });
  expect(res.body.bill.lines[0].voided).toBe(true);
  expect(await stockOf(item.id)).toBe(5000);
});

test('the same clientId used for the other action (pay then cancel, cancel then pay): 409 client_id_used', async () => {
  const item = await P.addItem(app, owner, { priceFils: 2000 });
  await restock(app, owner, item, 3);
  const body = payBody([line(item, 1)]);
  expect((await sell(app, cashier, body)).status).toBe(201);
  const { payment, ...rest } = body;
  const cancel = await sell(app, cashier, { ...rest, cancel: true, totalFils: 0, lines: [line(item, 1, { voided: true })] });
  expect(cancel.status).toBe(409);
  expect(cancel.body).toMatchObject({ code: 'client_id_used', status: 'paid' });
  const cancelled = { clientId: crypto.randomUUID(), cancel: true, totalFils: 0, lines: [line(item, 1, { voided: true })] };
  expect((await sell(app, cashier, cancelled)).status).toBe(201);
  const pay = await sell(app, cashier, payBody([line(item, 1)], { clientId: cancelled.clientId }));
  expect(pay.status).toBe(409);
  expect(pay.body.status).toBe('cancelled');
  expect(await stockOf(item.id)).toBe(2000);
});

test('the same clientId twice: 200 replayed, one bill, one set of movements, even after a price and stock change', async () => {
  const item = await P.addItem(app, owner, { priceFils: 2000 });
  await restock(app, owner, item, 3);
  const body = payBody([line(item, 3)]);
  const a = await sell(app, cashier, body);
  expect(a.status).toBe(201);
  // stock is now 0 and the price changes: a retry must still be a replay, never stock_range or prices_changed
  await request(app).patch(`/api/pos/items/${item.id}`).set(P.bearer(owner.token)).send({ priceFils: 2500 });
  const b = await sell(app, cashier, body);
  expect(b.status).toBe(200);
  expect(b.body.replayed).toBe(true);
  expect(b.body.bill.id).toBe(a.body.bill.id);
  expect(await prisma.bill.count({ where: { clientId: body.clientId } })).toBe(1);
  expect(await prisma.stockMovement.count({ where: { itemId: item.id, kind: 'sale' } })).toBe(1);
  expect(await stockOf(item.id)).toBe(0);
});

test('prices_changed, item_unavailable, total_mismatch', async () => {
  const item = await P.addItem(app, owner, { priceFils: 1000 });
  await restock(app, owner, item, 5);
  await request(app).patch(`/api/pos/items/${item.id}`).set(P.bearer(owner.token)).send({ priceFils: 1100 });
  const changed = await sell(app, cashier, payBody([line(item, 1, { unitPriceFils: 1000 })]));
  expect(changed.status).toBe(409);
  expect(changed.body).toMatchObject({ code: 'prices_changed', items: [{ id: item.id, priceFils: 1100 }] });
  const bad = await sell(app, cashier, { ...payBody([line(item, 1, { unitPriceFils: 1100 })]), totalFils: 5 });
  expect(bad.body).toMatchObject({ code: 'total_mismatch', totalFils: 1100 });
  await request(app).patch(`/api/pos/items/${item.id}`).set(P.bearer(owner.token)).send({ active: false });
  const gone = await sell(app, cashier, payBody([line(item, 1, { unitPriceFils: 1100 })]));
  expect(gone.body).toMatchObject({ code: 'item_unavailable', itemIds: [item.id] });
  expect(await stockOf(item.id)).toBe(5000);
});

test('stock_range: a sale cannot push stock below -1,000,000 units, and nothing is written', async () => {
  const item = await P.addItem(app, owner, { priceFils: 1 });
  await prisma.catalogItem.update({ where: { id: item.id }, data: { stockMilli: -999_999_000 } });
  const before = await snapshot(owner.business.id, { itemIds: [item.id] });
  const res = await sell(app, cashier, payBody([line(item, 5)]));
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('stock_range');
  expect(await snapshot(owner.business.id, { itemIds: [item.id] })).toEqual(before);
});

test('serials: sold serial leaves stock; a sold or unknown serial is serial_not_in_stock; the same serial twice is serial_twice', async () => {
  const phone = await P.addItem(app, owner, { name: 'Phone', priceFils: 100000, serialTracked: true });
  await request(app).post(`/api/pos/items/${phone.id}/stock`).set(P.bearer(owner.token)).send({ kind: 'restock', serials: ['SN-1', 'SN-2'] });
  const ok = await sell(app, cashier, payBody([line(phone, 1, { serial: 'SN-1' })]));
  expect(ok.status).toBe(201);
  expect(ok.body.bill.lines[0].serial).toBe('SN-1');
  expect(await stockOf(phone.id)).toBe(1000);
  const sold = await prisma.itemSerial.findFirst({ where: { itemId: phone.id, serial: 'SN-1' } });
  expect(sold.status).toBe('sold');
  expect(await prisma.stockMovement.count({ where: { serialId: sold.id, kind: 'sale' } })).toBe(1);
  const again = await sell(app, cashier, payBody([line(phone, 1, { serial: 'SN-1' })]));
  expect(again.body).toMatchObject({ code: 'serial_not_in_stock', serials: ['SN-1'] });
  const twice = await sell(app, cashier, payBody([line(phone, 1, { serial: 'SN-2' }), line(phone, 1, { serial: 'SN-2' })]));
  expect(twice.status).toBe(409);
  expect(twice.body.code).toBe('serial_twice');
  const none = await sell(app, cashier, payBody([line(phone, 1)]));
  expect(none.status).toBe(400);
});

test('S29: 10 parallel bills get numbers 1..10 and stockMilli equals the ledger sum; a parallel same-serial pair is 201 + 409', async () => {
  const biz = await P.ownerReady(app);
  const till = await P.addCashier(app, biz, 'till2');
  const item = await P.addItem(app, biz, { priceFils: 100 });
  await restock(app, biz, item, 100);
  const results = await Promise.all(Array.from({ length: 10 }, () => sell(app, till, payBody([line(item, 3)]))));
  expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
  expect(results.map((r) => r.body.bill.number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(await stockOf(item.id)).toBe(70_000);
  expect(await ledgerSum(item.id)).toBe(70_000);

  const phone = await P.addItem(app, biz, { priceFils: 5000, serialTracked: true });
  await request(app).post(`/api/pos/items/${phone.id}/stock`).set(P.bearer(biz.token)).send({ kind: 'restock', serials: ['ONLY-1'] });
  const pair = await Promise.all([1, 2].map(() => sell(app, till, payBody([line(phone, 1, { serial: 'ONLY-1' })]))));
  expect(pair.map((r) => r.status).sort()).toEqual([201, 409]);
  const lines = await prisma.billLine.findMany({ where: { itemId: phone.id, voided: false } });
  expect(lines).toHaveLength(1);
  expect(await stockOf(phone.id)).toBe(0);
});

test('S30: caps give 400, never a 500, and write nothing', async () => {
  const item = await P.addItem(app, owner, { priceFils: 100_000_000 });
  const before = await snapshot(owner.business.id, { itemIds: [item.id] });
  const huge = await sell(app, cashier, payBody([line(item, 9999, { voided: true }), line(item, 1)]));
  expect(huge.status).toBe(400);
  const sum = await sell(app, cashier, payBody([line(item, 1), line(item, 1)]));
  expect(sum.status).toBe(400); // total over 100,000,000 fils
  expect((await sell(app, cashier, { ...payBody([line(item, 1)]), totalFils: 2 ** 40 })).status).toBe(400);
  const cheap = await P.addItem(app, owner, { priceFils: 1000 });
  const many = Array.from({ length: 300 }, () => line(cheap, 9999));
  expect((await sell(app, cashier, payBody(many))).status).toBe(400); // each line is fine, the total is over the cap
  // a free item gets past the money caps, so the bigint stock sum (about 3e9 milli) is what stops it
  const free = await P.addItem(app, owner, { priceFils: 0 });
  const beforeFree = await snapshot(owner.business.id, { itemIds: [free.id] });
  const freeMany = await sell(app, cashier, payBody(Array.from({ length: 300 }, () => line(free, 9999))));
  expect(freeMany.status).toBe(409);
  expect(freeMany.body.code).toBe('stock_range');
  expect(await snapshot(owner.business.id, { itemIds: [free.id] })).toEqual(beforeFree);
  const tender = await sell(app, cashier, payBody([line(cheap, 1)], { payment: { method: 'cash', tenderedFils: 2_000_000_000 } }));
  expect(tender.status).toBe(400);
  const after = await snapshot(owner.business.id, { itemIds: [item.id] });
  expect(after).toEqual(before);
});

test('S33: a pending business is capped at posCaps.bills; parallel bills give exactly the cap; approval lifts it', async () => {
  const capped = makeApp({ posCaps: { bills: 2 } });
  const biz = await P.ownerReady(capped);
  const till = await P.addCashier(capped, biz, 'cap1');
  const item = await P.addItem(capped, biz, { priceFils: 100 });
  await restock(capped, biz, item, 50);
  const before = await snapshot(biz.business.id, { itemIds: [item.id] });
  const four = await Promise.all(Array.from({ length: 4 }, () => sell(capped, till, payBody([line(item, 1)]))));
  expect(four.map((r) => r.status).sort()).toEqual([201, 201, 409, 409]);
  expect(four.find((r) => r.status === 409).body.code).toBe('bill_cap');
  expect((await snapshot(biz.business.id, { itemIds: [item.id] })).bills).toBe(before.bills + 2);
  const cancelRes = await sell(capped, till, { clientId: crypto.randomUUID(), cancel: true, totalFils: 0, lines: [line(item, 1, { voided: true })] });
  expect(cancelRes.status).toBe(409);
  await approve(biz.business.id);
  expect((await sell(capped, till, payBody([line(item, 1)]))).status).toBe(201);
});

test('pending business: pays without a customer, no claim code; a customer is refused with 403 not_active and nothing written', async () => {
  const biz = await P.ownerReady(app);
  const item = await P.addItem(app, biz, { priceFils: 500 });
  await restock(app, biz, item, 5);
  const ok = await sell(app, biz, payBody([line(item, 1)]));
  expect(ok.status).toBe(201);
  expect(ok.body.bill.claimCode).toBeNull();
  const u = await registerUser(app);
  const before = await snapshot(biz.business.id, { itemIds: [item.id], userId: u.user.id });
  const withCustomer = await sell(app, biz, payBody([line(item, 1)], { customerCode: u.user.serialNumber }));
  expect(withCustomer.status).toBe(403);
  expect(withCustomer.body.code).toBe('not_active');
  expect(await snapshot(biz.business.id, { itemIds: [item.id], userId: u.user.id })).toEqual(before);
});

test('unknown top-level keys, a bad body and cash short of the total are 400', async () => {
  const item = await P.addItem(app, owner);
  const base = payBody([line(item, 1)]);
  expect((await sell(app, cashier, { ...base, extra: 1 })).status).toBe(400);
  expect((await sell(app, cashier, { ...base, clientId: 'x' })).status).toBe(400);
  expect((await sell(app, cashier, { ...base, payment: { method: 'cash', tenderedFils: 1 } })).status).toBe(400);
  expect((await sell(app, cashier, { ...base, lines: [] })).status).toBe(400);
  expect((await sell(app, cashier, { ...base, lines: [{ ...line(item, 1), maxQty: 0 }] })).status).toBe(400);
});

// S28: each refusal leaves points, lastBillNo, stock, serials and every row count alone. The statement is
// called directly so the refusal happens INSIDE the locked statement, after the route's own checks.
describe('S28: every refusal writes nothing', () => {
  let biz, till, item, phone, customer, base;
  const direct = (over = {}) => {
    const l = { position: 0, itemId: item.id, name: item.name, qty: 1, maxQty: 1, unitPriceFils: 1250, taxRateBp: 1600, lineTotalFils: 1250, voided: false, serial: null };
    const lines = over.lines ?? [l];
    return billQueries.pay({
      bid: biz.business.id, billId: crypto.randomUUID(), clientId: crypto.randomUUID(), staffId: till.staff.id, lines,
      billCap: 500, recipeCap: 300, business: { taxRateBp: 1600, pricesIncludeTax: true },
      totals: { subtotalFils: 1250, taxFils: 172, totalFils: 1250 }, payment: { method: 'card', tenderedFils: null },
      customerSerial: customer.user.serialNumber, emailCopy: false, claimHash: null,
      receipt: { store: { id: 'x', name: 'Mart', category: 'Supermarket', specialty: null }, totalAmount: 1.25, itemStrings: ['A'], lineItems: [{ name: 'A', qty: 1, unitPrice: 1.25 }] },
      ...over,
    });
  };
  const state = () => snapshot(biz.business.id, { userId: customer.user.id, itemIds: [item.id, phone.id] });

  beforeAll(async () => {
    biz = await P.ownerReady(app);
    await approve(biz.business.id);
    till = await P.addCashier(app, biz, 'gate1');
    item = await P.addItem(app, biz, { name: 'Gate item', priceFils: 1250 });
    phone = await P.addItem(app, biz, { name: 'Gate phone', priceFils: 9000, serialTracked: true });
    await restock(app, biz, item, 20);
    await request(app).post(`/api/pos/items/${phone.id}/stock`).set(P.bearer(biz.token)).send({ kind: 'restock', serials: ['G-1'] });
    customer = await registerUser(app);
    base = await state();
  });

  const cases = {
    'a price that changed inside the lock': () => ({ lines: [{ position: 0, itemId: item.id, name: 'x', qty: 1, maxQty: 1, unitPriceFils: 1, taxRateBp: 1600, lineTotalFils: 1, voided: false, serial: null }] }),
    'an archived item': async () => { await prisma.catalogItem.update({ where: { id: item.id }, data: { active: false } }); return {}; },
    'a serial that is not in stock': () => ({ lines: [{ position: 0, itemId: phone.id, name: 'p', qty: 1, maxQty: 1, unitPriceFils: 9000, taxRateBp: 1600, lineTotalFils: 9000, voided: false, serial: 'NOPE' }] }),
    'stock out of range': async () => { await prisma.catalogItem.update({ where: { id: item.id }, data: { stockMilli: -1_000_000_000 } }); return {}; },
    'a customer that does not exist': () => ({ customerSerial: 'NXS-00000-00000' }),
    'points at the INTEGER ceiling': async () => { await prisma.user.update({ where: { id: customer.user.id }, data: { loyaltyPoints: 2_147_483_647 } }); return {}; },
    'the pending bill cap': async () => { await prisma.business.update({ where: { id: biz.business.id }, data: { status: 'pending', lastBillNo: 500 } }); return {}; },
    'a pending business with a customer': async () => { await prisma.business.update({ where: { id: biz.business.id }, data: { status: 'pending' } }); return {}; },
  };

  afterEach(async () => {
    await prisma.catalogItem.update({ where: { id: item.id }, data: { active: true, stockMilli: 20_000 } });
    await prisma.user.update({ where: { id: customer.user.id }, data: { loyaltyPoints: 0 } });
    await prisma.business.update({ where: { id: biz.business.id }, data: { status: 'active', lastBillNo: 0 } });
  });

  test.each(Object.keys(cases))('%s', async (name) => {
    const over = await cases[name]();
    const before = await state();
    const [row] = await direct(over);
    expect(row.billRowId).toBeNull();
    expect(row.id ?? null).toBeNull(); // no receipt row either
    expect(await state()).toEqual(before);
    expect(before.bills).toBe(base.bills);
  });
});

test('S141: the Undo shape (a voided serial line plus the same serial live) pays once; two live lines are still refused', async () => {
  const phone = await P.addItem(app, owner, { name: 'Undo phone', priceFils: 100000, serialTracked: true });
  await request(app).post(`/api/pos/items/${phone.id}/stock`).set(P.bearer(owner.token)).send({ kind: 'restock', serials: ['UN-1', 'UN-2'] });
  const twice = await sell(app, cashier, payBody([line(phone, 1, { serial: 'UN-1' }), line(phone, 1, { serial: 'UN-1' })]));
  expect(twice.status).toBe(409);
  expect(twice.body.code).toBe('serial_twice');
  const res = await sell(app, cashier, payBody([line(phone, 1, { serial: 'UN-1', voided: true }), line(phone, 1, { serial: 'UN-1' })]));
  expect(res.status).toBe(201);
  expect(res.body.bill.lines.map((l) => [l.serial ?? null, l.voided])).toEqual([[null, true], ['UN-1', false]]);
  const sold = await prisma.itemSerial.findFirst({ where: { itemId: phone.id, serial: 'UN-1' } });
  expect(sold.status).toBe('sold');
  expect(await prisma.stockMovement.count({ where: { serialId: sold.id, kind: 'sale' } })).toBe(1);
  expect(await stockOf(phone.id)).toBe(1000);
  const detail = await request(app).get(`/api/pos/bills/${res.body.bill.id}`).set(P.bearer(owner.token));
  expect(detail.body.bill.lines).toHaveLength(2);
});
