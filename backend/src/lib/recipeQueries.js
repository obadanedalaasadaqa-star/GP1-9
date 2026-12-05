// The recipe reads and writes (Phase 20). saveRecipe is ONE statement in the style of billQueries.pay:
// lock the business first (S75), check inside the locked rows, gate every write on OK (S28).
// Only Prisma.sql templates; arrays go in through unnest (S8). Every row is scoped to the business id (S76).
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');
const { lockBusiness } = require('./billQueries');

const OK = Prisma.sql`EXISTS (SELECT 1 FROM ok)`;

/** The recipe of item [id] sorted by name: [{ itemId, name, qty, trackStock, serialTracked, active, stockQty }]. */
async function readRecipe(bid, id) {
  const rows = await prisma.$queryRaw`
    SELECT i.id AS "itemId", i.name, r."qtyMilli", i."trackStock", i."serialTracked", i.active, i."stockMilli"
      FROM nexus_recipe_lines r
      JOIN nexus_catalog_items i ON i.id = r."stockItemId" AND i."businessId" = ${bid}
     WHERE r."menuItemId" = ${id} AND r."businessId" = ${bid}
     ORDER BY i.name, i.id`;
  return rows.map((r) => ({
    itemId: r.itemId, name: r.name, qty: r.qtyMilli / 1000, trackStock: r.trackStock,
    serialTracked: r.serialTracked, active: r.active, stockQty: r.stockMilli / 1000,
  }));
}

/**
 * Replace the recipe of menu item [id] with [ids]/[qtyMilli] (parallel arrays from parseRecipe).
 * Returns the flag row { notFound, notMenu, badIds }; the writes happen only when all are clean.
 * Only new or changed lines are checked (D-Q1): a kept line stays whatever its ingredient became since,
 * which is safe because a kind never changes and pay skips untracked and serial-tracked ingredients (S74).
 * shortcut: concurrent saves of one recipe can merge, re-read under the lock if multi-owner editing appears.
 */
async function saveRecipe({ bid, id, ids, qtyMilli }) {
  const [row] = await prisma.$queryRaw`
    WITH ${lockBusiness(bid)},
    menu AS (
      SELECT id, kind FROM nexus_catalog_items
       WHERE id = ${id} AND "businessId" = ${bid} AND (SELECT count(*) FROM biz) >= 0
       FOR UPDATE
    ), req AS (
      SELECT t."stockItemId", t."qtyMilli" FROM unnest(${ids}::text[], ${qtyMilli}::int[]) AS t("stockItemId", "qtyMilli")
    ), cur AS (
      SELECT "stockItemId", "qtyMilli" FROM nexus_recipe_lines WHERE "menuItemId" = ${id} AND "businessId" = ${bid}
    ), chg AS (
      SELECT r."stockItemId", r."qtyMilli" FROM req r
       WHERE NOT EXISTS (SELECT 1 FROM cur c WHERE c."stockItemId" = r."stockItemId" AND c."qtyMilli" = r."qtyMilli")
    ), ing AS (
      SELECT i.id, i.kind, i.active, i."trackStock", i."serialTracked" FROM nexus_catalog_items i
       WHERE i."businessId" = ${bid} AND i.id IN (SELECT "stockItemId" FROM chg)
    ), chk AS (
      SELECT NOT EXISTS (SELECT 1 FROM menu) AS "notFound",
             EXISTS (SELECT 1 FROM menu WHERE kind <> 'menu_item') AS "notMenu",
             (SELECT array_agg(c."stockItemId" ORDER BY c."stockItemId") FROM chg c LEFT JOIN ing i ON i.id = c."stockItemId"
               WHERE i.id IS NULL OR i.kind <> 'product' OR NOT i.active OR NOT i."trackStock" OR i."serialTracked"
                  OR c."stockItemId" = ${id}) AS "badIds"
    ), ok AS (
      SELECT 1 AS one FROM chk WHERE NOT "notFound" AND NOT "notMenu" AND "badIds" IS NULL
    ), del AS (
      DELETE FROM nexus_recipe_lines
       WHERE "menuItemId" = ${id} AND "businessId" = ${bid} AND "stockItemId" <> ALL(${ids}::text[]) AND ${OK}
      RETURNING 1
    ), ins AS (
      INSERT INTO nexus_recipe_lines ("businessId", "menuItemId", "stockItemId", "qtyMilli")
      SELECT ${bid}, ${id}, "stockItemId", "qtyMilli" FROM chg WHERE ${OK}
      ON CONFLICT ("menuItemId", "stockItemId") DO UPDATE SET "qtyMilli" = EXCLUDED."qtyMilli"
      RETURNING 1
    )
    SELECT * FROM chk`;
  return row;
}

module.exports = { readRecipe, saveRecipe };
