// The owner's dashboard reads (Phase 19). Both take [bid] so the Phase 22 AI and the Phase 23 admin can
// reuse them. Every CTE is scoped by it (S64): the sales bills first, then lines, refunds, staff, items and
// loyalty entries each carry their own "businessId" = bid and join on ("billId", "businessId"). Only Prisma.sql.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');

const SALES = Prisma.sql`status IN ('paid', 'partly_refunded', 'refunded')`;

// What is left of a bill line after discounts and refunds, in fils (Extra 3): its net less the refunded share.
// bigint division floors, as refundAmount's back(m). An undiscounted line gives price * qty left, as before.
// [l] is the alias of nexus_bill_lines.
const lineLeftFils = (l) => Prisma.sql`sum((${Prisma.raw(l)}."lineTotalFils" - ${Prisma.raw(l)}."itemDiscountFils" - ${Prisma.raw(l)}."billDiscountFils")::bigint
           - (${Prisma.raw(l)}."lineTotalFils" - ${Prisma.raw(l)}."itemDiscountFils" - ${Prisma.raw(l)}."billDiscountFils")::bigint
             * ${Prisma.raw(l)}."refundedQtyMilli" / ${Prisma.raw(l)}."qtyMilli")`;

/** One row of json columns: sales, refunds, payments, cashiers, topItems, loyalty. [from, to) are Dates. */
async function summary(bid, from, to) {
  const f = from.toISOString();
  const t = to.toISOString();
  const rows = await prisma.$queryRaw`
    WITH sb AS (
      SELECT id, "staffId", "paymentMethod", "totalFils", "saleDiscountFils" FROM nexus_bills
       WHERE "businessId" = ${bid} AND ${SALES} AND "createdAt" >= ${f}::timestamptz AND "createdAt" < ${t}::timestamptz
    ), rf AS (
      SELECT "billId", "amountFils" FROM nexus_bill_refunds
       WHERE "businessId" = ${bid} AND "createdAt" >= ${f}::timestamptz AND "createdAt" < ${t}::timestamptz
    )
    SELECT
      (SELECT json_build_object('bills', count(*), 'grossFils', coalesce(sum("totalFils"), 0),
         'discountFils', coalesce(sum("saleDiscountFils"), 0)) FROM sb) AS sales,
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
                ${lineLeftFils('l')} AS "salesFils"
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

/**
 * The sales export (Extra 3): one row per sale bill (by its createdAt) and one per refund (by its own createdAt),
 * oldest first, so the totals add up to the dashboard's net. At most [cap] + 1 rows leave the database (S151).
 * Refund rows keep the bill's payment method and have a negative total and nulls before it.
 */
function salesRows(bid, from, to, cap) {
  const f = from.toISOString();
  const t = to.toISOString();
  return prisma.$queryRaw`
    SELECT * FROM (
      SELECT 'sale' AS type, b.number, b."createdAt", st."firstName" || ' ' || st."lastName" AS "staffName", b."paymentMethod",
             b."pricesIncludeTax", b."subtotalFils", b."saleDiscountFils", b."taxFils", b."discountFils" AS "rewardFils", b."totalFils"
        FROM nexus_bills b JOIN nexus_business_staff st ON st.id = b."staffId" AND st."businessId" = b."businessId"
       WHERE b."businessId" = ${bid} AND ${SALES} AND b."createdAt" >= ${f}::timestamptz AND b."createdAt" < ${t}::timestamptz
      UNION ALL
      SELECT 'refund', b.number, r."createdAt", st."firstName" || ' ' || st."lastName", b."paymentMethod",
             NULL::boolean, NULL::int, NULL::int, NULL::int, NULL::int, -r."amountFils"
        FROM nexus_bill_refunds r
        JOIN nexus_bills b ON b.id = r."billId" AND b."businessId" = r."businessId"
        JOIN nexus_business_staff st ON st.id = r."staffId" AND st."businessId" = r."businessId"
       WHERE r."businessId" = ${bid} AND r."createdAt" >= ${f}::timestamptz AND r."createdAt" < ${t}::timestamptz
    ) x ORDER BY "createdAt", type DESC, number LIMIT ${cap + 1}::int`;
}

module.exports = { summary, lowStock, LOW, SALES, lineLeftFils, salesRows };
