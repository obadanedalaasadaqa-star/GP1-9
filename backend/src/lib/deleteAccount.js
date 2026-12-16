const prisma = require('./prisma');

/**
 * Deletes one app account (Extra 4, S159, S160). One batch transaction of five
 * SEPARATE statements, never one CTE: under read committed each statement sees
 * what was committed before it started, so a bill opened a moment earlier is
 * still seen by steps 3 and 4.
 *   0. share-lock the shops where the user has bills: pay and refund lock the business first, so the delete
 *      takes the same order (business, bills, user) and can't deadlock with a till
 *   1. lock the user's bills (pay and refund lock the bill before the customer)
 *   2. lock the user, only while the session version [tv] is still current
 *   3. cancel the user's open bills (same writes as billQueries.cancelOpen)
 *   4. delete the user; the foreign keys cascade or set NULL (see schema.js)
 * Resolves true when the user was deleted, false when the session ended
 * meanwhile (row gone or tokenVersion changed): nothing is written then.
 */
async function deleteAccount(userId, tv) {
  const [, , , , deleted] = await prisma.$transaction([
    prisma.$queryRaw`SELECT id FROM nexus_businesses WHERE id IN
      (SELECT "businessId" FROM nexus_bills WHERE "customerId" = ${userId}) ORDER BY id FOR KEY SHARE`,
    prisma.$queryRaw`SELECT id FROM nexus_bills WHERE "customerId" = ${userId} ORDER BY id FOR UPDATE`,
    prisma.$queryRaw`SELECT id FROM nexus_users WHERE id = ${userId} AND "tokenVersion" = ${tv} FOR UPDATE`,
    prisma.$executeRaw`
      WITH b AS (
        UPDATE nexus_bills SET status = 'cancelled'
         WHERE "customerId" = ${userId} AND status = 'open'
           AND EXISTS (SELECT 1 FROM nexus_users WHERE id = ${userId} AND "tokenVersion" = ${tv})
        RETURNING id
      )
      UPDATE nexus_bill_lines SET voided = true, "serialId" = NULL
       WHERE "billId" IN (SELECT id FROM b)`,
    prisma.$executeRaw`DELETE FROM nexus_users WHERE id = ${userId} AND "tokenVersion" = ${tv}`,
  ]);
  return deleted > 0;
}

module.exports = { deleteAccount };
