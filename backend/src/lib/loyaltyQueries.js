// Per-business loyalty queries (Phase 18): rewards, the app's cards and requests, the
// customer's decision, and the account fragments shared by pay and claim. Only
// Prisma.sql templates (S8). The pay/claim/open statements stay in billQueries.js.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');

const ITEM_COLS = Prisma.sql`i.name AS "itemName", i."priceFils" AS "itemPriceFils", i.active AS "itemActive"`;
const REWARD_COLS = Prisma.sql`r.id, r.kind, r."pointsCost", r."valueFils", r."itemId", r.active`;
const REWARD_JOIN = Prisma.sql`LEFT JOIN nexus_catalog_items i ON i.id = r."itemId" AND i."businessId" = r."businessId"`;

/**
 * The account lock (S50): the row for [userExpr] at [bid], FOR UPDATE, last in the lock order.
 * [after] is a CTE name that must have run first.
 */
const lockAccount = (bid, userExpr, after) => Prisma.sql`
  acct AS (
    SELECT balance FROM nexus_loyalty_accounts
     WHERE "businessId" = ${bid} AND "userId" = ${userExpr} AND (SELECT count(*) FROM ${Prisma.raw(after)}) >= 0
       FOR UPDATE
  )`;

/**
 * The writes of one paid or claimed bill: ONE account upsert (balance + earned - spent), an 'earn' entry
 * and a 'redeem' entry as separate INSERTs (Postgres can't change one row from two CTEs of a statement).
 * earned, spent: SQL expressions (ints). userExpr: SQL for the user id, from the CTE `u`. billExpr/rewardExpr:
 * SQL for ids. gate: the OK condition (S28). The refusals (pointsShort, pointsFull) are decided in `ok`
 * from `acct`, never here; the balance >= 0 CHECK is only a backstop.
 */
function accountCtes({ bid, earned, spent, billExpr, rewardExpr = Prisma.sql`NULL`, gate }) {
  return Prisma.sql`
    acc AS (
      INSERT INTO nexus_loyalty_accounts ("businessId", "userId", balance)
      SELECT ${bid}, u.id, (${earned})::int FROM u
       WHERE ${gate} AND ((${earned}) > 0 OR (${spent}) > 0)
      ON CONFLICT ("businessId", "userId") DO UPDATE
        SET balance = nexus_loyalty_accounts.balance + EXCLUDED.balance - (${spent}), "updatedAt" = NOW()
      RETURNING "userId", balance
    ), earn_e AS (
      INSERT INTO nexus_loyalty_entries ("businessId", "userId", kind, points, "billId")
      SELECT ${bid}, u.id, 'earn', (${earned})::int, ${billExpr} FROM u WHERE ${gate} AND (${earned}) > 0
    ), redeem_e AS (
      INSERT INTO nexus_loyalty_entries ("businessId", "userId", kind, points, "billId", "rewardId")
      SELECT ${bid}, u.id, 'redeem', -(${spent})::int, ${billExpr}, ${rewardExpr} FROM u WHERE ${gate} AND (${spent}) > 0
    )`;
}

/** Rewards of a business, cheapest first. all = the owner's list (archived too); else what a till may offer. */
const listRewards = (bid, all) => prisma.$queryRaw`
  SELECT ${REWARD_COLS}, ${ITEM_COLS}
    FROM nexus_rewards r ${REWARD_JOIN}
   WHERE r."businessId" = ${bid} AND (${all}::boolean OR (r.active AND (r."itemId" IS NULL OR i.active)))
   ORDER BY r."pointsCost", r.id`;

const getReward = async (bid, id) => (await prisma.$queryRaw`
  SELECT ${REWARD_COLS}, ${ITEM_COLS} FROM nexus_rewards r ${REWARD_JOIN}
   WHERE r."businessId" = ${bid} AND r.id = ${id}`)[0] ?? null;

