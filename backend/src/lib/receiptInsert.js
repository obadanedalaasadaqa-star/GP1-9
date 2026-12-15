// The one receipt writer shared by POST /api/store/receipts, the POS pay
// statement and the claim statement (Phase 17). The callers put receiptCtes()
// inside their own single statement, so the receipt, the points and (for the
// POS) the bill, stock and serials commit together or not at all.
const { Prisma } = require('@prisma/client');
const { emitToUser } = require('./realtime');
const { sendReceiptEmail } = require('./mailer');
const { checkBudgetAfterReceipt } = require('./budgetAlerts');

/**
 * The CTEs `u` (add the points to the matching user) and `r` (insert the
 * receipt), as a fragment to put after WITH or after another CTE and a comma.
 * match: Prisma.sql condition on nexus_users. gate: optional extra condition
 * (e.g. EXISTS (SELECT 1 FROM ok)); it goes into BOTH CTEs because Postgres
 * runs every data-modifying CTE even when nothing reads it (S28).
 */
function receiptCtes({ match, store, totalAmount, itemStrings, lineItems, createdAt = null, gate = Prisma.sql`true` }) {
  const pointsEarned = Math.floor(totalAmount);
  return Prisma.sql`
    u AS (
      UPDATE nexus_users SET "loyaltyPoints" = "loyaltyPoints" + ${pointsEarned}::int, "updatedAt" = NOW()
       WHERE ${match} AND ${gate}
       RETURNING id, "firstName", email, "emailVerified", "loyaltyPoints", language
    ), r AS (
      INSERT INTO nexus_receipts ("userId", "storeId", "storeName", category, "storeSpecialty", "totalAmount",
                                  items, "lineItems", "pointsEarned", "createdAt")
      SELECT u.id, ${store.id}, ${store.name}, ${store.category}, ${store.specialty ?? null}::text,
             ${totalAmount}::float8, ${JSON.stringify(itemStrings)}::jsonb, ${JSON.stringify(lineItems)}::jsonb,
             ${pointsEarned}::int, COALESCE(${createdAt}::timestamptz, NOW())
        FROM u WHERE ${gate}
      RETURNING *
    )`;
}

// The columns of a final SELECT over u and r: FROM u JOIN r ON r."userId" = u.id.
const RECEIPT_ROW_COLS = Prisma.sql`r.*, u."firstName" AS "customerFirstName", u.email AS "customerEmail",
  u."emailVerified" AS "customerEmailVerified", u."loyaltyPoints" AS "customerLoyaltyPoints",
  u.language AS "customerLanguage"`;

/** A row from GET /api/user/receipts plus userId and storeId (the app ignores those two). */
function toReceipt(row) {
  return {
    id: row.id,
    userId: row.userId,
    storeId: row.storeId,
    storeName: row.storeName,
    storeSpecialty: row.storeSpecialty ?? null,
    category: row.category,
    totalAmount: row.totalAmount,
    refundedAmount: row.refundedAmount ?? 0,
    items: row.items,
    lineItems: row.lineItems,
    pointsEarned: row.pointsEarned,
    storePoints: row.storeBalance == null ? null : {
      earned: row.loyaltyEarned, spent: row.loyaltySpent, refunded: 0, balance: row.storeBalance,
    },
    createdAt: row.createdAt,
  };
}

/**
 * Runs once the receipt is saved, before the route replies: the live push now,
 * the email copy and the budget check queued behind the reply. Nothing here may
 * turn a saved receipt into an error. Logs hold ids and error texts only (S40).
 */
function afterReceipt(row, { emailCopy = false, tag }) {
  const receipt = toReceipt(row);
  // Existing store log lines keep err.message (pinned by tests); other tags print the code only.
  const why = (err) => (tag === 'store/receipts' ? err.message : (err?.code ?? err?.name));
  try {
    emitToUser(receipt.userId, 'receipt:new', {
      receipt, pointsEarned: receipt.pointsEarned, loyaltyPoints: row.customerLoyaltyPoints,
    });
  } catch (err) {
    console.error(`[${tag}] live push failed`, why(err));
  }
  if (emailCopy && row.customerEmailVerified) {
    Promise.resolve()
      .then(() => sendReceiptEmail(row.customerEmail, row.customerFirstName, {
        storeName: receipt.storeName,
        items: receipt.items,
        totalAmount: receipt.totalAmount,
        pointsEarned: receipt.pointsEarned,
        createdAt: receipt.createdAt,
      }, row.customerLanguage))
      .catch((err) => console.error(`[${tag}] email copy failed`, why(err)));
  }
  Promise.resolve()
    .then(() => checkBudgetAfterReceipt({
      id: receipt.id, userId: receipt.userId, category: receipt.category, createdAt: receipt.createdAt,
    }))
    .catch((err) => console.error(`[${tag}] budget check failed`, why(err)));
  return receipt;
}

module.exports = { receiptCtes, RECEIPT_ROW_COLS, toReceipt, afterReceipt };
