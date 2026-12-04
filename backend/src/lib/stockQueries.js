// The stock ledger writes (Phase 16). Each is ONE statement: lock the item row,
// check every guard, then write the ledger rows, the serials and the cached
// stockMilli together, or nothing at all. Only Prisma.sql tagged templates;
// arrays go in as parameters to unnest (S8). Every row is scoped to the
// business id from the session (S7).
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');
const { MAX_STOCK_MILLI } = require('./posStock');

// The item row, locked so parallel writes queue up and see the newest stock.
const locked = (bid, itemId) => Prisma.sql`
  locked AS (
    SELECT id, "stockMilli", "trackStock", "serialTracked" FROM nexus_catalog_items
     WHERE id = ${itemId} AND "businessId" = ${bid}
       FOR UPDATE
  )`;

const inRange = (delta) => Prisma.sql`abs("stockMilli"::bigint + ${delta}::bigint) <= ${MAX_STOCK_MILLI}::bigint`;

// The final row: { found, wrongType, outOfRange, dups, missing, capHit } plus
// the updated item's columns (null when nothing was written).
const result = (serialMode, delta, extra = Prisma.empty) => Prisma.sql`
  SELECT f.*, up.* FROM (
    SELECT EXISTS (SELECT 1 FROM locked) AS found,
           EXISTS (SELECT 1 FROM locked
                    WHERE NOT "trackStock" OR "serialTracked" <> ${serialMode}::boolean) AS "wrongType",
           EXISTS (SELECT 1 FROM locked WHERE NOT (${inRange(delta)}) OR abs(${delta}::bigint) > 2147483647) AS "outOfRange"
           ${extra}
  ) f LEFT JOIN up ON true`;

const updateStock = (setTo) => Prisma.sql`
  up AS (
    UPDATE nexus_catalog_items i SET "stockMilli" = ${setTo}, "updatedAt" = NOW()
      FROM ok WHERE i.id = ok.id
    RETURNING i.*
  )`;

/** Each builder returns the query, not awaited (routes/pos.js runs it with firstRow). */

/** Non-serial restock of [qtyMilli] (> 0). */
function restock({ bid, itemId, staffId, qtyMilli, note }) {
  return prisma.$queryRaw`
    WITH ${locked(bid, itemId)},
    ok AS (
      SELECT id, "stockMilli" FROM locked
       WHERE "trackStock" AND NOT "serialTracked" AND ${inRange(qtyMilli)}
    ), mv AS (
      INSERT INTO nexus_stock_movements ("businessId", "itemId", kind, "qtyMilli", "staffId", note)
      SELECT ${bid}, id, 'restock', ${qtyMilli}::int, ${staffId}, ${note}::text FROM ok
    ), ${updateStock(Prisma.sql`ok."stockMilli" + ${qtyMilli}::int`)}
    ${result(false, qtyMilli)}`;
}

/**
 * Non-serial count: the ledger gets countedMilli - stock (no row when 0). The
 * delta is bigint and checked before any int cast (S30, Phase 16 review).
 */
function count({ bid, itemId, staffId, countedMilli, note }) {
  const countedDelta = Prisma.sql`(${countedMilli}::bigint - "stockMilli"::bigint)`;
  return prisma.$queryRaw`
    WITH ${locked(bid, itemId)},
    ok AS (
      SELECT id, "stockMilli", ${countedMilli}::bigint - "stockMilli"::bigint AS delta FROM locked
       WHERE "trackStock" AND NOT "serialTracked"
         AND ${inRange(countedDelta)} AND abs(${countedDelta}::bigint) <= 2147483647
    ), mv AS (
      INSERT INTO nexus_stock_movements ("businessId", "itemId", kind, "qtyMilli", "staffId", note)
      SELECT ${bid}, id, 'adjustment', delta::int, ${staffId}, ${note}::text FROM ok WHERE delta <> 0
    ), ${updateStock(Prisma.sql`${countedMilli}::int`)}
    ${result(false, countedDelta, Prisma.sql`, (SELECT delta::int FROM ok) AS delta`)}`;
}

