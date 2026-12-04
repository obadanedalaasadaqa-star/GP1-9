// Helpers for the Phase 17 bill tests.
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const P = require('./posHelpers');

const sell = (app, who, body) => request(app).post('/api/pos/bills').set(P.bearer(who.token)).send(body);

// A body line for [item] (an item from P.addItem).
const line = (item, qty = 1, extra = {}) => ({
  itemId: item.id, qty, maxQty: qty, unitPriceFils: item.priceFils, voided: false, ...extra,
});

// A pay body: total = the sum of the non-voided lines (prices include tax, the default).
function payBody(lines, extra = {}) {
  const total = lines.filter((l) => !l.voided).reduce((s, l) => s + l.qty * l.unitPriceFils, 0);
  return { clientId: crypto.randomUUID(), lines, totalFils: total, payment: { method: 'card' }, ...extra };
}

const restock = (app, owner, item, qty) => request(app).post(`/api/pos/items/${item.id}/stock`)
  .set(P.bearer(owner.token)).send({ kind: 'restock', qty });

const approve = (businessId) => P.setStatus(businessId, 'active');

// The state a refused bill must leave alone (S28).
async function snapshot(bid, { userId, itemIds = [] } = {}) {
  const count = async (table) => (await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${table} WHERE "businessId" = $1`, bid))[0].n;
  const u = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { loyaltyPoints: true } }) : null;
  return {
    points: u?.loyaltyPoints ?? null,
    lastBillNo: (await prisma.business.findUnique({ where: { id: bid } })).lastBillNo,
    stock: (await prisma.catalogItem.findMany({ where: { id: { in: itemIds } }, orderBy: { id: 'asc' }, select: { stockMilli: true } })).map((i) => i.stockMilli),
    serials: (await prisma.itemSerial.findMany({ where: { businessId: bid }, orderBy: { id: 'asc' }, select: { status: true } })).map((s) => s.status),
    bills: await count('nexus_bills'),
    lines: await count('nexus_bill_lines'),
    movements: await count('nexus_stock_movements'),
    receipts: u ? (await prisma.receipt.count({ where: { userId } })) : null,
  };
}

module.exports = { sell, line, payBody, restock, approve, snapshot };
