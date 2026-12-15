// Extra 3 (#27): discounts through the API. Case C (three tax rates, a bill discount) paid, receipted, claimed and
// refunded; the cashier limit (S144); strict fields (S145); stored discounts on an open bill (S146); no points for
// a free item (S147); refunds (S148); the limit setting (S154).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { cleanup, registerUser } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock, snapshot } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');

jest.setTimeout(180_000);
let app;
const uuid = () => crypto.randomUUID();
const H = 3_600_000;
const refund = (S, id, lines, totalFils) => request(app).post(`/api/pos/bills/${id}/refund`)
  .set(P.bearer(S.biz.token)).send({ clientId: uuid(), lines, totalFils });
const dash = (S) => request(app).get('/api/pos/dashboard').set(P.bearer(S.biz.token))
  .query({ bounds: `${new Date(Date.now() - H).toISOString()},${new Date(Date.now() + H).toISOString()}` });
const setLimit = (S, bp) => request(app).patch('/api/pos/business').set(P.bearer(S.biz.token)).send({ cashierDiscountMaxBp: bp });
const rows = (S) => prisma.$queryRaw`
  SELECT l.position, l."itemDiscountFils", l."billDiscountFils", b."saleDiscountFils" FROM nexus_bill_lines l
    JOIN nexus_bills b ON b.id = l."billId" WHERE b."businessId" = ${S.bid} AND l.kind = 'item' ORDER BY b.number, l.position`;

// An approved business that EXCLUDES tax (16%) with case C's three items: 10.000 (16%), 2 x 2.500 (0%), 3 x 0.333 (4%).
async function shopC() {
  const S = await L.shop(app);
  await prisma.business.update({ where: { id: S.bid }, data: { pricesIncludeTax: false } });
  S.items = [
    await P.addItem(app, S.biz, { name: 'Big', priceFils: 10000 }),
    await P.addItem(app, S.biz, { name: 'Free of tax', priceFils: 2500, taxRateBp: 0 }),
    await P.addItem(app, S.biz, { name: 'Small', priceFils: 333, taxRateBp: 4 * 100 }),
  ];
  for (const i of S.items) await restock(app, S.biz, i, 100);
  return S;
}
const caseC = (S, extra = {}) => payBody([line(S.items[0], 1), line(S.items[1], 2), line(S.items[2], 3)], { billDiscountFils: 1500, totalFils: 15985, ...extra });

beforeAll(() => { app = createApp({ rateLimit: false, testRoutes: true }); });
afterAll(async () => {
  await budgetChecksIdle();
  await P.cleanupPos();
  await cleanup();
});

