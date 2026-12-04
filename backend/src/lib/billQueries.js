// The POS bill writes and reads (Phase 17). pay, cancel and claim are each ONE
// statement: lock, check every rule inside the locked rows, then write
// everything or nothing, and return the flags. Every write CTE carries
// "FROM ok" or "WHERE EXISTS (SELECT 1 FROM ok)": Postgres runs a
// data-modifying CTE even when nothing reads it, so a final SELECT can't stop
// one (S28). Lock order is fixed: business, items, serials, customer (S29).
// Only Prisma.sql templates; arrays go in through unnest.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');
const { MAX_STOCK_MILLI } = require('./posStock');
const { receiptCtes, RECEIPT_ROW_COLS } = require('./receiptInsert');

const MAX_POINTS = 2147483647;
const OK = Prisma.sql`EXISTS (SELECT 1 FROM ok)`;

// The catalogue columns the till caches (also the prices_changed rows).
const CATALOG_COLS = Prisma.sql`id, name, category, barcode, "priceFils", "taxRateBp", "trackStock", "serialTracked", active`;

const lockBusiness = (bid) => Prisma.sql`
  biz AS (
    SELECT id, status, "lastBillNo", "taxRateBp", "pricesIncludeTax" FROM nexus_businesses
     WHERE id = ${bid} FOR UPDATE
  )`;

// The lines as rows. serial is null for voided lines (they keep no serial). It goes in as ''
// for "none": Prisma types an array that holds nulls badly and garbles the strings next to them.
function inputCte(lines) {
  return Prisma.sql`
  input AS (
    SELECT t.position, t."itemId", t.name, t."qtyMilli", t."maxQtyMilli", t."unitPriceFils", t."taxRateBp",
           t."lineTotalFils", t.voided, NULLIF(t.serial, '') AS serial
      FROM unnest(
      ${lines.map((l) => l.position)}::int[], ${lines.map((l) => l.itemId)}::text[],
      ${lines.map((l) => l.name)}::text[], ${lines.map((l) => l.qty * 1000)}::int[],
      ${lines.map((l) => l.maxQty * 1000)}::int[], ${lines.map((l) => l.unitPriceFils)}::int[],
      ${lines.map((l) => l.taxRateBp)}::int[], ${lines.map((l) => l.lineTotalFils)}::int[],
      ${lines.map((l) => l.voided)}::boolean[], ${lines.map((l) => (l.voided ? '' : (l.serial ?? '')))}::text[]
    ) AS t(position, "itemId", name, "qtyMilli", "maxQtyMilli", "unitPriceFils", "taxRateBp", "lineTotalFils", voided, serial)
  )`;
}

/**
 * Pay a bill. Returns the flag row { suspended, notActive, billCap, noCustomer, pointsFull,
 * inactiveIds, priceChanged, serialMissing, outOfRange } plus, when written,
 * billRowId, number, billCreatedAt, claimCodeHash and (with a customer) the receipt
 * row columns of RECEIPT_ROW_COLS.
 */
