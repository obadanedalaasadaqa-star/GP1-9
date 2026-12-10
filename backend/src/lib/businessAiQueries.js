// Read-only queries behind the business AI chat tools (Phase 22). Every statement is scoped by
// "businessId" = bid (S64) and uses Prisma.sql only. No model-chosen value becomes SQL text (S90): `by` and
// `sort` map through the constant fragments below; item, limit and tz are bound.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');
const { SALES, LOW } = require('./dashboardQueries');
const { escapeLike } = require('./posItems');
const { localDateOf, addDays, addMonthsClamped } = require('./aiDates');

const BUCKET = {
  day: { trunc: Prisma.sql`'day'`, fmt: Prisma.sql`'YYYY-MM-DD'` },
  month: { trunc: Prisma.sql`'month'`, fmt: Prisma.sql`'YYYY-MM'` },
};
const ORDER = {
  qty: Prisma.sql`3 DESC, 2, 1`,
  sales: Prisma.sql`4 DESC, 2, 1`,
};

/** Does [bid] have any sale bill at all? */
async function hasSales(bid) {
  const rows = await prisma.$queryRaw`SELECT 1 AS x FROM nexus_bills WHERE "businessId" = ${bid} AND ${SALES} LIMIT 1`;
  return rows.length > 0;
}

/**
 * Sales and refunds per local day or month over [fromUtc, toUtc), empty buckets included.
 * Returns [{ bucket: 'YYYY-MM-DD' | 'YYYY-MM', bills, grossFils, refundFils }].
 */
async function salesTrend(bid, fromUtc, toUtc, tz, by) {
  const b = BUCKET[by];
  if (!b) throw new Error('bad bucket');
  const f = fromUtc.toISOString();
  const t = toUtc.toISOString();
  // Local wall-clock time as a plain timestamp, so date_trunc does not depend on the session time zone.
  const local = Prisma.sql`(("createdAt" AT TIME ZONE 'UTC') + make_interval(mins => ${tz}::int))`;
  const [sales, refunds] = await Promise.all([
    prisma.$queryRaw`
      SELECT to_char(date_trunc(${b.trunc}, ${local}), ${b.fmt}) AS bucket, count(*)::int AS bills, coalesce(sum("totalFils"), 0)::bigint AS gross
        FROM nexus_bills
       WHERE "businessId" = ${bid} AND ${SALES} AND "createdAt" >= ${f}::timestamptz AND "createdAt" < ${t}::timestamptz
       GROUP BY 1`,
    prisma.$queryRaw`
      SELECT to_char(date_trunc(${b.trunc}, ${local}), ${b.fmt}) AS bucket, coalesce(sum("amountFils"), 0)::bigint AS fils
        FROM nexus_bill_refunds
       WHERE "businessId" = ${bid} AND "createdAt" >= ${f}::timestamptz AND "createdAt" < ${t}::timestamptz
       GROUP BY 1`,
  ]);
  const s = new Map(sales.map((r) => [r.bucket, r]));
  const r = new Map(refunds.map((x) => [x.bucket, x]));
  // The tool validated the span (at most 92 days or 24 months), so this loop is short.
  const first = localDateOf(fromUtc, tz);
  const last = localDateOf(new Date(toUtc.getTime() - 1), tz);
  const out = [];
  for (let d = by === 'month' ? `${first.slice(0, 7)}-01` : first; d <= last;
    d = by === 'month' ? addMonthsClamped(d, 1) : addDays(d, 1)) {
    const key = by === 'month' ? d.slice(0, 7) : d;
    out.push({
      bucket: key, bills: s.get(key)?.bills ?? 0, grossFils: Number(s.get(key)?.gross ?? 0), refundFils: Number(r.get(key)?.fils ?? 0),
    });
  }
  return out;
}

/** Items sold in [fromUtc, toUtc), net of refunds: [{ name, qtyMilli, salesFils, bills }], at most limit + 1 rows. */
async function itemSales(bid, fromUtc, toUtc, { name, sort, limit }) {
  const f = fromUtc.toISOString();
  const t = toUtc.toISOString();
  const like = name ? Prisma.sql`AND COALESCE(i.name, l.name) ILIKE ${'%' + escapeLike(name) + '%'}` : Prisma.empty;
  const rows = await prisma.$queryRaw`
    WITH sb AS (
      SELECT id FROM nexus_bills
       WHERE "businessId" = ${bid} AND ${SALES} AND "createdAt" >= ${f}::timestamptz AND "createdAt" < ${t}::timestamptz
    )
    SELECT l."itemId", COALESCE(i.name, max(l.name)) AS name, sum(l."qtyMilli" - l."refundedQtyMilli")::bigint AS "qtyMilli",
           sum(l."unitPriceFils"::bigint * (l."qtyMilli" - l."refundedQtyMilli") / 1000)::bigint AS "salesFils",
           count(DISTINCT l."billId")::int AS bills
      FROM nexus_bill_lines l
      JOIN sb ON sb.id = l."billId" AND l."businessId" = ${bid}
      LEFT JOIN nexus_catalog_items i ON i.id = l."itemId" AND i."businessId" = ${bid}
     WHERE l.kind = 'item' AND NOT l.voided ${like}
     GROUP BY l."itemId", i.name
    HAVING sum(l."qtyMilli" - l."refundedQtyMilli") > 0
     ORDER BY ${ORDER[sort]} LIMIT ${limit + 1}::int`;
  return rows.map((r) => ({ name: r.name, qtyMilli: Number(r.qtyMilli), salesFils: Number(r.salesFils), bills: r.bills }));
}

/** Active tracked items: { items: [{ name, kind, stockMilli, lowStockMilli }] (at most limit + 1), lowTotal }. */
async function stockItems(bid, { name, lowOnly, limit }) {
  const like = name ? Prisma.sql`AND name ILIKE ${'%' + escapeLike(name) + '%'}` : Prisma.empty;
  const low = lowOnly ? Prisma.sql`AND ${LOW}` : Prisma.empty;
  const order = lowOnly ? Prisma.sql`"stockMilli"::bigint - "lowStockMilli", name, id` : Prisma.sql`name, id`;
  const [items, total] = await Promise.all([
    prisma.$queryRaw`
      SELECT name, kind, "stockMilli", "lowStockMilli" FROM nexus_catalog_items
       WHERE "businessId" = ${bid} AND active AND "trackStock" ${like} ${low}
       ORDER BY ${order} LIMIT ${limit + 1}::int`,
    prisma.$queryRaw`SELECT count(*)::int AS n FROM nexus_catalog_items WHERE "businessId" = ${bid} AND ${LOW}`,
  ]);
  return { items, lowTotal: total[0].n };
}

module.exports = { hasSales, salesTrend, itemSales, stockItems };
