// The POS refund (Phase 19): ONE statement in the house style of billQueries.pay. Lock, check every rule
// inside the locked rows, then write everything or nothing and return the flags. Every write CTE carries
// the OK gate (S28, S60). Lock order (S29, S50): business, the bill, the requested lines, items, serials,
// customer, account. The customer is whoever the LOCKED bill names (S62): no customer or receipt id is
// ever passed in. Only Prisma.sql templates; arrays go in through unnest.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');
const { MAX_STOCK_MILLI } = require('./posStock');
const { lockAccount } = require('./loyaltyQueries');
const { lockBusiness, MAX_POINTS } = require('./billQueries');

const OK = Prisma.sql`EXISTS (SELECT 1 FROM ok)`;

/**
 * The first read of a refund: the refund already stored under this clientId, the bill (no customerId or
 * receiptId, S62) and every line. Returns one row { existing, bill, lines } (json columns, null when absent).
 */
async function readForRefund({ bid, id, clientId }) {
  const rows = await prisma.$queryRaw`
    SELECT
      (SELECT json_build_object('id', r.id, 'billId', r."billId") FROM nexus_bill_refunds r
        WHERE r."businessId" = ${bid} AND r."clientId" = ${clientId}) AS existing,
      (SELECT json_build_object('id', b.id, 'status', b.status, 'totalFils', b."totalFils", 'discountFils', b."discountFils",
                'refundedFils', b."refundedFils", 'pricesIncludeTax', b."pricesIncludeTax",
                'loyaltyEarned', b."loyaltyEarned", 'loyaltySpent', b."loyaltySpent")
         FROM nexus_bills b WHERE b.id = ${id} AND b."businessId" = ${bid}) AS bill,
      (SELECT coalesce(json_agg(json_build_object('position', l.position, 'kind', l.kind, 'voided', l.voided,
                'serialId', l."serialId", 'qtyMilli', l."qtyMilli", 'refundedQtyMilli', l."refundedQtyMilli",
                'unitPriceFils', l."unitPriceFils", 'taxRateBp', l."taxRateBp",
                'itemDiscountFils', l."itemDiscountFils", 'billDiscountFils', l."billDiscountFils") ORDER BY l.position), '[]'::json)
         FROM nexus_bill_lines l WHERE l."billId" = ${id} AND l."businessId" = ${bid}) AS lines`;
  return rows[0];
}

/**
 * Refund part or all of a bill. p: bid, id, staffId, clientId, refundId, positions[], qtyMilli[] (requested),
 * expectedMilli[] (each line's refundedQtyMilli the JS priced from), expectedRefundedFils, amountFils, full,
 * due, dueNexus, returned, refundCap, refundsPerBill.
 * Returns one flag row { notFound, suspended, refundCap, billRefundCap, notRefundable, stale, tooMuch,
 * outOfRange, pointsFull } plus, when written, refundRowId, customerId (the LOCKED one, used only as the emit
 * target), receiptId, refundedAmount and status.
 */