function pay(p) {
  const { bid, billId, clientId, staffId, lines, totals, payment, customerSerial, receipt } = p;
  const hasCustomer = customerSerial != null;
  const points = Math.floor(totals.totalFils / 1000);
  const change = payment.method === 'cash' ? payment.tenderedFils - totals.totalFils : null;
  const customerCtes = hasCustomer
    ? Prisma.sql`, ${receiptCtes({ match: Prisma.sql`"serialNumber" = ${customerSerial}`, gate: OK, ...receipt })}`
    : Prisma.empty;
  const customerCols = hasCustomer ? Prisma.sql`, ${RECEIPT_ROW_COLS}` : Prisma.empty;
  const customerJoin = hasCustomer ? Prisma.sql`LEFT JOIN u ON true LEFT JOIN r ON r."userId" = u.id` : Prisma.empty;
  return prisma.$queryRaw`
    WITH ${lockBusiness(bid)},
    ${inputCte(lines)},
    items AS (
      SELECT i.id, i.name, i.active, i."priceFils", i."taxRateBp", i."trackStock", i."serialTracked", i."stockMilli"
        FROM nexus_catalog_items i
       WHERE i."businessId" = ${bid} AND i.id IN (SELECT "itemId" FROM input)
         AND (SELECT count(*) FROM biz) >= 0
       ORDER BY i.id FOR UPDATE
    ), ser AS (
      SELECT s.id, s."itemId", s.serial FROM nexus_item_serials s
       WHERE s."businessId" = ${bid} AND s.status = 'in_stock'
         AND (s."itemId", s.serial) IN (SELECT "itemId", serial FROM input WHERE serial IS NOT NULL)
         AND (SELECT count(*) FROM items) >= 0
       ORDER BY s.id FOR UPDATE
    ), cust AS (
      SELECT id, "loyaltyPoints" FROM nexus_users
       WHERE ${hasCustomer}::boolean AND "serialNumber" = ${customerSerial}
         AND (SELECT count(*) FROM ser) >= 0
       FOR UPDATE
    ), stockd AS (
      SELECT i.id, i."stockMilli", sum(x."qtyMilli"::bigint) AS d
        FROM items i JOIN input x ON x."itemId" = i.id
       WHERE i."trackStock" AND NOT x.voided
       GROUP BY i.id, i."stockMilli"
    ), chk AS (
      SELECT
        (SELECT status = 'suspended' FROM biz) AS suspended,
        ${hasCustomer}::boolean AND (SELECT status <> 'active' FROM biz) AS "notActive",
        (SELECT status = 'pending' AND "lastBillNo" >= ${p.billCap}::int FROM biz) AS "billCap",
        ${hasCustomer}::boolean AND NOT EXISTS (SELECT 1 FROM cust) AS "noCustomer",
        EXISTS (SELECT 1 FROM cust WHERE "loyaltyPoints"::bigint + ${points}::bigint > ${MAX_POINTS}::bigint) AS "pointsFull",
        (SELECT array_agg(DISTINCT x."itemId") FROM input x LEFT JOIN items i ON i.id = x."itemId"
          WHERE i.id IS NULL OR (NOT x.voided AND NOT i.active)) AS "inactiveIds",
        (EXISTS (SELECT 1 FROM input x JOIN items i ON i.id = x."itemId"
                  WHERE NOT x.voided
                    AND (i."priceFils" <> x."unitPriceFils"
                         OR COALESCE(i."taxRateBp", (SELECT "taxRateBp" FROM biz)) <> x."taxRateBp"
                         OR i."serialTracked" <> (x.serial IS NOT NULL)))
         OR (SELECT "taxRateBp" <> ${p.business.taxRateBp}::int OR "pricesIncludeTax" <> ${p.business.pricesIncludeTax}::boolean
               FROM biz)) AS "priceChanged",
        (SELECT array_agg(x.serial) FROM input x
          WHERE NOT x.voided AND x.serial IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM ser s WHERE s."itemId" = x."itemId" AND s.serial = x.serial)) AS "serialMissing",
        EXISTS (SELECT 1 FROM stockd WHERE abs("stockMilli"::bigint - d) > ${MAX_STOCK_MILLI}::bigint) AS "outOfRange"
    ), ok AS (
      SELECT 1 AS one FROM chk
       WHERE NOT suspended AND NOT "notActive" AND NOT "billCap" AND NOT "noCustomer" AND NOT "pointsFull"
         AND "inactiveIds" IS NULL AND NOT "priceChanged" AND "serialMissing" IS NULL AND NOT "outOfRange"
    ), nb AS (
      UPDATE nexus_businesses b SET "lastBillNo" = b."lastBillNo" + 1
        FROM ok WHERE b.id = ${bid}
      RETURNING b."lastBillNo" AS number
    )${customerCtes}, bill AS (
      INSERT INTO nexus_bills (id, "businessId", "clientId", number, "staffId", status, "customerId", "receiptId",
                               "pricesIncludeTax", "subtotalFils", "taxFils", "discountFils", "totalFils",
                               "paymentMethod", "tenderedFils", "changeFils", "claimCodeHash", "emailCopy")
      SELECT ${billId}, ${bid}, ${clientId}, nb.number, ${staffId}, 'paid',
             ${hasCustomer ? Prisma.sql`(SELECT id FROM u)` : Prisma.sql`NULL`},
             ${hasCustomer ? Prisma.sql`(SELECT id FROM r)` : Prisma.sql`NULL`},
             ${p.business.pricesIncludeTax}::boolean, ${totals.subtotalFils}::int, ${totals.taxFils}::int, 0,
             ${totals.totalFils}::int, ${payment.method}, ${payment.tenderedFils ?? null}::int, ${change}::int,
             CASE WHEN ${!hasCustomer}::boolean AND (SELECT status FROM biz) = 'active' THEN ${p.claimHash ?? null}::text END,
             ${p.emailCopy}::boolean
        FROM nb WHERE ${OK}
      RETURNING *
    ), ln AS (
      INSERT INTO nexus_bill_lines ("businessId", "billId", position, kind, "itemId", name, "qtyMilli", "maxQtyMilli",
                                    "unitPriceFils", "taxRateBp", "lineTotalFils", "serialId", voided)
      SELECT ${bid}, ${billId}, x.position, 'item', x."itemId", x.name, x."qtyMilli", x."maxQtyMilli",
             x."unitPriceFils", x."taxRateBp", x."lineTotalFils", s.id, x.voided
        FROM input x JOIN bill ON true
        LEFT JOIN ser s ON s."itemId" = x."itemId" AND s.serial = x.serial AND NOT x.voided
       WHERE ${OK}
    ), mv AS (
      INSERT INTO nexus_stock_movements ("businessId", "itemId", kind, "qtyMilli", "serialId", "staffId", "billId")
      SELECT ${bid}, x."itemId", 'sale', -x."qtyMilli", s.id, ${staffId}, ${billId}
        FROM input x JOIN items i ON i.id = x."itemId" JOIN bill ON true
        LEFT JOIN ser s ON s."itemId" = x."itemId" AND s.serial = x.serial
       WHERE NOT x.voided AND i."trackStock" AND ${OK}
    ), up AS (
      UPDATE nexus_catalog_items i SET "stockMilli" = (d."stockMilli" - d.d)::int, "updatedAt" = NOW()
        FROM stockd d JOIN bill ON true WHERE i.id = d.id AND ${OK}
      RETURNING i.id
    ), sold AS (
      UPDATE nexus_item_serials s SET status = 'sold', "updatedAt" = NOW()
        FROM ser JOIN bill ON true
       WHERE s.id = ser.id AND ${OK}
      RETURNING s.id
    )
    SELECT chk.*, b.id AS "billRowId", b.number, b."createdAt" AS "billCreatedAt", b."claimCodeHash"${customerCols}
      FROM chk LEFT JOIN bill b ON true ${customerJoin}`;
}

