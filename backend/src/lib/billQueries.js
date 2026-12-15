// The POS bill writes and reads (Phase 17). pay, cancel and claim are each ONE
// statement: lock, check every rule inside the locked rows, then write
// everything or nothing, and return the flags. Every write CTE carries
// "FROM ok" or "WHERE EXISTS (SELECT 1 FROM ok)": Postgres runs a
// data-modifying CTE even when nothing reads it, so a final SELECT can't stop
// one (S28). Lock order is fixed: business, [the open bill], items, serials, customer,
// account (S29, S50). Only Prisma.sql templates; arrays go in through unnest.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');
const { MAX_STOCK_MILLI } = require('./posStock');
const { receiptCtes, RECEIPT_ROW_COLS } = require('./receiptInsert');
const { lockAccount, accountCtes } = require('./loyaltyQueries');
const { APPROVAL_MINUTES } = require('./loyalty');

const MAX_POINTS = 2147483647;
const OK = Prisma.sql`EXISTS (SELECT 1 FROM ok)`;

// The catalogue columns the till caches (also the prices_changed rows).
const CATALOG_COLS = Prisma.sql`id, name, category, barcode, "priceFils", "taxRateBp", "trackStock", "serialTracked", active, kind, "stockMilli", "lowStockMilli", favourite`;

const lockBusiness = (bid) => Prisma.sql`
  biz AS (
    SELECT id, status, "lastBillNo", "taxRateBp", "pricesIncludeTax", "loyaltyEarnPoints", "loyaltyEarnPerJd" FROM nexus_businesses
     WHERE id = ${bid} FOR UPDATE
  )`;

// The lines as rows. serial is null for voided lines (they keep no serial). It goes in as ''
// for "none": Prisma types an array that holds nulls badly and garbles the strings next to them.
function inputCte(lines) {
  return Prisma.sql`
  input AS (
    SELECT t.position, t."itemId", t.name, t."qtyMilli", t."maxQtyMilli", t."unitPriceFils", t."taxRateBp",
           t."lineTotalFils", t.voided, NULLIF(t.serial, '') AS serial, t."itemDiscountFils", t."billDiscountFils"
      FROM unnest(
      ${lines.map((l) => l.position)}::int[], ${lines.map((l) => l.itemId)}::text[],
      ${lines.map((l) => l.name)}::text[], ${lines.map((l) => l.qty * 1000)}::int[],
      ${lines.map((l) => l.maxQty * 1000)}::int[], ${lines.map((l) => l.unitPriceFils)}::int[],
      ${lines.map((l) => l.taxRateBp)}::int[], ${lines.map((l) => l.lineTotalFils)}::int[],
      ${lines.map((l) => l.voided)}::boolean[], ${lines.map((l) => (l.voided ? '' : (l.serial ?? '')))}::text[],
      ${lines.map((l) => l.itemDiscountFils ?? 0)}::int[], ${lines.map((l) => l.billDiscountFils ?? 0)}::int[]
    ) AS t(position, "itemId", name, "qtyMilli", "maxQtyMilli", "unitPriceFils", "taxRateBp", "lineTotalFils", voided, serial,
           "itemDiscountFils", "billDiscountFils")
  )`;
}

// The items, serials and flags that pay and open compute alike, from the locked rows.
// [after] is the CTE the lock order hangs on: biz, or ob in open mode.
// The recipe ingredients of the sold menu items join the same ordered lock (S73): rec in pay uses the same predicate.
const itemCte = (bid, after) => Prisma.sql`
    items AS (
      SELECT i.id, i.name, i.active, i."priceFils", i."taxRateBp", i."trackStock", i."serialTracked", i."stockMilli"
        FROM nexus_catalog_items i
       WHERE i."businessId" = ${bid}
         AND (i.id IN (SELECT "itemId" FROM input)
              OR i.id IN (SELECT r."stockItemId" FROM nexus_recipe_lines r
                           WHERE r."businessId" = ${bid} AND r."menuItemId" IN (SELECT "itemId" FROM input WHERE NOT voided)))
         AND (SELECT count(*) FROM ${Prisma.raw(after)}) >= 0
       ORDER BY i.id FOR UPDATE
    ), ser AS (
      SELECT s.id, s."itemId", s.serial FROM nexus_item_serials s
       WHERE s."businessId" = ${bid} AND s.status = 'in_stock'
         AND (s."itemId", s.serial) IN (SELECT "itemId", serial FROM input WHERE serial IS NOT NULL)
         AND (SELECT count(*) FROM items) >= 0
       ORDER BY s.id FOR UPDATE
    )`;