/**
 * Serial restock: one serial row and one +1 ledger row per serial. Refused
 * when a serial already exists in the business (dups), or when a pending
 * business would pass [serialCap] serials of any status (capHit, S10b).
 */
function restockSerials({ bid, itemId, staffId, serials, note, pending, serialCap }) {
  const n = serials.length;
  return prisma.$queryRaw`
    WITH ${locked(bid, itemId)},
    input AS (SELECT unnest(${serials}::text[]) AS serial),
    dups AS (
      SELECT s.serial FROM nexus_item_serials s JOIN input ON input.serial = s.serial
       WHERE s."businessId" = ${bid}
    ), cap AS (
      SELECT ${pending}::boolean
             AND (SELECT count(*) FROM nexus_item_serials WHERE "businessId" = ${bid}) + ${n}::int > ${serialCap}::int
             AS hit
    ), ok AS (
      SELECT id, "stockMilli" FROM locked
       WHERE "trackStock" AND "serialTracked" AND ${inRange(n * 1000)}
         AND NOT EXISTS (SELECT 1 FROM dups) AND NOT (SELECT hit FROM cap)
    ), ins AS (
      INSERT INTO nexus_item_serials ("businessId", "itemId", serial)
      SELECT ${bid}, ok.id, input.serial FROM ok CROSS JOIN input
      RETURNING id
    ), mv AS (
      INSERT INTO nexus_stock_movements ("businessId", "itemId", kind, "qtyMilli", "serialId", "staffId", note)
      SELECT ${bid}, ${itemId}, 'restock', 1000, ins.id, ${staffId}, ${note}::text FROM ins
    ), ${updateStock(Prisma.sql`ok."stockMilli" + ${n * 1000}::int`)}
    ${result(true, n * 1000, Prisma.sql`,
      (SELECT array_agg(serial ORDER BY serial) FROM dups) AS dups,
      (SELECT hit FROM cap) AS "capHit"`)}`;
}

/** Serial removal: each serial must be in stock for this item (S7), else nothing is written. */
function removeSerials({ bid, itemId, staffId, serials, note }) {
  const n = serials.length;
  return prisma.$queryRaw`
    WITH ${locked(bid, itemId)},
    input AS (SELECT unnest(${serials}::text[]) AS serial),
    hit AS (
      SELECT s.id, s.serial FROM nexus_item_serials s
       WHERE s."businessId" = ${bid} AND s."itemId" = ${itemId} AND s.status = 'in_stock'
         AND s.serial IN (SELECT serial FROM input)
         FOR UPDATE
    ), missing AS (
      SELECT serial FROM input WHERE serial NOT IN (SELECT serial FROM hit)
    ), ok AS (
      SELECT id, "stockMilli" FROM locked
       WHERE "trackStock" AND "serialTracked" AND ${inRange(-n * 1000)}
         AND NOT EXISTS (SELECT 1 FROM missing)
    ), gone AS (
      UPDATE nexus_item_serials s SET status = 'removed', "updatedAt" = NOW()
        FROM hit WHERE s.id = hit.id AND EXISTS (SELECT 1 FROM ok)
      RETURNING s.id
    ), mv AS (
      INSERT INTO nexus_stock_movements ("businessId", "itemId", kind, "qtyMilli", "serialId", "staffId", note)
      SELECT ${bid}, ${itemId}, 'adjustment', -1000, gone.id, ${staffId}, ${note}::text FROM gone
    ), ${updateStock(Prisma.sql`ok."stockMilli" - ${n * 1000}::int`)}
    ${result(true, -n * 1000, Prisma.sql`,
      (SELECT array_agg(serial ORDER BY serial) FROM missing) AS missing`)}`;
}

module.exports = { restock, count, restockSerials, removeSerials };
