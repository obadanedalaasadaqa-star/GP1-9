// Helpers for the Phase 18 loyalty tests.
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { registerUser, verifyUser } = require('./helpers');
const P = require('./posHelpers');
const { line, restock, approve } = require('./posBillHelpers');

const auth = (token) => ({ Authorization: `Bearer ${token}` });

// An approved business with an owner, one cashier and a stocked 8.000 JD item.
async function shop(app, { price = 8000 } = {}) {
  const biz = await P.ownerReady(app, { specialty: 'Pet shop' });
  await approve(biz.business.id);
  const till = await P.addCashier(app, biz, `c${crypto.randomInt(0, 1e6)}`);
  const item = await P.addItem(app, biz, { name: 'Dog food', priceFils: price });
  await restock(app, biz, item, 100);
  return { biz, till, item, bid: biz.business.id };
}

async function customer(app) {
  const c = await registerUser(app);
  await verifyUser(c.user.id);
  return c;
}

// Points the ledger-correct way: an account row plus one earn entry (balance = sum of entries).
async function givePoints(bid, userId, n) {
  await prisma.$executeRaw`INSERT INTO nexus_loyalty_accounts ("businessId", "userId", balance) VALUES (${bid}, ${userId}, ${n}::int)
    ON CONFLICT ("businessId", "userId") DO UPDATE SET balance = nexus_loyalty_accounts.balance + ${n}::int`;
  await prisma.$executeRaw`INSERT INTO nexus_loyalty_entries ("businessId", "userId", kind, points) VALUES (${bid}, ${userId}, 'earn', ${n}::int)`;
}

async function balanceOf(bid, userId) {
  const [r] = await prisma.$queryRaw`SELECT
    (SELECT balance FROM nexus_loyalty_accounts WHERE "businessId" = ${bid} AND "userId" = ${userId}) AS balance,
    (SELECT COALESCE(sum(points), 0)::int FROM nexus_loyalty_entries WHERE "businessId" = ${bid} AND "userId" = ${userId}) AS ledger,
    (SELECT count(*)::int FROM nexus_loyalty_entries WHERE "businessId" = ${bid} AND "userId" = ${userId}) AS entries`;
  return r;
}

async function addReward(app, owner, body) {
  const res = await request(app).post('/api/pos/rewards').set(P.bearer(owner.token)).send(body);
  if (res.status !== 201) throw new Error(`addReward failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.reward;
}

// The open body. lines default to one unit of [item].
function openBody({ customer: c, reward, item, qty = 1, credit = 1000, lines, clientId }) {
  const ls = lines ?? [line(item, qty)];
  const gross = ls.filter((l) => !l.voided).reduce((s, l) => s + l.qty * l.unitPriceFils, 0);
  return { clientId: clientId ?? crypto.randomUUID(), customerCode: c.user.serialNumber, redeem: { rewardId: reward.id }, lines: ls, totalFils: gross - credit };
}

const decide = (app, c, id, approve) => request(app).post(`/api/user/loyalty/requests/${id}`).set(auth(c.token)).send({ approve });
const payOpen = (app, who, id, body) => request(app).post(`/api/pos/bills/${id}/pay`).set(P.bearer(who.token)).send(body);
const cancelOpen = (app, who, id) => request(app).post(`/api/pos/bills/${id}/cancel`).set(P.bearer(who.token)).send({});

module.exports = { auth, shop, customer, givePoints, balanceOf, addReward, openBody, decide, payOpen, cancelOpen };
