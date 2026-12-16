// Phase 18: S58, deleting a business or a user with loyalty rows works and cleans up.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup, makeApp } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');
const { deleteAccount } = require('../src/lib/deleteAccount');

jest.setTimeout(120_000);
let app;
beforeAll(() => { app = createApp({ rateLimit: false, testRoutes: true }); });
afterAll(async () => { await P.cleanupPos(); await cleanup(); });

const count = async (table, col, v) => (await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${table} WHERE "${col}" = $1`, v))[0].n;

test('the ledger refuses UPDATE (append-only)', async () => {
  const S = await L.shop(app);
  const c = await L.customer(app);
  await L.givePoints(S.bid, c.user.id, 5);
  await expect(prisma.$executeRaw`UPDATE nexus_loyalty_entries SET points = 9 WHERE "userId" = ${c.user.id}`).rejects.toThrow();
});

test('deleting a business with rewards, accounts, earn and redeem entries and an open bill succeeds', async () => {
  const S = await L.shop(app);
  const c = await L.customer(app);
  await L.givePoints(S.bid, c.user.id, 50);
  const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
  const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
  await L.decide(app, c, o.body.bill.id, true);
  await L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: 7000 });
  await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
  await prisma.business.delete({ where: { id: S.bid } });
  for (const t of ['nexus_rewards', 'nexus_loyalty_accounts', 'nexus_loyalty_entries', 'nexus_bills']) {
    expect(await count(t, 'businessId', S.bid)).toBe(0);
  }
});

test('deleting a user with accounts at two businesses succeeds; bills stay with customerId NULL', async () => {
  const A = await L.shop(app);
  const B = await L.shop(app);
  const c = await L.customer(app);
  for (const S of [A, B]) {
    await sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber }));
  }
  expect(await prisma.loyaltyAccount.count({ where: { userId: c.user.id } })).toBe(2);
  await prisma.user.delete({ where: { id: c.user.id } });
  expect(await prisma.loyaltyAccount.count({ where: { userId: c.user.id } })).toBe(0);
  expect(await prisma.loyaltyEntry.count({ where: { userId: c.user.id } })).toBe(0);
  const bills = await prisma.bill.findMany({ where: { businessId: { in: [A.bid, B.bid] } } });
  expect(bills).toHaveLength(2);
  expect(bills.every((b) => b.customerId === null)).toBe(true);
});

test('S68: deleting a business with refunds, refund lines, refund movements and refund entries succeeds and removes them', async () => {
  const S = await L.shop(app);
  const c = await L.customer(app);
  const res = await sell(app, S.till, payBody([line(S.item, 2)], { customerCode: c.user.serialNumber }));
  const r = await request(app).post(`/api/pos/bills/${res.body.bill.id}/refund`).set(P.bearer(S.biz.token))
    .send({ clientId: require('crypto').randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 8000 });
  expect(r.status).toBe(201);
  expect(await count('nexus_bill_refunds', 'businessId', S.bid)).toBe(1);
  expect(await count('nexus_bill_refund_lines', 'businessId', S.bid)).toBe(1);
  expect(await prisma.loyaltyEntry.count({ where: { businessId: S.bid, kind: 'refund' } })).toBe(1);
  await prisma.business.delete({ where: { id: S.bid } });
  for (const t of ['nexus_bill_refunds', 'nexus_bill_refund_lines', 'nexus_stock_movements', 'nexus_loyalty_entries', 'nexus_bills']) {
    expect(await count(t, 'businessId', S.bid)).toBe(0);
  }
});

test('nexus_bill_refunds refuses UPDATE (append-only)', async () => {
  const S = await L.shop(app);
  const res = await sell(app, S.till, payBody([line(S.item, 1)]));
  await request(app).post(`/api/pos/bills/${res.body.bill.id}/refund`).set(P.bearer(S.biz.token))
    .send({ clientId: require('crypto').randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 8000 });
  await expect(prisma.$executeRaw`UPDATE nexus_bill_refunds SET "amountFils" = 1 WHERE "businessId" = ${S.bid}`).rejects.toThrow();
});

// ---- Extra 4: deleting an app account (S160, S162) ----
const auth = L.auth;
const del = (c) => request(app).delete('/api/user/me').set(auth(c.token)).send({ currentPassword: c.password });

test('S162: every key reached from nexus_users is CASCADE or SET NULL; every userId/customerId column is on that walk; SET NULL tables have no BEFORE UPDATE trigger', async () => {
  const keys = await prisma.$queryRaw`
    SELECT c.conrelid::regclass::text AS tbl, c.confrelid::regclass::text AS ref, c.confdeltype::text AS del,
           (SELECT array_agg(a.attname ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS cols
      FROM pg_constraint c WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`;
  const reached = new Set(['nexus_users']);
  const setNull = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const k of keys) {
      if (!reached.has(k.ref)) continue;
      expect([k.tbl, k.del === 'c' || k.del === 'n']).toEqual([k.tbl, true]);
      if (k.del === 'n') setNull.add(k.tbl);
      if (k.del === 'c' && !reached.has(k.tbl)) { reached.add(k.tbl); grew = true; }
    }
  }
  const cols = await prisma.$queryRaw`
    SELECT table_name AS tbl, column_name AS col FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name LIKE 'nexus\_%' AND column_name IN ('userId', 'customerId')`;
  for (const { tbl, col } of cols) {
    const covered = keys.some((k) => k.tbl === tbl && k.cols.includes(col) && (reached.has(k.ref) || k.ref === 'nexus_users'));
    expect([tbl, col, covered]).toEqual([tbl, col, true]);
  }
  expect(setNull.has('nexus_bills')).toBe(true);
  for (const t of setNull) {
    const [{ n }] = await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal AND (tgtype & 2) <> 0 AND (tgtype & 16) <> 0`, t);
    expect([t, n]).toEqual([t, 0]);
  }
});

