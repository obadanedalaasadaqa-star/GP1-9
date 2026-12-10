// Daily AI caps and token counts per user (table nexus_ai_usage, UTC day).
// Also the daily cap on receipts a user adds himself (own_receipt, Phase 13):
// a slot is taken per create and never given back, so deleting doesn't
// refund the day (security A9).
// prisma is used through the shared object at call time, so tests can spy on it.
const { Prisma } = require('@prisma/client');
const prisma = require('./prisma');

// kind only ever comes from these constants, never from a request.
const KINDS = Object.freeze({
  chat: 'chat', report: 'report', reportEmail: 'report_email', insight: 'insight', receiptScan: 'receipt_scan',
  ownReceipt: 'own_receipt', bizChat: 'biz_chat', bizReport: 'biz_report',
});
// Phase 22: each table has its own kind set (S91), so a business kind can never land in nexus_ai_usage.
const BIZ_KINDS = [KINDS.bizChat, KINDS.bizReport];
// Table and column names come only from these two constants, never from input (S90).
const USERS = { table: Prisma.raw('nexus_ai_usage'), col: Prisma.raw('"userId"'), valid: new Set(Object.values(KINDS).filter((k) => !BIZ_KINDS.includes(k))) };
const BUSINESSES = { table: Prisma.raw('nexus_business_ai_usage'), col: Prisma.raw('"businessId"'), valid: new Set(BIZ_KINDS) };

/**
 * Take one slot of today's cap. Returns the slots left after this one, or
 * null when the cap is already reached. One atomic statement, so two parallel
 * requests can never both take the last slot. A row created earlier by
 * recordTokens (count 0) is counted from 0.
 */
async function take(T, id, kind, cap) {
  if (!T.valid.has(kind)) throw new Error('bad usage kind');
  const rows = await prisma.$queryRaw`
    INSERT INTO ${T.table} (${T.col}, day, kind, count)
    VALUES (${id}, (NOW() AT TIME ZONE 'UTC')::date, ${kind}, 1)
    ON CONFLICT (${T.col}, day, kind)
    DO UPDATE SET count = ${T.table}.count + 1
    WHERE ${T.table}.count < ${cap}::int
    RETURNING count`;
  return rows.length ? cap - Number(rows[0].count) : null;
}

/**
 * Add the tokens of a request ({ input, output } or null) to today's row.
 * An upsert, so a request that crossed UTC midnight still records its tokens
 * without using a slot. Best effort: errors (a bad kind included) are logged,
 * never thrown.
 */
async function record(T, id, kind, usage) {
  try {
    if (!T.valid.has(kind)) throw new Error('bad usage kind');
    const input = Math.max(0, Math.round(usage?.input ?? 0));
    const output = Math.max(0, Math.round(usage?.output ?? 0));
    if (!usage || (input === 0 && output === 0)) return;
    await prisma.$executeRaw`
      INSERT INTO ${T.table} (${T.col}, day, kind, count, "inputTokens", "outputTokens")
      VALUES (${id}, (NOW() AT TIME ZONE 'UTC')::date, ${kind}, 0, ${input}::int, ${output}::int)
      ON CONFLICT (${T.col}, day, kind)
      DO UPDATE SET "inputTokens"  = ${T.table}."inputTokens"  + EXCLUDED."inputTokens",
                    "outputTokens" = ${T.table}."outputTokens" + EXCLUDED."outputTokens"`;
  } catch (err) {
    console.error('[ai/usage]', err.message);
  }
}

module.exports = {
  KINDS,
  takeQuota: (userId, kind, cap) => take(USERS, userId, kind, cap),
  recordTokens: (userId, kind, usage) => record(USERS, userId, kind, usage),
  takeBusinessQuota: (bid, kind, cap) => take(BUSINESSES, bid, kind, cap),
  recordBusinessTokens: (bid, kind, usage) => record(BUSINESSES, bid, kind, usage),
};
