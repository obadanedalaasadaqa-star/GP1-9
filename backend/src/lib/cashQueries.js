// The cash count reads and writes (Extra 3). Expected cash = opening + cash sales - cash refunds since the last
// count. Each count stores the ALL-TIME cash totals it saw and the next one subtracts them, so a sale is never
// missed or counted twice, whatever its createdAt (a reward bill keeps the time it was opened). The first count
// subtracts what was created before `from`. Every query carries "businessId" = bid (S149). Only Prisma.sql.
// BIGINT sums come back as BigInt; present() turns them into Numbers (safe for any real shop), never ::int.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');
const { SALES } = require('./dashboardQueries');

// shortcut: the all-time sum reads every cash bill of the business; keep running totals on the business row if it gets slow.
const totals = (bid, from) => Prisma.sql`
  last AS (
    SELECT * FROM nexus_cash_counts WHERE "businessId" = ${bid} ORDER BY number DESC LIMIT 1
  ), cs AS (
    SELECT coalesce(sum("totalFils"), 0)::bigint AS total,
           coalesce(sum("totalFils") FILTER (WHERE "createdAt" < ${from}::timestamptz), 0)::bigint AS before
      FROM nexus_bills WHERE "businessId" = ${bid} AND ${SALES} AND "paymentMethod" = 'cash'
  ), cr AS (
    SELECT coalesce(sum(r."amountFils"), 0)::bigint AS total,
           coalesce(sum(r."amountFils") FILTER (WHERE r."createdAt" < ${from}::timestamptz), 0)::bigint AS before
      FROM nexus_bill_refunds r JOIN nexus_bills b ON b.id = r."billId" AND b."businessId" = r."businessId"
     WHERE r."businessId" = ${bid} AND b."paymentMethod" = 'cash'
  ), base AS (
    SELECT coalesce((SELECT number FROM last), 0) AS number,
           coalesce((SELECT "createdAt" FROM last), ${from}::timestamptz) AS "sinceAt",
           coalesce((SELECT "countedFils" FROM last), 0) AS opening,
           cs.total - coalesce((SELECT "salesTotalFils" FROM last), cs.before) AS sales,
           cr.total - coalesce((SELECT "refundTotalFils" FROM last), cr.before) AS refunds,
           cs.total AS "salesTotal", cr.total AS "refundTotal"
      FROM cs, cr
  )`;

/** What the next count would start from: { lastNumber, sinceAt, openingFils, salesFils, refundFils }. */
async function current(bid, from) {
  const [r] = await prisma.$queryRaw`
    WITH ${totals(bid, from.toISOString())}
    SELECT number, "sinceAt", opening, sales, refunds FROM base`;
  return { lastNumber: r.number, sinceAt: r.sinceAt.toISOString(), openingFils: Number(r.opening), salesFils: Number(r.sales), refundFils: Number(r.refunds) };
}

const present = (c) => {
  const expectedFils = c.openingFils + Number(c.salesFils) - Number(c.refundFils);
  return {
    id: c.id, number: c.number, createdAt: c.createdAt.toISOString(), sinceAt: c.sinceAt.toISOString(), staffName: c.staffName,
    suggestedOpeningFils: c.suggested ?? null, openingFils: c.openingFils, salesFils: Number(c.salesFils), refundFils: Number(c.refundFils),
    expectedFils, countedFils: c.countedFils, differenceFils: c.countedFils - expectedFils,
  };
};

// The previous count's counted cash comes from LAG over the business's own counts, before any limit.
const counts = (bid, where, limit) => prisma.$queryRaw`
  SELECT * FROM (
    SELECT c.*, st."firstName" || ' ' || st."lastName" AS "staffName",
           LAG(c."countedFils") OVER (ORDER BY c.number) AS suggested
      FROM nexus_cash_counts c JOIN nexus_business_staff st ON st.id = c."staffId" AND st."businessId" = c."businessId"
     WHERE c."businessId" = ${bid}) x
   WHERE ${where}
   ORDER BY number DESC LIMIT ${limit}::int`;

async function list(bid) {
  return (await counts(bid, Prisma.sql`true`, 30)).map(present);
}

async function byClientId(bid, clientId) {
  const rows = await counts(bid, Prisma.sql`"clientId" = ${clientId}`, 1);
  return rows[0] ? present(rows[0]) : null;
}

/**
 * Save a count. The business row is locked in a statement of its own first (as open() does), so the checks below
 * see every sale that committed before it. Inserts only when the clientId is new, lastNumber is still the last
 * count's number and expectedFils equals the SENT opening + cash sales - cash refunds. Returns the inserted id
 * or null.
 */
async function save({ bid, staffId, id, clientId, from, lastNumber, openingFils, countedFils, expectedFils }) {
  const [, rows] = await prisma.$transaction([
    prisma.$executeRaw`SELECT 1 FROM nexus_businesses WHERE id = ${bid} FOR UPDATE`,
    prisma.$queryRaw`
      WITH ${totals(bid, from.toISOString())}, ok AS (
        SELECT 1 AS one FROM base
         WHERE NOT EXISTS (SELECT 1 FROM nexus_cash_counts WHERE "businessId" = ${bid} AND "clientId" = ${clientId})
           AND base.number = ${lastNumber}::int
           AND ${openingFils}::bigint + base.sales - base.refunds = ${expectedFils}::bigint
      ), ins AS (
        INSERT INTO nexus_cash_counts (id, "businessId", "clientId", number, "staffId", "sinceAt", "openingFils", "countedFils",
                                       "salesFils", "refundFils", "salesTotalFils", "refundTotalFils")
        SELECT ${id}, ${bid}, ${clientId}, base.number + 1, ${staffId}, base."sinceAt", ${openingFils}::int, ${countedFils}::int,
               base.sales, base.refunds, base."salesTotal", base."refundTotal"
          FROM base WHERE EXISTS (SELECT 1 FROM ok)
        RETURNING id
      )
      SELECT id FROM ins`,
  ]);
  return rows[0]?.id ?? null;
}

module.exports = { current, list, byClientId, save };