// One row of this user in every table that points at the user, and one of the shop's bills for them.
async function fill(c) {
  const u = c.user.id;
  await prisma.receipt.create({ data: { userId: u, source: 'user', storeName: 'Own', category: 'Food', totalAmount: 3, items: [], pointsEarned: 0 } });
  await prisma.authIdentity.create({ data: { userId: u, provider: 'google', subject: `s_${u}`, email: c.email } });
  await prisma.aiInsight.create({ data: { userId: u, inputHash: 'h', summary: 's', tip: 't', model: 'm' } });
  await prisma.aiReport.create({ data: { userId: u, rangeKey: '1m', inputHash: 'h', headline: 'h', narrative: 'n', model: 'm' } });
  await prisma.aiUsage.create({ data: { userId: u, day: new Date(), kind: 'chat', count: 1 } });
  await prisma.budget.create({ data: { userId: u, category: 'Food', monthlyLimit: 50 } });
  await prisma.budgetAlert.create({ data: { userId: u, category: 'Food', month: '2026-12', level: 80, spent: 40, monthlyLimit: 50 } });
}
const TABLES = ['nexus_receipts', 'nexus_verification_codes', 'nexus_auth_identities', 'nexus_ai_insights', 'nexus_ai_reports',
  'nexus_ai_usage', 'nexus_budgets', 'nexus_budget_alerts', 'nexus_loyalty_accounts', 'nexus_loyalty_entries'];
const rowsOf = async (u) => {
  const out = {};
  for (const t of TABLES) out[t] = await prisma.$queryRawUnsafe(`SELECT * FROM ${t} WHERE "userId" = $1 ORDER BY 1, 2`, u);
  out.user = await prisma.$queryRawUnsafe('SELECT * FROM nexus_users WHERE id = $1', u);
  out.bills = await prisma.$queryRawUnsafe('SELECT * FROM nexus_bills WHERE "customerId" = $1 ORDER BY id', u);
  return JSON.stringify(out);
};

test('full delete: no row keeps the user, a second user and the shops\' bill totals are untouched', async () => {
  const A = await L.shop(app);
  const B = await L.shop(app);
  const c1 = await L.customer(app);
  const c2 = await L.customer(app);
  for (const c of [c1, c2]) {
    await fill(c);
    for (const S of [A, B]) await sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber }));
  }
  expect(await prisma.loyaltyEntry.count({ where: { userId: c1.user.id } })).toBeGreaterThan(0);
  const before2 = await rowsOf(c2.user.id);
  const billsBefore = (await prisma.bill.findMany({ where: { businessId: { in: [A.bid, B.bid] } }, orderBy: { id: 'asc' } }))
    .map(({ id, number, totalFils, taxFils, subtotalFils, paymentMethod, status }) => ({ id, number, totalFils, taxFils, subtotalFils, paymentMethod, status }));

  expect((await del(c1)).status).toBe(204);

  for (const t of TABLES) expect([t, await count(t, 'userId', c1.user.id)]).toEqual([t, 0]);
  expect(await count('nexus_users', 'id', c1.user.id)).toBe(0);
  expect(await count('nexus_bills', 'customerId', c1.user.id)).toBe(0);
  expect(await rowsOf(c2.user.id)).toBe(before2);
  const after = await prisma.bill.findMany({ where: { businessId: { in: [A.bid, B.bid] } }, orderBy: { id: 'asc' } });
  expect(after.map(({ id, number, totalFils, taxFils, subtotalFils, paymentMethod, status }) => ({ id, number, totalFils, taxFils, subtotalFils, paymentMethod, status })))
    .toEqual(billsBefore);
  expect(after.filter((b) => b.receiptId === null && b.customerId === null)).toHaveLength(2);
  expect(await prisma.business.count({ where: { id: { in: [A.bid, B.bid] } } })).toBe(2);
});