describe('27a/27d case C through the API', () => {
  let S;
  beforeAll(async () => { S = await shopC(); });

  test('the shares 937, 469, 94 are stored, a wrong total is total_mismatch, the reply carries the discounts', async () => {
    const wrong = await sell(app, S.biz, caseC(S, { totalFils: 15986 }));
    expect(wrong.status).toBe(409);
    expect(wrong.body).toMatchObject({ code: 'total_mismatch', totalFils: 15985 });
    const res = await sell(app, S.biz, caseC(S));
    expect(res.status).toBe(201);
    expect(res.body.bill).toMatchObject({ subtotalFils: 15999, saleDiscountFils: 1500, taxFils: 1486, totalFils: 15985, discountFils: 0 });
    expect(res.body.bill.lines.map((l) => l.billDiscountFils)).toEqual([937, 469, 94]);
    const r = await rows(S);
    expect(r.map((x) => x.billDiscountFils)).toEqual([937, 469, 94]);
    expect(r[0].saleDiscountFils).toBe(1500);
    const got = await request(app).get(`/api/pos/bills/${res.body.bill.id}`).set(P.bearer(S.biz.token));
    expect(got.body.bill).toMatchObject({ saleDiscountFils: 1500 });
    expect(got.body.bill.lines.map((l) => [l.itemDiscountFils, l.billDiscountFils])).toEqual([[0, 937], [0, 469], [0, 94]]);
  });

  test('sent and claimed receipts both get a Discount line of -1.5 and the lines add up to 15.985', async () => {
    const c = await L.customer(app);
    const owner = await sell(app, S.biz, caseC(S, { customerCode: c.user.serialNumber }));
    expect(owner.status).toBe(201);
    const sentReceipt = (await request(app).get('/api/user/receipts').set(L.auth(c.token))).body[0];
    const unclaimed = await sell(app, S.biz, caseC(S));
    const u = await registerUser(app);
    const claimed = await request(app).post('/api/user/receipts/claim').set(L.auth(u.token)).send({ code: unclaimed.body.bill.claimCode });
    expect(claimed.status).toBe(201);
    for (const receipt of [sentReceipt, claimed.body.receipt]) {
      expect(receipt.totalAmount).toBe(15.985);
      const lines = receipt.lineItems;
      expect(lines.map((l) => l.kind)).toEqual([undefined, undefined, undefined, 'discount', 'tax']);
      expect(lines[3]).toEqual({ name: 'Discount', qty: 1, unitPrice: -1.5, kind: 'discount' });
      expect(Math.round(lines.reduce((s, l) => s + l.qty * l.unitPrice, 0) * 1000)).toBe(15985);
      expect(receipt.items).toEqual(['Big', 'Free of tax x2', 'Small x3', 'Discount', 'Tax']);
    }
  });
});