/** Insert unless the business already has [cap] rewards (S57). null = over the cap. */
async function insertReward(bid, d, cap) {
  const rows = await prisma.$queryRaw`
    WITH r AS (
      INSERT INTO nexus_rewards ("businessId", kind, "pointsCost", "valueFils", "itemId")
      SELECT ${bid}, ${d.kind}, ${d.pointsCost}::int, ${d.valueFils}::int, ${d.itemId}::text
       WHERE (SELECT count(*) FROM nexus_rewards WHERE "businessId" = ${bid}) < ${cap}::int
      RETURNING *
    )
    SELECT ${REWARD_COLS}, ${ITEM_COLS} FROM r ${REWARD_JOIN}`;
  return rows[0] ?? null;
}

async function updateReward(bid, id, d) {
  const sets = [];
  if (d.pointsCost !== undefined) sets.push(Prisma.sql`"pointsCost" = ${d.pointsCost}::int`);
  if (d.valueFils !== undefined) sets.push(Prisma.sql`"valueFils" = ${d.valueFils}::int`);
  if (d.active !== undefined) sets.push(Prisma.sql`active = ${d.active}::boolean`);
  const rows = await prisma.$queryRaw`
    WITH r AS (
      UPDATE nexus_rewards SET ${Prisma.join(sets)}, "updatedAt" = NOW()
       WHERE id = ${id} AND "businessId" = ${bid} RETURNING *
    )
    SELECT ${REWARD_COLS}, ${ITEM_COLS} FROM r ${REWARD_JOIN}`;
  return rows[0] ?? null;
}

// The app's list of cards: one per business where the user has an account, newest activity first.
const listCards = (userId) => prisma.$queryRaw`
  SELECT biz.id AS "businessId", biz.name, biz.specialty, biz.category, (biz.status = 'active') AS active, a.balance AS points,
         (SELECT coalesce(json_agg(json_build_object('id', r.id, 'kind', r.kind, 'pointsCost', r."pointsCost",
                  'valueFils', r."valueFils", 'itemName', i.name) ORDER BY r."pointsCost", r.id), '[]'::json)
            FROM nexus_rewards r ${REWARD_JOIN}
           WHERE r."businessId" = a."businessId" AND r.active AND (r."itemId" IS NULL OR i.active)) AS rewards
    FROM nexus_loyalty_accounts a JOIN nexus_businesses biz ON biz.id = a."businessId"
   WHERE a."userId" = ${userId}
   ORDER BY a."updatedAt" DESC, biz.id LIMIT 200`;

const presentCard = (r) => ({
  businessId: r.businessId, name: r.name, specialty: r.specialty ?? null, category: r.category, active: r.active,
  points: r.points,
  rewards: r.rewards.map((x) => ({ id: x.id, kind: x.kind, pointsCost: x.pointsCost, valueFils: x.valueFils ?? null, itemName: x.itemName ?? null })),
});

// This user's points history at one business (Extra 4, S168): newest 100, four fields only. null when
// the user has no points account there (the route answers 404, like an unknown business).
async function history(userId, businessId) {
  const rows = await prisma.$queryRaw`
    SELECT e.id, e.kind, e.points, e."createdAt"
      FROM nexus_loyalty_accounts a
      LEFT JOIN LATERAL (
        SELECT id, kind, points, "createdAt" FROM nexus_loyalty_entries
         WHERE "userId" = ${userId} AND "businessId" = ${businessId}
         ORDER BY "createdAt" DESC, id DESC LIMIT 100
      ) e ON true
     WHERE a."userId" = ${userId} AND a."businessId" = ${businessId}
     ORDER BY e."createdAt" DESC, e.id DESC`;
  if (rows.length === 0) return null;
  return rows.filter((r) => r.id != null).map((r) => ({ id: r.id, kind: r.kind, points: r.points, createdAt: r.createdAt }));
}