describe('S160: the delete in parallel with a till', () => {
  let S;
  beforeAll(async () => { S = await L.shop(app); });
  const stockOf = async () => (await prisma.catalogItem.findUnique({ where: { id: S.item.id } })).stockMilli;

  // Whoever won: the user is gone, no bill is open without a customer, stock matches the bills.
  async function check(c) {
    expect(await count('nexus_users', 'id', c.user.id)).toBe(0);
    expect(await count('nexus_bills', 'customerId', c.user.id)).toBe(0);
    const [{ open }] = await prisma.$queryRaw`SELECT count(*)::int AS open FROM nexus_bills WHERE "businessId" = ${S.bid} AND status = 'open' AND "customerId" IS NULL`;
    expect(open).toBe(0);
    const [{ sold }] = await prisma.$queryRaw`
      SELECT coalesce(sum(l."qtyMilli" - l."refundedQtyMilli"), 0)::int AS sold FROM nexus_bill_lines l
        JOIN nexus_bills b ON b.id = l."billId" WHERE b."businessId" = ${S.bid} AND b.status NOT IN ('open', 'cancelled') AND NOT l.voided AND l."itemId" = ${S.item.id}`;
    expect(await stockOf()).toBe(100_000 - sold);
  }
  // A 500 must have written nothing: then the same delete goes through.
  async function finish(c, d) {
    expect([204, 500]).toContain(d.status);
    if (d.status === 500) expect((await del(c)).status).toBe(204);
    await check(c);
  }

  const kinds = {
    'a sale by serial': async (c) => {
      const [d, r] = await Promise.all([del(c), sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber }))]);
      expect([201, 404, 409, 500]).toContain(r.status);
      return d;
    },
    'a reward request': async (c) => {
      const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
      const [d, r] = await Promise.all([del(c), sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }))]);
      expect([201, 404, 409, 500]).toContain(r.status);
      return d;
    },
    'paying an approved bill': async (c) => {
      const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
      const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
      await L.decide(app, c, o.body.bill.id, true);
      const [d, r] = await Promise.all([del(c), L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: 7000 })]);
      expect([200, 201, 404, 409, 500]).toContain(r.status);
      return d;
    },
    'a refund': async (c) => {
      const paid = await sell(app, S.till, payBody([line(S.item, 2)], { customerCode: c.user.serialNumber }));
      const [d, r] = await Promise.all([del(c), request(app).post(`/api/pos/bills/${paid.body.bill.id}/refund`).set(P.bearer(S.biz.token))
        .send({ clientId: crypto.randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 8000 })]);
      expect([200, 201, 404, 409, 500]).toContain(r.status);
      return d;
    },
    'a claim': async (c) => {
      const bill = (await sell(app, S.till, payBody([line(S.item, 1)]))).body.bill;
      const [d, r] = await Promise.all([del(c), request(app).post('/api/user/receipts/claim').set(auth(c.token)).send({ code: bill.claimCode })]);
      expect([201, 401, 404, 409, 500]).toContain(r.status);
      return d;
    },
  };

  for (const [name, run] of Object.entries(kinds)) {
    test(`${name}, 10 times`, async () => {
      for (let i = 0; i < 10; i += 1) {
        const c = await L.customer(app);
        await L.givePoints(S.bid, c.user.id, 50);
        await finish(c, await run(c));
      }
    }, 170_000);
  }
});