describe('27b/S144 the cashier limit', () => {
  let S;
  const sellC = (who, billDiscountFils, totalFils = 15985) => sell(app, who, caseC(S, { billDiscountFils, totalFils }));
  beforeAll(async () => { S = await shopC(); });

  test('the default limit is 0: any discount, item or bill, is 403 discount_limit and writes nothing; the owner is free', async () => {
    const before = await snapshot(S.bid, { itemIds: S.items.map((i) => i.id) });
    const bill = await sellC(S.till, 1, 1);
    expect(bill.status).toBe(403);
    expect(bill.body).toMatchObject({ code: 'discount_limit', maxBp: 0, error: 'This discount is more than you can give.' });
    const item = await sell(app, S.till, payBody([line(S.items[0], 1, { itemDiscountFils: 1 })], { totalFils: 11599 }));
    expect(item.status).toBe(403);
    expect(item.body.code).toBe('discount_limit');
    expect(await snapshot(S.bid, { itemIds: S.items.map((i) => i.id) })).toEqual(before);
    expect((await sell(app, S.biz, caseC(S))).status).toBe(201);
    expect((await sell(app, S.till, payBody([line(S.items[0], 1)], { totalFils: 11600 }))).status).toBe(201); // no discount, no limit
  });

  test('at 10% of 15.999 a cashier may take 1.599: 1.500 passes, 1.600 does not, item and bill together count', async () => {
    expect((await setLimit(S, 1000)).body.business.cashierDiscountMaxBp).toBe(1000);
    const before = await snapshot(S.bid, { itemIds: S.items.map((i) => i.id) });
    expect((await sellC(S.till, 1600, 1)).status).toBe(403);
    const mixed = await sell(app, S.till, payBody([line(S.items[0], 1, { itemDiscountFils: 1000 }), line(S.items[1], 2), line(S.items[2], 3)], { billDiscountFils: 600, totalFils: 1 }));
    expect(mixed.status).toBe(403); // 1000 + 600 > 1599, though each fits alone
    expect(await snapshot(S.bid, { itemIds: S.items.map((i) => i.id) })).toEqual(before);
    expect((await sellC(S.till, 1500)).status).toBe(201);
  });

  test('an open (reward) bill is held to the same limit', async () => {
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
    const item = await P.addItem(app, S.biz, { name: 'Plain', priceFils: 8000 });
    await restock(app, S.biz, item, 10);
    const before = await snapshot(S.bid, { userId: c.user.id, itemIds: [item.id] });
    const open = { ...L.openBody({ customer: c, reward, item }), billDiscountFils: 900 }; // limit 10% of 8.000 = 0.800
    const refused = await sell(app, S.till, open);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('discount_limit');
    expect(await snapshot(S.bid, { userId: c.user.id, itemIds: [item.id] })).toEqual(before);
    // 800 off 8.000 = 7.200, tax 1.152, minus the reward 1.000 = 7.352
    const ok = await sell(app, S.till, { ...L.openBody({ customer: c, reward, item, credit: 1000 }), billDiscountFils: 800, totalFils: 7352 });
    expect(ok.status).toBe(201);
    expect(ok.body.bill).toMatchObject({ status: 'open', saleDiscountFils: 800, discountFils: 1000, totalFils: 7352 });
  });

  test('S146: an open bill is paid with its stored discounts after the owner lowers the limit to 0', async () => {
    expect((await setLimit(S, 1000)).status).toBe(200);
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
    const item = await P.addItem(app, S.biz, { name: 'Plain 2', priceFils: 8000 });
    await restock(app, S.biz, item, 10);
    const open = await sell(app, S.till, { ...L.openBody({ customer: c, reward, item, credit: 1000 }), billDiscountFils: 800, totalFils: 7352 });
    expect(open.status).toBe(201);
    expect((await setLimit(S, 0)).status).toBe(200);
    expect((await L.decide(app, c, open.body.bill.id, true)).status).toBe(200);
    const bad = await L.payOpen(app, S.till, open.body.bill.id, { payment: { method: 'card' }, totalFils: 7352, billDiscountFils: 0 });
    expect(bad.status).toBe(400); // S145: a discount key on /pay is an unknown key
    const paid = await L.payOpen(app, S.till, open.body.bill.id, { payment: { method: 'card' }, totalFils: 7352 });
    expect(paid.status).toBe(200);
    expect(paid.body.bill).toMatchObject({ status: 'paid', totalFils: 7352, saleDiscountFils: 800 });
    // the receipt adds up to what was paid: item 8.000, Discount -0.800, Tax 1.152, Points reward -1.000
    const receipt = (await request(app).get('/api/user/receipts').set(L.auth(c.token))).body[0];
    expect(receipt.totalAmount).toBe(7.352);
    expect(receipt.lineItems.map((l) => l.kind)).toEqual([undefined, 'discount', 'tax', 'credit']);
    expect(Math.round(receipt.lineItems.reduce((s, l) => s + l.qty * l.unitPrice, 0) * 1000)).toBe(7352);
  });

  test('S154: a cashier cannot change the limit; the owner can; 10001, -1, 1.5 and "10" are 400', async () => {
    const res = await request(app).patch('/api/pos/business').set(P.bearer(S.till.token)).send({ cashierDiscountMaxBp: 10000 });
    expect(res.status).toBe(403);
    expect((await prisma.business.findUnique({ where: { id: S.bid } })).cashierDiscountMaxBp).toBe(0);
    for (const bad of [10001, -1, 1.5, '10', null]) {
      const r = await setLimit(S, bad);
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('The cashier discount limit must be between 0% and 100%.');
    }
    for (const ok of [0, 10000]) expect((await setLimit(S, ok)).body.business.cashierDiscountMaxBp).toBe(ok);
    // a cashier gets the limit in /me and sign-in (the till needs it)
    expect((await request(app).get('/api/pos/me').set(P.bearer(S.till.token))).body.business.cashierDiscountMaxBp).toBe(10000);
    expect((await L.shop(app)).biz.business.cashierDiscountMaxBp).toBe(0);
  });
});