const INACTIVE_IDS = Prisma.sql`
        (SELECT array_agg(DISTINCT x."itemId") FROM input x LEFT JOIN items i ON i.id = x."itemId"
          WHERE i.id IS NULL OR (NOT x.voided AND NOT i.active)) AS "inactiveIds"`;
const SERIAL_MISSING = Prisma.sql`
        (SELECT array_agg(x.serial) FROM input x
          WHERE NOT x.voided AND x.serial IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM ser s WHERE s."itemId" = x."itemId" AND s.serial = x.serial)) AS "serialMissing"`;
const priceChanged = (business, extra = Prisma.sql`false`) => Prisma.sql`
        (EXISTS (SELECT 1 FROM input x JOIN items i ON i.id = x."itemId"
                  WHERE NOT x.voided
                    AND (i."priceFils" <> x."unitPriceFils"
                         OR COALESCE(i."taxRateBp", (SELECT "taxRateBp" FROM biz)) <> x."taxRateBp"
                         OR i."serialTracked" <> (x.serial IS NOT NULL)))
         OR (SELECT "taxRateBp" <> ${business.taxRateBp}::int OR "pricesIncludeTax" <> ${business.pricesIncludeTax}::boolean
               FROM biz)
         OR ${extra}) AS "priceChanged"`;

/**
 * Pay a bill. Returns the flag row { suspended, notActive, billCap, noCustomer, pointsFull,
 * pointsShort, notOpen, approvalPending, approvalExpired, inactiveIds, priceChanged,
 * serialMissing, outOfRange, recipeTooBig } plus, when written, billRowId, number, billCreatedAt,
 * claimCodeHash, loyaltyEarned and (with a customer) the receipt row columns of RECEIPT_ROW_COLS.
 *
 * Two modes. Phase 17: the lines come in through unnest. Open mode (p.openBillId, Phase 18): the bill was
 * opened and approved; its lines, customer and spent points come from the STORED row (S48), which is locked
 * right after the business, and it is UPDATEd to paid (no second insert, no new number). The earn rule is
 * read from the locked business row, never from a parameter (R4).
 */