// S160 forced orders: the bcrypt check lets the till always finish first in the parallel tests above, so here one
// row lock makes one side wait for the other, in both orders.
describe('S160: forced orders', () => {
  let S;
  beforeAll(async () => { S = await L.shop(app); });

  // Wait until [n] connections are blocked on a lock.
  const blocked = async (n) => {
    for (let i = 0; i < 400; i += 1) {
      const [{ w }] = await prisma.$queryRaw`SELECT count(*)::int AS w FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (w >= n) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`never blocked: ${n}`);
  };
  // Hold one row lock until the returned function is called.
  async function hold(sql, ...args) {
    let release; let ready;
    const gate = new Promise((r) => { release = r; });
    const isReady = new Promise((r) => { ready = r; });
    const done = prisma.$transaction(async (tx) => {
      if (!(await tx.$queryRawUnsafe(sql, ...args)).length) throw new Error('nothing to lock');
      ready(); await gate;
    }, { timeout: 20_000 });
    await Promise.race([isReady, done]);
    return async () => { release(); await done; };
  }

  async function check(c, item = S.item) {
    expect(await count('nexus_users', 'id', c.user.id)).toBe(0);
    expect(await count('nexus_bills', 'customerId', c.user.id)).toBe(0);
    const [{ open }] = await prisma.$queryRaw`SELECT count(*)::int AS open FROM nexus_bills WHERE "businessId" = ${S.bid} AND status = 'open' AND "customerId" IS NULL`;
    expect(open).toBe(0);
    const [{ sold }] = await prisma.$queryRaw`
      SELECT coalesce(sum(l."qtyMilli" - l."refundedQtyMilli"), 0)::int AS sold FROM nexus_bill_lines l
        JOIN nexus_bills b ON b.id = l."billId" WHERE b."businessId" = ${S.bid} AND b.status NOT IN ('open', 'cancelled') AND NOT l.voided AND l."itemId" = ${item.id}`;
    const [{ restocked }] = await prisma.$queryRaw`SELECT coalesce(sum("qtyMilli"), 0)::int AS restocked FROM nexus_stock_movements WHERE "itemId" = ${item.id} AND kind = 'restock'`;
    expect((await prisma.catalogItem.findUnique({ where: { id: item.id } })).stockMilli).toBe(restocked - sold);
    // a reward bill left open would keep its serials: none may stay reserved by a cancelled bill
    expect(await prisma.itemSerial.count({ where: { businessId: S.bid, status: { notIn: ['in_stock', 'sold'] } } })).toBe(0);
  }

  // Each case: set the customer up, return the till call (started only when awaited) and the status it may give.
  const cases = {
    'a sale': async (c) => ({ till: () => sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber })).then((r) => r) }),
    'a second sale to the same customer': async (c) => {
      await sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber }));
      return { till: () => sell(app, S.till, payBody([line(S.item, 1)], { customerCode: c.user.serialNumber })).then((r) => r) };
    },
    'a reward request': async (c) => {
      const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
      return { till: () => sell(app, S.till, L.openBody({ customer: c, reward, item: S.item })).then((r) => r) };
    },
    'paying an approved bill': async (c) => {
      const reward = await L.addReward(app, S.biz, { kind: 'credit', pointsCost: 10, valueFils: 1000 });
      const o = await sell(app, S.till, L.openBody({ customer: c, reward, item: S.item }));
      await L.decide(app, c, o.body.bill.id, true);
      return { till: () => L.payOpen(app, S.till, o.body.bill.id, { payment: { method: 'card' }, totalFils: 7000 }).then((r) => r) };
    },
    'a refund': async (c) => {
      const paid = await sell(app, S.till, payBody([line(S.item, 2)], { customerCode: c.user.serialNumber }));
      return {
        till: () => request(app).post(`/api/pos/bills/${paid.body.bill.id}/refund`).set(P.bearer(S.biz.token))
          .send({ clientId: crypto.randomUUID(), lines: [{ position: 0, qty: 1 }], totalFils: 8000 }).then((r) => r),
      };
    },
    'a claim': async (c) => {
      const bill = (await sell(app, S.till, payBody([line(S.item, 1)]))).body.bill;
      return { till: () => request(app).post('/api/user/receipts/claim').set(auth(c.token)).send({ code: bill.claimCode }).then((r) => r) };
    },
  };

  for (const [name, setup] of Object.entries(cases)) {
    for (const order of ['till first', 'delete first']) {
      test(`${name}, ${order}`, async () => {
        const c = await L.customer(app);
        await L.givePoints(S.bid, c.user.id, 50);
        const { till } = await setup(c);
        const { tokenVersion } = await prisma.user.findUnique({ where: { id: c.user.id } });
        let release;
        let del$; let till$;
        if (order === 'till first') {
          release = await hold('SELECT 1 AS x FROM nexus_loyalty_accounts WHERE "businessId" = $1 AND "userId" = $2 FOR UPDATE', S.bid, c.user.id);
          till$ = till(); await blocked(1);
          del$ = deleteAccount(c.user.id, tokenVersion); await blocked(2);
        } else {
          await prisma.budget.create({ data: { userId: c.user.id, category: 'Food', monthlyLimit: 50 } });
          release = await hold('SELECT 1 AS x FROM nexus_budgets WHERE "userId" = $1 FOR UPDATE', c.user.id);
          del$ = deleteAccount(c.user.id, tokenVersion); await blocked(1);
          till$ = till(); await blocked(2);
        }
        await release();
        const [deleted, r] = await Promise.all([del$, till$]);
        expect(deleted).toBe(true); // no deadlock: the delete is never the loser
        expect(r.status).not.toBe(500);
        await check(c);
      }, 60_000);
    }
  }
});