describe('S145 strict fields', () => {
  let S;
  beforeAll(async () => { S = await shopC(); });

  test('bad types and ranges are 400; a dropped price is prices_changed and writes nothing', async () => {
    const one = (extra, lineExtra = {}) => payBody([line(S.items[0], 1, lineExtra)], extra);
    const bad = [
      one({ billDiscountFils: '5' }), one({ billDiscountFils: 1.5 }), one({ billDiscountFils: -1 }), one({ billDiscountFils: null }),
      one({}, { itemDiscountFils: '5' }), one({}, { itemDiscountFils: -1 }), one({}, { itemDiscountFils: 1.5 }), one({}, { itemDiscountFils: 10001 }),
      { ...one({ discountFils: 5 }) },
    ];
    for (const b of bad) expect((await sell(app, S.biz, b)).status).toBe(400);
    // more than the bill (a bill discount past the net of the lines) is 409 discount_too_big
    const tooBig = await sell(app, S.biz, one({ billDiscountFils: 10001, totalFils: 1 }));
    expect(tooBig.status).toBe(409);
    expect(tooBig.body).toMatchObject({ code: 'discount_too_big', error: 'The discount is more than the bill.' });
    // the till priced 10.000 with a 6.000 discount, then the price dropped to 5.000
    await prisma.catalogItem.update({ where: { id: S.items[0].id }, data: { priceFils: 5000 } });
    const before = await snapshot(S.bid, { itemIds: [S.items[0].id] });
    const dropped = await sell(app, S.biz, payBody([line(S.items[0], 1, { unitPriceFils: 10000, itemDiscountFils: 6000 })], { totalFils: 1 }));
    expect(dropped.status).toBe(409);
    expect(dropped.body.code).toBe('prices_changed');
    expect(await snapshot(S.bid, { itemIds: [S.items[0].id] })).toEqual(before);
  });
});

describe('27e/S147 item rewards on a discounted line', () => {
  let S;
  beforeAll(async () => {
    S = await L.shop(app, { price: 5000 });
    await prisma.business.update({ where: { id: S.bid }, data: { taxRateBp: 1600 } });
  });
  const open = async (c, reward, body) => sell(app, S.biz, { ...L.openBody({ customer: c, reward, item: S.item, credit: 0 }), ...body });

  test.each([[true, 4500, 4500], [false, 5220, 5220]])('prices include tax %s: the reward is worth %i and the total is %i', async (incl, credit, total) => {
    await prisma.business.update({ where: { id: S.bid }, data: { pricesIncludeTax: incl } });
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'item', pointsCost: 10, itemId: S.item.id });
    const res = await open(c, reward, { lines: [line(S.item, 2, { itemDiscountFils: 1000 })], totalFils: total });
    expect(res.status).toBe(201);
    expect(res.body.bill).toMatchObject({ discountFils: credit, totalFils: total, saleDiscountFils: 1000 });
  });

  test('a 100% item discount, and a 100% bill discount, refuse the reward: 409 reward_no_value, nothing written, points kept', async () => {
    const c = await L.customer(app);
    await L.givePoints(S.bid, c.user.id, 100);
    const reward = await L.addReward(app, S.biz, { kind: 'item', pointsCost: 10, itemId: S.item.id });
    const before = await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] });
    const bal = await L.balanceOf(S.bid, c.user.id);
    for (const body of [
      { lines: [line(S.item, 2, { itemDiscountFils: 10000 })], totalFils: 0 },
      { lines: [line(S.item, 2)], billDiscountFils: 10000, totalFils: 0 },
    ]) {
      const res = await open(c, reward, body);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'reward_no_value', error: 'This item is already free on this bill.' });
    }
    expect(await snapshot(S.bid, { userId: c.user.id, itemIds: [S.item.id] })).toEqual(before);
    expect(await L.balanceOf(S.bid, c.user.id)).toEqual(bal);
  });
});