/**
 * Save a cancelled bill: every line voided, no payment, no customer, no stock,
 * no claim code. Same gates as pay: suspended, the pending-business bill cap.
 */
function cancel(p) {
  const { bid, billId, clientId, staffId, lines } = p;
  return prisma.$queryRaw`
    WITH ${lockBusiness(bid)},
    ${inputCte(lines)},
    chk AS (
      SELECT (SELECT status = 'suspended' FROM biz) AS suspended,
             (SELECT status = 'pending' AND "lastBillNo" >= ${p.billCap}::int FROM biz) AS "billCap"
    ), ok AS (
      SELECT 1 AS one FROM chk WHERE NOT suspended AND NOT "billCap"
    ), nb AS (
      UPDATE nexus_businesses b SET "lastBillNo" = b."lastBillNo" + 1
        FROM ok WHERE b.id = ${bid}
      RETURNING b."lastBillNo" AS number, b."pricesIncludeTax" AS incl
    ), bill AS (
      INSERT INTO nexus_bills (id, "businessId", "clientId", number, "staffId", status, "pricesIncludeTax",
                               "subtotalFils", "taxFils", "discountFils", "totalFils")
      SELECT ${billId}, ${bid}, ${clientId}, nb.number, ${staffId}, 'cancelled', nb.incl, 0, 0, 0, 0
        FROM nb WHERE ${OK}
      RETURNING *
    ), ln AS (
      INSERT INTO nexus_bill_lines ("businessId", "billId", position, kind, "itemId", name, "qtyMilli", "maxQtyMilli",
                                    "unitPriceFils", "taxRateBp", "lineTotalFils", voided)
      SELECT ${bid}, ${billId}, x.position, 'item', x."itemId", x.name, x."qtyMilli", x."maxQtyMilli",
             x."unitPriceFils", x."taxRateBp", x."lineTotalFils", true
        FROM input x JOIN bill ON true WHERE ${OK}
    )
    SELECT chk.*, b.id AS "billRowId", b.number, b."createdAt" AS "billCreatedAt"
      FROM chk LEFT JOIN bill b ON true`;
}