function refund(p) {
  const { bid, id, staffId, clientId, refundId, amountFils, full, reason = null } = p;
  return prisma.$queryRaw`
    WITH ${lockBusiness(bid)},
    bill AS (
      SELECT id, status, "customerId", "receiptId", "refundedFils" FROM nexus_bills
       WHERE id = ${id} AND "businessId" = ${bid} AND (SELECT count(*) FROM biz) >= 0
         FOR UPDATE
    ), al AS (
      SELECT l.position, l.kind, l.voided, l."qtyMilli", l."refundedQtyMilli" FROM nexus_bill_lines l
       WHERE l."billId" = ${id} AND l."businessId" = ${bid} AND (SELECT count(*) FROM bill) >= 0
       ORDER BY l.position FOR UPDATE
    ), req AS (
      SELECT t.position, t."reqMilli", t."expMilli"
        FROM unnest(${p.positions}::int[], ${p.qtyMilli}::int[], ${p.expectedMilli}::int[]) AS t(position, "reqMilli", "expMilli")
    ), bl AS (
      SELECT l.position, l.kind, l.voided, l."itemId", l."serialId", l."qtyMilli", l."refundedQtyMilli", r."reqMilli", r."expMilli"
        FROM nexus_bill_lines l JOIN req r ON r.position = l.position
       WHERE l."billId" = ${id} AND l."businessId" = ${bid} AND (SELECT count(*) FROM al) >= 0
       ORDER BY l.position FOR UPDATE OF l
    ), items AS (
      SELECT i.id, i."trackStock", i."stockMilli" FROM nexus_catalog_items i
       WHERE i."businessId" = ${bid} AND i.id IN (SELECT "itemId" FROM bl WHERE kind = 'item' AND NOT voided)
         AND (SELECT count(*) FROM bl) >= 0
       ORDER BY i.id FOR UPDATE
    ), ser AS (
      SELECT s.id FROM nexus_item_serials s
       WHERE s."businessId" = ${bid} AND s.id IN (SELECT "serialId" FROM bl WHERE "serialId" IS NOT NULL)
         AND (SELECT count(*) FROM items) >= 0
       ORDER BY s.id FOR UPDATE
    ), cust AS (
      SELECT id, "loyaltyPoints" FROM nexus_users
       WHERE id = (SELECT "customerId" FROM bill) AND (SELECT count(*) FROM ser) >= 0
       FOR UPDATE
    ), ${lockAccount(bid, Prisma.sql`(SELECT id FROM cust)`, 'cust')}, stockd AS (
      SELECT i.id, i."stockMilli", sum(b."reqMilli"::bigint) AS d
        FROM items i JOIN bl b ON b."itemId" = i.id
       WHERE i."trackStock" AND b.kind = 'item' AND NOT b.voided
       GROUP BY i.id, i."stockMilli"
    ), pts AS (
      SELECT LEAST(${p.due}::int, COALESCE((SELECT balance FROM acct), 0)) AS taken,
             LEAST(${p.dueNexus}::int, COALESCE((SELECT "loyaltyPoints" FROM cust), 0)) AS "nexusTaken",
             CASE WHEN EXISTS (SELECT 1 FROM acct) THEN ${p.returned}::int ELSE 0 END AS returned
    ), chk AS (
      SELECT
        NOT EXISTS (SELECT 1 FROM bill) AS "notFound",
        COALESCE((SELECT status = 'suspended' FROM biz), false) AS suspended,
        COALESCE((SELECT status = 'pending' FROM biz), false)
          AND (SELECT count(*) FROM nexus_bill_refunds WHERE "businessId" = ${bid}) >= ${p.refundCap}::int AS "refundCap",
        (SELECT count(*) FROM nexus_bill_refunds WHERE "billId" = ${id} AND "businessId" = ${bid}) >= ${p.refundsPerBill}::int AS "billRefundCap",
        EXISTS (SELECT 1 FROM bill WHERE status NOT IN ('paid', 'partly_refunded')) AS "notRefundable",
        (EXISTS (SELECT 1 FROM bill WHERE "refundedFils" <> ${p.expectedRefundedFils}::int)
         OR EXISTS (SELECT 1 FROM bl WHERE "refundedQtyMilli" <> "expMilli")
         -- another refund (even of 0-fil lines) changed whether this one finishes the bill: the JS amount and status are stale
         OR ${full}::boolean <> NOT EXISTS (SELECT 1 FROM al LEFT JOIN req r ON r.position = al.position
              WHERE al.kind = 'item' AND NOT al.voided AND al."refundedQtyMilli" + COALESCE(r."reqMilli", 0) <> al."qtyMilli")) AS stale,
        ((SELECT count(*) FROM bl) < (SELECT count(*) FROM req)
         OR EXISTS (SELECT 1 FROM bl WHERE kind <> 'item' OR voided OR "reqMilli" > "qtyMilli" - "refundedQtyMilli"
                      OR ("serialId" IS NOT NULL AND "reqMilli" <> "qtyMilli"))) AS "tooMuch",
        EXISTS (SELECT 1 FROM stockd WHERE "stockMilli"::bigint + d > ${MAX_STOCK_MILLI}::bigint) AS "outOfRange",
        EXISTS (SELECT 1 FROM acct, pts WHERE acct.balance::bigint - pts.taken + pts.returned > ${MAX_POINTS}::bigint) AS "pointsFull"
    ), ok AS (
      SELECT 1 AS one FROM chk
       WHERE NOT "notFound" AND NOT suspended AND NOT "refundCap" AND NOT "billRefundCap" AND NOT "notRefundable"
         AND NOT stale AND NOT "tooMuch" AND NOT "outOfRange" AND NOT "pointsFull"
    ), rf AS (
      INSERT INTO nexus_bill_refunds (id, "businessId", "billId", "clientId", "staffId", "amountFils", "loyaltyDelta", "nexusPointsTaken", reason)
      SELECT ${refundId}, ${bid}, ${id}, ${clientId}, ${staffId}, ${amountFils}::int,
             (SELECT returned - taken FROM pts), (SELECT "nexusTaken" FROM pts), ${reason}::text
       WHERE ${OK}
      RETURNING id
    ), rl AS (
      INSERT INTO nexus_bill_refund_lines ("refundId", "businessId", "billId", position, "qtyMilli")
      SELECT ${refundId}, ${bid}, ${id}, b.position, b."reqMilli" FROM bl b WHERE ${OK}
    ), lu AS (
      UPDATE nexus_bill_lines l SET "refundedQtyMilli" = l."refundedQtyMilli" + b."reqMilli"
        FROM bl b WHERE l."billId" = ${id} AND l."businessId" = ${bid} AND l.position = b.position AND ${OK}
      RETURNING l.position
    ), bu AS (
      UPDATE nexus_bills b SET "refundedFils" = b."refundedFils" + ${amountFils}::int, status = ${full ? 'refunded' : 'partly_refunded'}
       WHERE b.id = ${id} AND b."businessId" = ${bid} AND ${OK}
      RETURNING b.status
    ), mv AS (
      INSERT INTO nexus_stock_movements ("businessId", "itemId", kind, "qtyMilli", "serialId", "staffId", "billId")
      SELECT ${bid}, b."itemId", 'refund', b."reqMilli", b."serialId", ${staffId}, ${id}
        FROM bl b JOIN items i ON i.id = b."itemId" WHERE i."trackStock" AND ${OK}
    ), up AS (
      UPDATE nexus_catalog_items i SET "stockMilli" = (d."stockMilli" + d.d)::int, "updatedAt" = NOW()
        FROM stockd d WHERE i.id = d.id AND i."businessId" = ${bid} AND ${OK}
      RETURNING i.id
    ), sv AS (
      UPDATE nexus_item_serials s SET status = 'in_stock', "updatedAt" = NOW()
        FROM ser WHERE s.id = ser.id AND s."businessId" = ${bid} AND s.status = 'sold' AND ${OK}
      RETURNING s.id
    ), gu AS (
      UPDATE nexus_users u SET "loyaltyPoints" = u."loyaltyPoints" - (SELECT "nexusTaken" FROM pts)
        FROM cust WHERE u.id = cust.id AND ${OK}
      RETURNING u.id
    ), au AS (
      UPDATE nexus_loyalty_accounts a SET balance = a.balance + (SELECT returned - taken FROM pts), "updatedAt" = NOW()
       WHERE a."businessId" = ${bid} AND a."userId" = (SELECT id FROM cust) AND (SELECT returned - taken FROM pts) <> 0 AND ${OK}
      RETURNING a."userId"
    ), le AS (
      INSERT INTO nexus_loyalty_entries ("businessId", "userId", kind, points, "billId")
      SELECT ${bid}, cust.id, 'refund', pts.returned - pts.taken, ${id}
        FROM cust, pts WHERE EXISTS (SELECT 1 FROM acct) AND pts.returned - pts.taken <> 0 AND ${OK}
    ), rc AS (
      UPDATE nexus_receipts r SET "refundedAmount" = ((SELECT "refundedFils" FROM bill) + ${amountFils}::int) / 1000.0
       WHERE r.id = (SELECT "receiptId" FROM bill) AND ${OK}
      RETURNING r.id, r."refundedAmount"
    )
    SELECT chk.*, (SELECT id FROM rf) AS "refundRowId", (SELECT id FROM cust) AS "customerId",
           (SELECT id FROM rc) AS "receiptId", (SELECT "refundedAmount" FROM rc) AS "refundedAmount",
           (SELECT status FROM bu) AS status
      FROM chk`;
}

module.exports = { refund, readForRefund };