// This user's waiting requests (S55: the columns are picked one by one).
const listRequests = (userId) => prisma.$queryRaw`
  SELECT b.id, biz.name AS "businessName", biz.specialty, r.kind, i.name AS "itemName", b."discountFils" AS "valueFils",
         b."loyaltySpent" AS points, coalesce(a.balance, 0) AS balance, b."totalFils", b."approvalUntil" AS until
    FROM nexus_bills b
    JOIN nexus_businesses biz ON biz.id = b."businessId"
    JOIN nexus_rewards r ON r.id = b."rewardId" AND r."businessId" = b."businessId"
    LEFT JOIN nexus_catalog_items i ON i.id = r."itemId" AND i."businessId" = r."businessId"
    LEFT JOIN nexus_loyalty_accounts a ON a."businessId" = b."businessId" AND a."userId" = b."customerId"
   WHERE b."customerId" = ${userId} AND b.status = 'open' AND b.approval = 'pending' AND b."approvalUntil" > NOW()
   ORDER BY b."createdAt" DESC, b.id LIMIT 20`;

const presentRequest = (r) => ({
  id: r.id, businessName: r.businessName, specialty: r.specialty ?? null, kind: r.kind, itemName: r.itemName ?? null,
  valueFils: r.valueFils, points: r.points, balance: r.balance, totalFils: r.totalFils, until: new Date(r.until).toISOString(),
});

/**
 * Approve or decline, ONE conditional UPDATE with every rule in its WHERE (S49). Decline also cancels the
 * bill and voids its lines (totals kept, like a till cancel). Returns the bill id or null.
 */
async function decide({ id, userId, approve }) {
  const rows = await prisma.$queryRaw`
    WITH b AS (
      UPDATE nexus_bills
         SET approval = ${approve ? 'approved' : 'declined'}, status = ${approve ? 'open' : 'cancelled'}
       WHERE id = ${id} AND "customerId" = ${userId} AND status = 'open' AND approval = 'pending' AND "approvalUntil" > NOW()
      RETURNING id, "businessId"
    ), l AS (
      UPDATE nexus_bill_lines SET voided = true, "serialId" = NULL
       WHERE ${!approve}::boolean AND "billId" IN (SELECT id FROM b) AND "businessId" IN (SELECT "businessId" FROM b)
    )
    SELECT id FROM b`;
  return rows[0]?.id ?? null;
}

/** Why a decision wrote nothing, from a re-read AFTER the update (S49): 'expired', 'closed' or null (no such request). */
async function declineReason(id, userId) {
  const rows = await prisma.$queryRaw`
    SELECT status = 'open' AND approval = 'pending' AS stale FROM nexus_bills WHERE id = ${id} AND "customerId" = ${userId}`;
  if (!rows[0]) return null;
  return rows[0].stale ? 'expired' : 'closed';
}

/**
 * Store points for the app's receipt list (extra 1): one row per receipt whose POS bill earned or spent points,
 * keyed by receiptId. Scoped to the customer at the bill AND the account join (S118); every number is an int (S119).
 * balance is the balance now, not at the time of the sale.
 */
const pointsForReceipts = (userId, ids) => prisma.$queryRaw`
  SELECT b."receiptId", b."loyaltyEarned" AS earned, b."loyaltySpent" AS spent,
         (SELECT COALESCE(sum(f."loyaltyDelta"), 0)::int FROM nexus_bill_refunds f
           WHERE f."billId" = b.id AND f."businessId" = b."businessId") AS refunded,
         COALESCE(a.balance, 0)::int AS balance
    FROM nexus_bills b
    LEFT JOIN nexus_loyalty_accounts a ON a."businessId" = b."businessId" AND a."userId" = b."customerId"
   WHERE b."receiptId" = ANY(${ids}::text[]) AND b."customerId" = ${userId}
     AND (b."loyaltyEarned" > 0 OR b."loyaltySpent" > 0)`;

module.exports = {
  pointsForReceipts,
  lockAccount, accountCtes, listRewards, getReward, insertReward, updateReward, listCards, presentCard,
  listRequests, presentRequest, decide, declineReason, history,
};