/** The first read of POST /bills: an existing bill with this clientId, the items, the customer's first name. */
function readForPay({ bid, clientId, itemIds, customerSerial }) {
  return prisma.$queryRaw`
    SELECT
      (SELECT b.id FROM nexus_bills b WHERE b."businessId" = ${bid} AND b."clientId" = ${clientId}) AS "existingId",
      (SELECT b."staffId" FROM nexus_bills b WHERE b."businessId" = ${bid} AND b."clientId" = ${clientId}) AS "existingStaffId",
      (SELECT coalesce(json_agg(t), '[]'::json) FROM (
         SELECT ${CATALOG_COLS} FROM nexus_catalog_items WHERE "businessId" = ${bid} AND id = ANY(${itemIds}::text[])
       ) t) AS items,
      ${customerSerial
        ? Prisma.sql`EXISTS (SELECT 1 FROM nexus_users u WHERE u."serialNumber" = ${customerSerial})`
        : Prisma.sql`false`} AS "customerFound"`;
}

/** The catalogue rows for [ids] in this business (the prices_changed reply). */
function catalogRows(bid, ids) {
  return prisma.$queryRaw`
    SELECT ${CATALOG_COLS} FROM nexus_catalog_items WHERE "businessId" = ${bid} AND id = ANY(${ids}::text[]) ORDER BY name, id`;
}

const BILL_SELECT = Prisma.sql`
  SELECT b.id, b."businessId", b.number, b."createdAt", b.status, b."staffId", b."customerId", b."receiptId", b."claimedAt",
         b."claimCodeHash", b."pricesIncludeTax", b."subtotalFils", b."taxFils", b."discountFils", b."totalFils",
         b."paymentMethod", b."tenderedFils", b."changeFils",
         st."firstName" || ' ' || st."lastName" AS "staffName", cu."firstName" AS "customerFirstName",
         rc."pointsEarned", biz.status AS "businessStatus",
         (SELECT coalesce(json_agg(json_build_object(
                  'position', l.position, 'name', l.name, 'qtyMilli', l."qtyMilli", 'maxQtyMilli', l."maxQtyMilli",
                  'unitPriceFils', l."unitPriceFils", 'taxRateBp', l."taxRateBp", 'lineTotalFils', l."lineTotalFils",
                  'serial', s.serial, 'voided', l.voided) ORDER BY l.position), '[]'::json)
            FROM nexus_bill_lines l LEFT JOIN nexus_item_serials s ON s.id = l."serialId" AND s."businessId" = l."businessId"
           WHERE l."billId" = b.id AND l."businessId" = b."businessId") AS lines
    FROM nexus_bills b
    JOIN nexus_business_staff st ON st.id = b."staffId" AND st."businessId" = b."businessId"
    JOIN nexus_businesses biz ON biz.id = b."businessId"
    LEFT JOIN nexus_users cu ON cu.id = b."customerId"
    LEFT JOIN nexus_receipts rc ON rc.id = b."receiptId"`;

/** One bill by id or by clientId, scoped to the business (and to one cashier when staffId is set). */
async function loadBill({ bid, id = null, clientId = null, staffId = null }) {
  const rows = await prisma.$queryRaw`
    ${BILL_SELECT}
    WHERE b."businessId" = ${bid}
      AND (${id}::text IS NULL OR b.id = ${id}) AND (${clientId}::text IS NULL OR b."clientId" = ${clientId})
      AND (${staffId}::text IS NULL OR b."staffId" = ${staffId})`;
  return rows[0] ?? null;
}