function pay(p) {
  const { bid, billId, clientId, staffId, lines, totals, payment, customerSerial, receipt, openBillId } = p;
  const isOpen = openBillId != null;
  const hasCustomer = isOpen || customerSerial != null;
  const points = Math.floor(totals.totalFils / 1000);
  const change = payment.method === 'cash' ? payment.tenderedFils - totals.totalFils : null;
  const earned = Prisma.sql`(SELECT pts FROM earn)`;
  const spent = isOpen ? Prisma.sql`(SELECT "loyaltySpent" FROM ob)` : Prisma.sql`0`;
  const bal = hasCustomer ? Prisma.sql`COALESCE((SELECT balance FROM acct), 0)` : Prisma.sql`0`;
  const obCte = isOpen ? Prisma.sql`
    ob AS (
      SELECT id, status, approval, "approvalUntil", "customerId", "loyaltySpent", "rewardId", "totalFils", "pricesIncludeTax"
        FROM nexus_bills WHERE id = ${openBillId} AND "businessId" = ${bid} AND (SELECT count(*) FROM biz) >= 0
         FOR UPDATE
    ),` : Prisma.empty;
  const input = isOpen ? Prisma.sql`
    input AS (
      SELECT l.position, l."itemId", l.name, l."qtyMilli", l."maxQtyMilli", l."unitPriceFils", l."taxRateBp",
             l."lineTotalFils", l.voided, s.serial
        FROM nexus_bill_lines l LEFT JOIN nexus_item_serials s ON s.id = l."serialId" AND s."businessId" = l."businessId"
       WHERE l."billId" = ${openBillId} AND l."businessId" = ${bid} AND l.kind = 'item'
         AND EXISTS (SELECT 1 FROM ob WHERE status = 'open' AND approval = 'approved')
    )` : inputCte(lines);
  const custWhere = isOpen ? Prisma.sql`id = (SELECT "customerId" FROM ob)` : Prisma.sql`"serialNumber" = ${customerSerial}`;
  const acctCte = hasCustomer ? Prisma.sql`, ${lockAccount(bid, Prisma.sql`(SELECT id FROM cust)`, 'cust')}` : Prisma.empty;
  const openFlags = isOpen ? Prisma.sql`
        NOT EXISTS (SELECT 1 FROM ob WHERE status = 'open' AND approval IN ('pending', 'approved')) AS "notOpen",
        EXISTS (SELECT 1 FROM ob WHERE status = 'open' AND approval = 'pending' AND "approvalUntil" >= NOW()) AS "approvalPending",
        EXISTS (SELECT 1 FROM ob WHERE status = 'open' AND approval = 'pending' AND "approvalUntil" < NOW()) AS "approvalExpired",
        (${spent} > 0 AND ${bal} < ${spent}) AS "pointsShort",`
    : Prisma.sql`
        false AS "notOpen", false AS "approvalPending", false AS "approvalExpired", false AS "pointsShort",`;
  // The stored bill was priced at open: its total and its tax mode must still be what pay re-priced.
  const storedChanged = isOpen ? Prisma.sql`EXISTS (SELECT 1 FROM ob WHERE "totalFils" <> ${totals.totalFils}::int
                  OR "pricesIncludeTax" <> (SELECT "pricesIncludeTax" FROM biz))` : Prisma.sql`false`;
  const nbCte = isOpen ? Prisma.empty : Prisma.sql`
    nb AS (
      UPDATE nexus_businesses b SET "lastBillNo" = b."lastBillNo" + 1
        FROM ok WHERE b.id = ${bid}
      RETURNING b."lastBillNo" AS number
    ),`;
  const customerCtes = hasCustomer ? Prisma.sql`${receiptCtes({ match: Prisma.sql`id = (SELECT id FROM cust)`, gate: OK, ...receipt })},
    ${accountCtes({ bid, earned, spent, billExpr: Prisma.sql`${isOpen ? openBillId : billId}`,
    rewardExpr: isOpen ? Prisma.sql`(SELECT "rewardId" FROM ob)` : Prisma.sql`NULL`, gate: OK })},` : Prisma.empty;
  const billCte = isOpen ? Prisma.sql`
    bill AS (
      UPDATE nexus_bills b SET status = 'paid', "paymentMethod" = ${payment.method}, "tenderedFils" = ${payment.tenderedFils ?? null}::int,
             "changeFils" = ${change}::int, "receiptId" = (SELECT id FROM r), "emailCopy" = ${p.emailCopy}::boolean,
             "loyaltyEarned" = (${earned})::int
       WHERE b.id = ${openBillId} AND b."businessId" = ${bid} AND b.status = 'open' AND b.approval = 'approved' AND ${OK}
      RETURNING b.*
    ),` : Prisma.sql`
    bill AS (
      INSERT INTO nexus_bills (id, "businessId", "clientId", number, "staffId", status, "customerId", "receiptId",
                               "pricesIncludeTax", "subtotalFils", "taxFils", "discountFils", "saleDiscountFils", "totalFils",
                               "paymentMethod", "tenderedFils", "changeFils", "claimCodeHash", "emailCopy", "loyaltyEarned")
      SELECT ${billId}, ${bid}, ${clientId}, nb.number, ${staffId}, 'paid',
             ${hasCustomer ? Prisma.sql`(SELECT id FROM u)` : Prisma.sql`NULL`},
             ${hasCustomer ? Prisma.sql`(SELECT id FROM r)` : Prisma.sql`NULL`},
             ${p.business.pricesIncludeTax}::boolean, ${totals.subtotalFils}::int, ${totals.taxFils}::int, 0, ${totals.saleDiscountFils}::int,
             ${totals.totalFils}::int, ${payment.method}, ${payment.tenderedFils ?? null}::int, ${change}::int,
             CASE WHEN ${!hasCustomer}::boolean AND (SELECT status FROM biz) = 'active' THEN ${p.claimHash ?? null}::text END,
             ${p.emailCopy}::boolean, (${earned})::int
        FROM nb WHERE ${OK}
      RETURNING *
    ),
    ln AS (
      INSERT INTO nexus_bill_lines ("businessId", "billId", position, kind, "itemId", name, "qtyMilli", "maxQtyMilli",
                                    "unitPriceFils", "taxRateBp", "lineTotalFils", "serialId", voided, "itemDiscountFils", "billDiscountFils")
      SELECT ${bid}, ${billId}, x.position, 'item', x."itemId", x.name, x."qtyMilli", x."maxQtyMilli",
             x."unitPriceFils", x."taxRateBp", x."lineTotalFils", s.id, x.voided, x."itemDiscountFils", x."billDiscountFils"
        FROM input x JOIN bill ON true
        LEFT JOIN ser s ON s."itemId" = x."itemId" AND s.serial = x.serial AND NOT x.voided
       WHERE ${OK}
    ),`;
  const customerCols = hasCustomer ? Prisma.sql`, ${RECEIPT_ROW_COLS}, (SELECT balance FROM acc) AS "storeBalance", (${spent})::int AS "loyaltySpent"` : Prisma.empty;
  const customerJoin = hasCustomer ? Prisma.sql`LEFT JOIN u ON true LEFT JOIN r ON r."userId" = u.id` : Prisma.empty;
  const movedBill = isOpen ? openBillId : billId;
  return prisma.$queryRaw`
    WITH ${lockBusiness(bid)},
    ${obCte}
    ${input},
    ${itemCte(bid, isOpen ? 'ob' : 'biz')}, cust AS (
      SELECT id, "loyaltyPoints" FROM nexus_users
       WHERE ${hasCustomer}::boolean AND ${custWhere}
         AND (SELECT count(*) FROM ser) >= 0
       FOR UPDATE
    )${acctCte}, earn AS (
      SELECT (${totals.totalFils}::bigint / ("loyaltyEarnPerJd"::bigint * 1000)) * "loyaltyEarnPoints" AS pts FROM biz
    ), rec AS (
      SELECT r."menuItemId", r."stockItemId", r."qtyMilli" FROM nexus_recipe_lines r
       WHERE r."businessId" = ${bid} AND r."menuItemId" IN (SELECT "itemId" FROM input WHERE NOT voided)
    ), used AS (
      SELECT x."itemId" AS id, x."qtyMilli"::bigint AS q FROM input x WHERE NOT x.voided
      UNION ALL
      SELECT r."stockItemId", x."qtyMilli"::bigint * r."qtyMilli" / 1000
        FROM input x JOIN rec r ON r."menuItemId" = x."itemId" JOIN items i ON i.id = r."stockItemId"
       WHERE NOT x.voided AND NOT i."serialTracked"
    ), stockd AS (
      SELECT i.id, i."stockMilli", sum(u.q) AS d
        FROM items i JOIN used u ON u.id = i.id
       WHERE i."trackStock"
       GROUP BY i.id, i."stockMilli"
    ), chk AS (
      SELECT
        (SELECT status = 'suspended' FROM biz) AS suspended,
        ${hasCustomer}::boolean AND (SELECT status <> 'active' FROM biz) AS "notActive",
        (SELECT status = 'pending' AND "lastBillNo" >= ${p.billCap}::int FROM biz) AS "billCap",
        ${hasCustomer}::boolean AND NOT EXISTS (SELECT 1 FROM cust) AS "noCustomer",
        ${openFlags}
        (EXISTS (SELECT 1 FROM cust WHERE "loyaltyPoints"::bigint + ${points}::bigint > ${MAX_POINTS}::bigint)
         OR (${hasCustomer}::boolean AND ${bal}::bigint - ${spent} + ${earned} > ${MAX_POINTS}::bigint)) AS "pointsFull",
        ${INACTIVE_IDS},
        ${priceChanged(p.business, storedChanged)},
        ${SERIAL_MISSING},
        EXISTS (SELECT 1 FROM stockd WHERE abs("stockMilli"::bigint - d) > ${MAX_STOCK_MILLI}::bigint) AS "outOfRange",
        (SELECT count(DISTINCT "stockItemId") FROM rec) > ${p.recipeCap}::int AS "recipeTooBig"
    ), ok AS (
      SELECT 1 AS one FROM chk
       WHERE NOT suspended AND NOT "notActive" AND NOT "billCap" AND NOT "noCustomer" AND NOT "pointsFull"
         AND NOT "notOpen" AND NOT "approvalPending" AND NOT "approvalExpired" AND NOT "pointsShort"
         AND "inactiveIds" IS NULL AND NOT "priceChanged" AND "serialMissing" IS NULL AND NOT "outOfRange"
         AND NOT "recipeTooBig"
    ), ${nbCte}
    ${customerCtes}
    ${billCte}
    mv AS (
      INSERT INTO nexus_stock_movements ("businessId", "itemId", kind, "qtyMilli", "serialId", "staffId", "billId")
      SELECT ${bid}, x."itemId", 'sale', -x."qtyMilli", s.id, ${staffId}, ${movedBill}
        FROM input x JOIN items i ON i.id = x."itemId" JOIN bill ON true
        LEFT JOIN ser s ON s."itemId" = x."itemId" AND s.serial = x.serial
       WHERE NOT x.voided AND i."trackStock" AND ${OK}
    ), rmv AS (
      INSERT INTO nexus_stock_movements ("businessId", "itemId", kind, "qtyMilli", "staffId", "billId")
      SELECT ${bid}, r."stockItemId", 'recipe_use', (-sum(x."qtyMilli"::bigint * r."qtyMilli" / 1000))::int, ${staffId}, ${movedBill}
        FROM input x JOIN rec r ON r."menuItemId" = x."itemId" JOIN items i ON i.id = r."stockItemId" JOIN bill ON true
       WHERE NOT x.voided AND i."trackStock" AND NOT i."serialTracked" AND ${OK}
       GROUP BY r."stockItemId"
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
    SELECT chk.*, b.id AS "billRowId", b.number, b."createdAt" AS "billCreatedAt", b."claimCodeHash", b."loyaltyEarned"${customerCols}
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

/**
 * Open a bill that waits for the customer to approve a points reward (Phase 18). Writes the bill (status
 * 'open', approval 'pending', 5 minutes), its lines and the negative credit line; no stock, serial, points
 * or receipt. Lock order: business, items, serials, customer, reward (FOR SHARE), account (S50).
 * The business row is locked in a statement of its own first: a READ COMMITTED statement keeps the snapshot
 * it started with, so only after that lock can requestPending (S56) see a parallel open that just committed.
 * Returns the flag row plus billRowId, number, billCreatedAt, approvalUntil, customerId (the LOCKED
 * customer, S55), customerFirstName and balance.
 */
async function open(p) {
  const { bid, billId, clientId, staffId, lines, totals, customerSerial, reward } = p;
  const credit = totals.discountFils;
  const [, rows] = await prisma.$transaction([
    prisma.$executeRaw`SELECT 1 FROM nexus_businesses WHERE id = ${bid} FOR UPDATE`,
    prisma.$queryRaw`
    WITH ${lockBusiness(bid)},
    ${inputCte(lines)},
    ${itemCte(bid, 'biz')}, cust AS (
      SELECT id, "firstName" FROM nexus_users
       WHERE "serialNumber" = ${customerSerial} AND (SELECT count(*) FROM ser) >= 0
       FOR UPDATE
    ), rw AS (
      SELECT id, kind, "pointsCost", "valueFils", "itemId", active FROM nexus_rewards
       WHERE id = ${reward.id} AND "businessId" = ${bid} AND (SELECT count(*) FROM cust) >= 0
       FOR SHARE
    ), ${lockAccount(bid, Prisma.sql`(SELECT id FROM cust)`, 'rw')}, chk AS (
      SELECT
        (SELECT status = 'suspended' FROM biz) AS suspended,
        (SELECT status <> 'active' FROM biz) AS "notActive",
        (SELECT status = 'pending' AND "lastBillNo" >= ${p.billCap}::int FROM biz) AS "billCap",
        NOT EXISTS (SELECT 1 FROM cust) AS "noCustomer",
        ${INACTIVE_IDS},
        ${priceChanged(p.business)},
        ${SERIAL_MISSING},
        NOT EXISTS (SELECT 1 FROM rw WHERE active) AS "rewardGone",
        EXISTS (SELECT 1 FROM rw WHERE "pointsCost" <> ${reward.pointsCost}::int
                  OR "valueFils" IS DISTINCT FROM ${reward.valueFils ?? null}::int
                  OR "itemId" IS DISTINCT FROM ${reward.itemId ?? null}::text) AS "rewardChanged",
        EXISTS (SELECT 1 FROM rw WHERE kind = 'item' AND NOT EXISTS (
                  SELECT 1 FROM input x WHERE x."itemId" = rw."itemId" AND NOT x.voided AND x."qtyMilli" >= 1000)) AS "rewardItemMissing",
        COALESCE((SELECT COALESCE((SELECT balance FROM acct), 0) < "pointsCost" FROM rw), false) AS "pointsShort",
        EXISTS (SELECT 1 FROM nexus_bills b WHERE b."businessId" = ${bid} AND b."customerId" = (SELECT id FROM cust)
                  AND b.status = 'open' AND b.approval = 'pending' AND b."approvalUntil" > NOW()) AS "requestPending"
    ), ok AS (
      SELECT 1 AS one FROM chk
       WHERE NOT suspended AND NOT "notActive" AND NOT "billCap" AND NOT "noCustomer" AND "inactiveIds" IS NULL
         AND NOT "priceChanged" AND "serialMissing" IS NULL AND NOT "rewardGone" AND NOT "rewardChanged"
         AND NOT "rewardItemMissing" AND NOT "pointsShort" AND NOT "requestPending"
    ), nb AS (
      UPDATE nexus_businesses b SET "lastBillNo" = b."lastBillNo" + 1
        FROM ok WHERE b.id = ${bid}
      RETURNING b."lastBillNo" AS number, b."pricesIncludeTax" AS incl
    ), bill AS (
      INSERT INTO nexus_bills (id, "businessId", "clientId", number, "staffId", status, "customerId", "pricesIncludeTax",
                               "subtotalFils", "taxFils", "discountFils", "saleDiscountFils", "totalFils", "rewardId", "loyaltySpent",
                               approval, "approvalUntil")
      SELECT ${billId}, ${bid}, ${clientId}, nb.number, ${staffId}, 'open', (SELECT id FROM cust), nb.incl,
             ${totals.subtotalFils}::int, ${totals.taxFils}::int, ${credit}::int, ${totals.saleDiscountFils}::int, ${totals.totalFils}::int,
             rw.id, rw."pointsCost", 'pending', NOW() + make_interval(mins => ${APPROVAL_MINUTES}::int)
        FROM nb JOIN rw ON true WHERE ${OK}
      RETURNING *
    ), ln AS (
      INSERT INTO nexus_bill_lines ("businessId", "billId", position, kind, "itemId", name, "qtyMilli", "maxQtyMilli",
                                    "unitPriceFils", "taxRateBp", "lineTotalFils", "serialId", voided, "itemDiscountFils", "billDiscountFils")
      SELECT ${bid}, ${billId}, x.position, 'item', x."itemId", x.name, x."qtyMilli", x."maxQtyMilli",
             x."unitPriceFils", x."taxRateBp", x."lineTotalFils", s.id, x.voided, x."itemDiscountFils", x."billDiscountFils"
        FROM input x JOIN bill ON true
        LEFT JOIN ser s ON s."itemId" = x."itemId" AND s.serial = x.serial AND NOT x.voided
       WHERE ${OK}
    ), cl AS (
      INSERT INTO nexus_bill_lines ("businessId", "billId", position, kind, name, "qtyMilli", "maxQtyMilli",
                                    "unitPriceFils", "taxRateBp", "lineTotalFils", voided)
      SELECT ${bid}, ${billId}, ${lines.length}::int, 'credit', 'Points reward', 1000, 1000, -${credit}::int, 0, -${credit}::int, false
        FROM bill WHERE ${OK}
    )
    SELECT chk.*, b.id AS "billRowId", b.number, b."createdAt" AS "billCreatedAt", b."approvalUntil",
           (SELECT id FROM cust) AS "customerId", (SELECT "firstName" FROM cust) AS "customerFirstName",
           (SELECT balance FROM acct) AS balance
      FROM chk LEFT JOIN bill b ON true`,
  ]);
  return rows;
}

/**
 * Cancel a bill that is still open: ONE conditional UPDATE (S49), lines voided, totals/customer/reward
 * kept (a record of what was offered). staffId limits it to one cashier's bills. Returns the id or null.
 */
async function cancelOpen({ bid, id, staffId = null }) {
  const rows = await prisma.$queryRaw`
    WITH b AS (
      UPDATE nexus_bills SET status = 'cancelled'
       WHERE id = ${id} AND "businessId" = ${bid} AND status = 'open' AND (${staffId}::text IS NULL OR "staffId" = ${staffId})
      RETURNING id
    ), l AS (
      UPDATE nexus_bill_lines SET voided = true, "serialId" = NULL
       WHERE "billId" IN (SELECT id FROM b) AND "businessId" = ${bid}
    )
    SELECT id FROM b`;
  return rows[0]?.id ?? null;
}

/** The first read of POST /bills: an existing bill with this clientId, the items, the customer's first name. */
function readForPay({ bid, clientId, itemIds, customerSerial, rewardId = null }) {
  return prisma.$queryRaw`
    SELECT
      (SELECT b.id FROM nexus_bills b WHERE b."businessId" = ${bid} AND b."clientId" = ${clientId}) AS "existingId",
      (SELECT b."staffId" FROM nexus_bills b WHERE b."businessId" = ${bid} AND b."clientId" = ${clientId}) AS "existingStaffId",
      (SELECT coalesce(json_agg(t), '[]'::json) FROM (
         SELECT ${CATALOG_COLS} FROM nexus_catalog_items WHERE "businessId" = ${bid} AND id = ANY(${itemIds}::text[])
       ) t) AS items,
      ${customerSerial
        ? Prisma.sql`EXISTS (SELECT 1 FROM nexus_users u WHERE u."serialNumber" = ${customerSerial})`
        : Prisma.sql`false`} AS "customerFound",
      (SELECT row_to_json(r) FROM (
         SELECT id, kind, "pointsCost", "valueFils", "itemId", active FROM nexus_rewards
          WHERE id = ${rewardId}::text AND "businessId" = ${bid}) r) AS reward`;
}

/** The catalogue rows for [ids] in this business (the prices_changed reply). */
function catalogRows(bid, ids) {
  return prisma.$queryRaw`
    SELECT ${CATALOG_COLS} FROM nexus_catalog_items WHERE "businessId" = ${bid} AND id = ANY(${ids}::text[]) ORDER BY name, id`;
}

const BILL_SELECT = Prisma.sql`
  SELECT b.id, b."businessId", b.number, b."createdAt", b.status, b."staffId", b."customerId", b."receiptId", b."claimedAt",
         b."claimCodeHash", b."pricesIncludeTax", b."subtotalFils", b."taxFils", b."discountFils", b."saleDiscountFils", b."totalFils",
         b."paymentMethod", b."tenderedFils", b."changeFils", b."rewardId", b."loyaltySpent", b."loyaltyEarned", b."refundedFils",
         b.approval, b."approvalUntil", rw.kind AS "rewardKind", rw."pointsCost" AS "rewardCost", rw."valueFils" AS "rewardValueFils",
         ri.name AS "rewardItemName",
         st."firstName" || ' ' || st."lastName" AS "staffName", cu."firstName" AS "customerFirstName",
         rc."pointsEarned", biz.status AS "businessStatus",
         (SELECT coalesce(json_agg(json_build_object(
                  'position', l.position, 'kind', l.kind, 'itemId', l."itemId", 'name', l.name, 'qtyMilli', l."qtyMilli", 'maxQtyMilli', l."maxQtyMilli",
                  'unitPriceFils', l."unitPriceFils", 'taxRateBp', l."taxRateBp", 'lineTotalFils', l."lineTotalFils",
                  'serial', s.serial, 'voided', l.voided, 'refundedQtyMilli', l."refundedQtyMilli",
                  'itemDiscountFils', l."itemDiscountFils", 'billDiscountFils', l."billDiscountFils") ORDER BY l.position), '[]'::json)
            FROM nexus_bill_lines l LEFT JOIN nexus_item_serials s ON s.id = l."serialId" AND s."businessId" = l."businessId"
           WHERE l."billId" = b.id AND l."businessId" = b."businessId") AS lines,
         (SELECT coalesce(json_agg(json_build_object(
                  'id', rf.id, 'createdAt', rf."createdAt", 'amountFils', rf."amountFils", 'staffName', rs."firstName" || ' ' || rs."lastName",
                  'loyaltyDelta', rf."loyaltyDelta", 'reason', rf.reason,
                  'lines', (SELECT coalesce(json_agg(json_build_object('position', rl.position, 'name', bl.name, 'qtyMilli', rl."qtyMilli") ORDER BY rl.position), '[]'::json)
                              FROM nexus_bill_refund_lines rl JOIN nexus_bill_lines bl ON bl."billId" = rl."billId" AND bl.position = rl.position
                             WHERE rl."refundId" = rf.id)) ORDER BY rf."createdAt", rf.id), '[]'::json)
            FROM nexus_bill_refunds rf JOIN nexus_business_staff rs ON rs.id = rf."staffId" AND rs."businessId" = rf."businessId"
           WHERE rf."billId" = b.id AND rf."businessId" = b."businessId") AS refunds
    FROM nexus_bills b
    JOIN nexus_business_staff st ON st.id = b."staffId" AND st."businessId" = b."businessId"
    JOIN nexus_businesses biz ON biz.id = b."businessId"
    LEFT JOIN nexus_users cu ON cu.id = b."customerId"
    LEFT JOIN nexus_rewards rw ON rw.id = b."rewardId" AND rw."businessId" = b."businessId"
    LEFT JOIN nexus_catalog_items ri ON ri.id = rw."itemId" AND ri."businessId" = rw."businessId"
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
function listBills({ bid, staffId, cursor, limit, number = null, from = null, to = null }) {
  const after = cursor ? Prisma.sql` AND (b."createdAt", b.id) < (${cursor.t}::timestamptz, ${cursor.id})` : Prisma.empty;
  // Bound parameters only (S139); number is a checked digit string, from/to are Dates.
  const found = Prisma.sql`${number === null ? Prisma.empty : Prisma.sql` AND b.number = ${Number(number)}::int`}${
    from === null ? Prisma.empty : Prisma.sql` AND b."createdAt" >= ${from}::timestamptz AND b."createdAt" < ${to}::timestamptz`}`;
  return prisma.$queryRaw`
    SELECT b.id, b.number, b."createdAt", b."createdAt"::text AS "createdAtRaw", b.status, b."totalFils", b."refundedFils", b."paymentMethod",
           st."firstName" || ' ' || st."lastName" AS "staffName",
           (b."customerId" IS NOT NULL) AS "customerAttached", (b."claimedAt" IS NOT NULL) AS claimed,
           (b."claimCodeHash" IS NOT NULL AND b."customerId" IS NULL AND b."claimedAt" IS NULL) AS claimable,
           b.approval, b."approvalUntil", (b."rewardId" IS NOT NULL) AS reward
      FROM nexus_bills b JOIN nexus_business_staff st ON st.id = b."staffId" AND st."businessId" = b."businessId"
     WHERE b."businessId" = ${bid} AND (${staffId}::text IS NULL OR b."staffId" = ${staffId})${found}${after}
     ORDER BY b."createdAt" DESC, b.id DESC LIMIT ${limit + 1}`;
}

/** The bill a claim code points to, with what the receipt needs. fresh = inside the claim window. */
async function findForClaim(hash, windowDays) {
  const rows = await prisma.$queryRaw`
    SELECT b.id, b.status, b."customerId", b."receiptId", b."claimedAt", b."createdAt", b."totalFils",
           b."pricesIncludeTax", b."taxFils", b."saleDiscountFils",
           (b."createdAt" > NOW() - make_interval(days => ${windowDays}::int)) AS fresh,
           biz.status AS "businessStatus", biz.name AS "storeName", biz.category, biz.specialty, biz."storeId",
           (SELECT coalesce(json_agg(json_build_object('name', l.name, 'qtyMilli', l."qtyMilli",
                    'unitPriceFils', l."unitPriceFils") ORDER BY l.position), '[]'::json)
              FROM nexus_bill_lines l WHERE l."billId" = b.id AND l."businessId" = b."businessId" AND NOT l.voided AND l.kind = 'item') AS lines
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
      SELECT b.id, b."businessId", b."loyaltyEarned" FROM nexus_bills b
       WHERE b."claimCodeHash" = ${hash} AND b.status = 'paid' AND b."receiptId" IS NULL AND b."customerId" IS NULL
         AND b."claimedAt" IS NULL AND b."createdAt" > NOW() - make_interval(days => ${windowDays}::int)
         AND EXISTS (SELECT 1 FROM nexus_businesses z WHERE z.id = b."businessId" AND z.status = 'active')
         FOR UPDATE OF b
    ), cust AS (
      SELECT id, "loyaltyPoints" FROM nexus_users WHERE id = ${userId} AND EXISTS (SELECT 1 FROM bill) FOR UPDATE
    ), ${lockAccount(Prisma.sql`(SELECT "businessId" FROM bill)`, Prisma.sql`${userId}`, 'cust')}, chk AS (
      SELECT EXISTS (SELECT 1 FROM bill) AS found,
             (EXISTS (SELECT 1 FROM cust WHERE "loyaltyPoints"::bigint + ${points}::bigint > ${MAX_POINTS}::bigint)
              OR COALESCE((SELECT balance FROM acct), 0)::bigint + COALESCE((SELECT "loyaltyEarned" FROM bill), 0) > ${MAX_POINTS}::bigint) AS "pointsFull"
    ), ok AS (
      SELECT 1 AS one FROM chk WHERE found AND NOT "pointsFull"
    ), ${receiptCtes({
      match: Prisma.sql`id = ${userId}`, gate: OK, createdAt: Prisma.sql`(SELECT "createdAt" FROM nexus_bills WHERE id = (SELECT id FROM bill))`, ...receipt,
    })}, ${accountCtes({
      bid: Prisma.sql`(SELECT "businessId" FROM bill)`, earned: Prisma.sql`(SELECT "loyaltyEarned" FROM bill)`,
      spent: Prisma.sql`0`, billExpr: Prisma.sql`(SELECT id FROM bill)`, gate: OK,
    })}, upd AS (
      UPDATE nexus_bills b SET "customerId" = u.id, "receiptId" = r.id, "claimedAt" = NOW()
        FROM u, r, bill WHERE b.id = bill.id AND r."userId" = u.id AND ${OK}
      RETURNING b.id
    )
    SELECT chk.*, ${RECEIPT_ROW_COLS}, (SELECT balance FROM acc) AS "storeBalance", (SELECT "loyaltyEarned" FROM bill) AS "loyaltyEarned",
           0 AS "loyaltySpent"
      FROM chk LEFT JOIN u ON true LEFT JOIN r ON r."userId" = u.id`;
}

module.exports = { lockBusiness, MAX_POINTS, pay, open, cancel, cancelOpen, readForPay, catalogRows, loadBill, listBills, findForClaim, claim, CATALOG_COLS };