describe('27c/S148 refunds on a discounted bill', () => {
  test('R2 through the API gives 2265, 313, 10513 and the rest 2894 = the paid total; the dashboard counts 2266 after the first', async () => {
    const S = await shopC();
    const bill = (await sell(app, S.biz, caseC(S))).body.bill;
    const first = await refund(S, bill.id, [{ position: 1, qty: 1 }], 2265);
    expect(first.status).toBe(201);
    expect(first.body.refund.amountFils).toBe(2265);
    const d = (await dash(S)).body;
    expect(d.sales).toMatchObject({ discountFils: 1500, grossFils: 15985, refundFils: 2265, netFils: 13720 });
    expect(d.topItems.find((i) => i.name === 'Free of tax')).toMatchObject({ qty: 1, salesFils: 2266 });
    expect((await refund(S, bill.id, [{ position: 2, qty: 1 }], 313)).status).toBe(201);
    expect((await refund(S, bill.id, [{ position: 0, qty: 1 }], 10513)).status).toBe(201);
    const wrong = await refund(S, bill.id, [{ position: 1, qty: 1 }, { position: 2, qty: 2 }], 2895);
    expect(wrong.status).toBe(409);
    expect(wrong.body).toMatchObject({ code: 'total_mismatch', amountFils: 2894 });
    const last = await refund(S, bill.id, [{ position: 1, qty: 1 }, { position: 2, qty: 2 }], 2894);
    expect(last.status).toBe(201);
    expect(last.body.bill).toMatchObject({ status: 'refunded', refundedFils: 15985 });
  });

  test('R1: three units at a time give 966, 967, 967 and the points taken back are 1, 1, 0 (store and Nexus)', async () => {
    const S = await L.shop(app, { price: 1000 });
    const c = await L.customer(app);
    const res = await sell(app, S.biz, payBody([line(S.item, 3, { itemDiscountFils: 100 })], { totalFils: 2900, customerCode: c.user.serialNumber }));
    expect(res.status).toBe(201);
    expect(res.body.bill.loyaltyEarned).toBe(2);
    const g0 = (await prisma.user.findUnique({ where: { id: c.user.id } })).loyaltyPoints;
    const deltas = [];
    for (const amount of [966, 967, 967]) {
      const r = await refund(S, res.body.bill.id, [{ position: 0, qty: 1 }], amount);
      expect(r.status).toBe(201);
      deltas.push(r.body.refund.loyaltyDelta);
    }
    expect(deltas).toEqual([-1, -1, 0]);
    expect((await prisma.user.findUnique({ where: { id: c.user.id } })).loyaltyPoints).toBe(g0 - 2);
    expect(await L.balanceOf(S.bid, c.user.id)).toMatchObject({ balance: 0, ledger: 0 });
  });
});

test('a bill with no discount reads and refunds exactly as before (27e)', async () => {
  const S = await L.shop(app);
  const res = await sell(app, S.till, payBody([line(S.item, 3)]));
  expect(res.status).toBe(201);
  expect(res.body.bill).toMatchObject({ saleDiscountFils: 0, totalFils: 24000 });
  expect(res.body.bill.lines[0]).toMatchObject({ itemDiscountFils: 0, billDiscountFils: 0 });
  expect((await refund(S, res.body.bill.id, [{ position: 0, qty: 1 }], 8000)).status).toBe(201);
});

test('the database refuses a discount past the line, a bill discount past the subtotal, and a limit past 100%', async () => {
  const S = await L.shop(app);
  const res = await sell(app, S.till, payBody([line(S.item, 1)]));
  const id = res.body.bill.id;
  await expect(prisma.$executeRaw`UPDATE nexus_bill_lines SET "itemDiscountFils" = 8001 WHERE "billId" = ${id}`).rejects.toThrow();
  await expect(prisma.$executeRaw`UPDATE nexus_bill_lines SET "itemDiscountFils" = 4000, "billDiscountFils" = 4001 WHERE "billId" = ${id}`).rejects.toThrow();
  await expect(prisma.$executeRaw`UPDATE nexus_bills SET "saleDiscountFils" = 8001 WHERE id = ${id}`).rejects.toThrow();
  await expect(prisma.$executeRaw`UPDATE nexus_businesses SET "cashierDiscountMaxBp" = 10001 WHERE id = ${S.bid}`).rejects.toThrow();
});