/** One keyset page (createdAt, id) DESC. cursor: { t, id } where t is the raw timestamp text. */
function listBills({ bid, staffId, cursor, limit }) {
  const after = cursor ? Prisma.sql` AND (b."createdAt", b.id) < (${cursor.t}::timestamptz, ${cursor.id})` : Prisma.empty;
  return prisma.$queryRaw`
    SELECT b.id, b.number, b."createdAt", b."createdAt"::text AS "createdAtRaw", b.status, b."totalFils", b."paymentMethod",
           st."firstName" || ' ' || st."lastName" AS "staffName",
           (b."customerId" IS NOT NULL) AS "customerAttached", (b."claimedAt" IS NOT NULL) AS claimed,
           (b."claimCodeHash" IS NOT NULL AND b."customerId" IS NULL AND b."claimedAt" IS NULL) AS claimable
      FROM nexus_bills b JOIN nexus_business_staff st ON st.id = b."staffId" AND st."businessId" = b."businessId"
     WHERE b."businessId" = ${bid} AND (${staffId}::text IS NULL OR b."staffId" = ${staffId})${after}
     ORDER BY b."createdAt" DESC, b.id DESC LIMIT ${limit + 1}`;
}

/** The bill a claim code points to, with what the receipt needs. fresh = inside the claim window. */
async function findForClaim(hash, windowDays) {
  const rows = await prisma.$queryRaw`
    SELECT b.id, b.status, b."customerId", b."receiptId", b."claimedAt", b."createdAt", b."totalFils",
           b."pricesIncludeTax", b."taxFils",
           (b."createdAt" > NOW() - make_interval(days => ${windowDays}::int)) AS fresh,
           biz.status AS "businessStatus", biz.name AS "storeName", biz.category, biz.specialty, biz."storeId",
           (SELECT coalesce(json_agg(json_build_object('name', l.name, 'qtyMilli', l."qtyMilli",
                    'unitPriceFils', l."unitPriceFils") ORDER BY l.position), '[]'::json)
              FROM nexus_bill_lines l WHERE l."billId" = b.id AND l."businessId" = b."businessId" AND NOT l.voided) AS lines
      FROM nexus_bills b JOIN nexus_businesses biz ON biz.id = b."businessId"
     WHERE b."claimCodeHash" = ${hash}`;
  return rows[0] ?? null;
}

/**
 * Claim a bill for [userId]. Every rule is in the lock's WHERE (S38), so a
 * parallel claim, a suspension or a cancel between the read and this statement
 * writes nothing. Returns { found, pointsFull } plus the receipt row columns.
 */
function claim({ hash, userId, windowDays, receipt }) {
  const points = Math.floor(receipt.totalAmount);
  return prisma.$queryRaw`
    WITH bill AS (
      SELECT b.id FROM nexus_bills b
       WHERE b."claimCodeHash" = ${hash} AND b.status = 'paid' AND b."receiptId" IS NULL AND b."customerId" IS NULL
         AND b."claimedAt" IS NULL AND b."createdAt" > NOW() - make_interval(days => ${windowDays}::int)
         AND EXISTS (SELECT 1 FROM nexus_businesses z WHERE z.id = b."businessId" AND z.status = 'active')
         FOR UPDATE OF b
    ), cust AS (
      SELECT id, "loyaltyPoints" FROM nexus_users WHERE id = ${userId} AND EXISTS (SELECT 1 FROM bill) FOR UPDATE
    ), chk AS (
      SELECT EXISTS (SELECT 1 FROM bill) AS found,
             EXISTS (SELECT 1 FROM cust WHERE "loyaltyPoints"::bigint + ${points}::bigint > ${MAX_POINTS}::bigint) AS "pointsFull"
    ), ok AS (
      SELECT 1 AS one FROM chk WHERE found AND NOT "pointsFull"
    ), ${receiptCtes({
      match: Prisma.sql`id = ${userId}`, gate: OK, createdAt: Prisma.sql`(SELECT "createdAt" FROM nexus_bills WHERE id = (SELECT id FROM bill))`, ...receipt,
    })}, upd AS (
      UPDATE nexus_bills b SET "customerId" = u.id, "receiptId" = r.id, "claimedAt" = NOW()
        FROM u, r, bill WHERE b.id = bill.id AND r."userId" = u.id AND ${OK}
      RETURNING b.id
    )
    SELECT chk.*, ${RECEIPT_ROW_COLS} FROM chk LEFT JOIN u ON true LEFT JOIN r ON r."userId" = u.id`;
}

module.exports = { pay, cancel, readForPay, catalogRows, loadBill, listBills, findForClaim, claim, CATALOG_COLS };
