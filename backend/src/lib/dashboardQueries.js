// The owner's dashboard reads (Phase 19). Both take [bid] so the Phase 22 AI and the Phase 23 admin can
// reuse them. Every CTE is scoped by it (S64): the sales bills first, then lines, refunds, staff, items and
// loyalty entries each carry their own "businessId" = bid and join on ("billId", "businessId"). Only Prisma.sql.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');

const SALES = Prisma.sql`status IN ('paid', 'partly_refunded', 'refunded')`;

/** One row of json columns: sales, refunds, payments, cashiers, topItems, loyalty. [from, to) are Dates. */
async function summary(bid, from, to) {
  const f = from.toISOString();
  const t = to.toISOString();
  const rows = await prisma.$queryRaw`
    WITH sb AS (
      SELECT id, "staffId", "paymentMethod", "totalFils" FROM nexus_bills
       WHERE "businessId" = ${bid} AND ${SALES} AND "createdAt" >= ${f}::timestamptz AND "createdAt" < ${t}::timestamptz
    ), rf AS (
      SELECT "billId", "amountFils" FROM nexus_bill_refunds
       WHERE "businessId" = ${bid} AND "createdAt" >= ${f}::timestamptz AND "createdAt" < ${t}::timestamptz
    )
    SELECT
      (SELECT json_build_object('bills', count(*), 'grossFils', coalesce(sum("totalFils"), 0)) FROM sb) AS sales,
      (SELECT json_build_object('count', count(*), 'fils', coalesce(sum("amountFils"), 0)) FROM rf) AS refunds,
      (SELECT coalesce(json_agg(p ORDER BY p.method), '[]'::json) FROM (
         SELECT m AS method, sum(bills) AS bills, sum(gross) AS "grossFils", sum(refund) AS "refundFils" FROM (
           SELECT "paymentMethod" AS m, count(*) AS bills, sum("totalFils") AS gross, 0 AS refund FROM sb GROUP BY 1
           UNION ALL
           SELECT b."paymentMethod", 0, 0, sum(r."amountFils") FROM rf r
             JOIN nexus_bills b ON b.id = r."billId" AND b."businessId" = ${bid} GROUP BY 1
         ) x GROUP BY m) p) AS payments,
      (SELECT coalesce(json_agg(c ORDER BY c."grossFils" DESC, c.name, c.id), '[]'::json) FROM (
         SELECT st.id, st."firstName" || ' ' || st."lastName" AS name, st."firstName", count(*) AS bills, sum(sb."totalFils") AS "grossFils"
           FROM sb JOIN nexus_business_staff st ON st.id = sb."staffId" AND st."businessId" = ${bid}
          GROUP BY st.id, st."firstName", st."lastName") c) AS cashiers,
      (SELECT coalesce(json_agg(q ORDER BY q."qtyMilli" DESC, q.name, q."itemId"), '[]'::json) FROM (
         SELECT l."itemId", COALESCE(i.name, max(l.name)) AS name, sum(l."qtyMilli" - l."refundedQtyMilli") AS "qtyMilli",
                sum(l."unitPriceFils"::bigint * (l."qtyMilli" - l."refundedQtyMilli") / 1000) AS "salesFils"
           FROM nexus_bill_lines l
           JOIN sb ON sb.id = l."billId" AND l."businessId" = ${bid}
           LEFT JOIN nexus_catalog_items i ON i.id = l."itemId" AND i."businessId" = ${bid}
          WHERE l.kind = 'item' AND NOT l.voided
          GROUP BY l."itemId", i.name
         HAVING sum(l."qtyMilli" - l."refundedQtyMilli") > 0
          ORDER BY 3 DESC, 2, 1 LIMIT 10) q) AS "topItems",
      (SELECT json_build_object(
          'earned', coalesce(sum(points) FILTER (WHERE kind = 'earn'), 0),
          'redeemed', coalesce(-sum(points) FILTER (WHERE kind = 'redeem'), 0),
          'refunded', coalesce(sum(points) FILTER (WHERE kind = 'refund'), 0),
          'redemptions', count(*) FILTER (WHERE kind = 'redeem'),
          'customers', count(DISTINCT "userId"))
         FROM nexus_loyalty_entries
        WHERE "businessId" = ${bid} AND "createdAt" >= ${f}::timestamptz AND "createdAt" < ${t}::timestamptz) AS loyalty`;
  return rows[0];
}

const LOW = Prisma.sql`active AND "trackStock" AND "lowStockMilli" IS NOT NULL AND "stockMilli" <= "lowStockMilli"`;

/** The low items of [bid] (most below their level first) and how many there are in all. */
async function lowStock(bid, limit = 50) {
  const rows = await prisma.$queryRaw`
    SELECT (SELECT coalesce(json_agg(t), '[]'::json) FROM (
              SELECT id, name, "stockMilli", "lowStockMilli" FROM nexus_catalog_items
               WHERE "businessId" = ${bid} AND ${LOW}
               ORDER BY "stockMilli"::bigint - "lowStockMilli", name, id LIMIT ${limit}::int) t) AS items,
           (SELECT count(*)::int FROM nexus_catalog_items WHERE "businessId" = ${bid} AND ${LOW}) AS total`;
  return rows[0];
}

module.exports = { summary, lowStock, LOW, SALES };
