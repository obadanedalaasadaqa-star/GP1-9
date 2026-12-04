const express = require('express');
const prisma = require('../lib/prisma');
const authMiddleware = require('../middleware/auth');
const { parseOwnReceipt } = require('../lib/ownReceipt');
const { countText } = require('../lib/textRules');
const { checkBudgetAfterReceipt } = require('../lib/budgetAlerts');
const { RECEIPT_SELECT } = require('./user');
const { KINDS, takeQuota } = require('../lib/aiUsage');
const { CLAIM_WINDOW_DAYS, normalizeClaimCode, hashClaimCode } = require('../lib/claimCode');
const { billToReceipt } = require('../lib/posBill');
const { afterReceipt } = require('../lib/receiptInsert');
const billQueries = require('../lib/billQueries');

// Receipts the user adds himself (Phase 13): never points, never a store.
// Per-user caps on top of the burst limiters, so free accounts can't fill
// the shared DB (A9), counted by the server's clock.
const DEFAULT_OWN_RECEIPT_CAPS = Object.freeze({ perDay: 100, total: 3000, unverifiedTotal: 30 });

// One body for every not-found case (another user's id, a store receipt
// of someone else, a malformed id), so a reply never reveals a receipt (A3).
const GONE = 'This receipt is gone. It may have been deleted on another device.';
const STORE_RECEIPT = "Receipts from Nexus stores can't be changed.";
const SAVE_FAILED = "Couldn't save the receipt. Try again.";
const DELETE_FAILED = "Couldn't delete the receipt. Try again.";

// Budget alert after the reply (as in store.js). No receipt-copy email and no
// receipt:new event for own receipts (A11).
function budgetCheck(userId, receipt) {
  Promise.resolve()
    .then(() => checkBudgetAfterReceipt({
      id: receipt.id, userId, category: receipt.category, createdAt: receipt.createdAt,
    }))
    .catch((err) => console.error('[own-receipts] budget check failed', err.message));
}

// The editable fields, always from this explicit list (A1).
const editable = (p) => ({
  storeName: p.storeName, category: p.category, note: p.note, createdAt: p.createdAt,
  totalAmount: p.totalAmount, items: p.items, lineItems: p.lineItems,
});

// Router factory. No router.use(): GET /api/user/receipts falls through to user.js.
module.exports = function ownReceiptRoutes(limiters, { caps: capOverrides } = {}) {
  const router = express.Router();
  const caps = { ...DEFAULT_OWN_RECEIPT_CAPS, ...(capOverrides ?? {}) };
  const guard = [limiters.ownReceiptsIp, authMiddleware, limiters.ownReceipts];

  // The caller's receipt, or an error reply already sent.
  async function findOwn(req, res) {
    const row = await prisma.receipt.findFirst({
      where: { id: req.params.id, userId: req.userId },
      select: { id: true, source: true, createdAt: true },
    });
    if (!row) { res.status(404).json({ error: GONE }); return null; }
    if (row.source !== 'user') { res.status(403).json({ error: STORE_RECEIPT }); return null; }
    return row;
  }

  const NO_MATCH = "This code doesn't match a receipt.";
  const CLAIMED = 'This receipt has already been claimed.';

  // The refusal for a bill row read by claim code, or null when it can be claimed (S38: checked again on a lost race).
  function claimRefusal(b) {
    if (!b || !b.fresh || b.status !== 'paid') return [404, { error: NO_MATCH }];
    if (b.customerId || b.receiptId || b.claimedAt) return [409, { error: CLAIMED }];
    if (b.businessStatus !== 'active') return [403, { error: "This store can't send receipts to Nexus right now." }];
    return null;
  }

  // POST /api/user/receipts/claim — { code }: claim a printed POS receipt (Phase 17). Both limiters
  // count every request, 404s included. The receipt's date, total, lines and store come from the bill, never the body.
  router.post('/claim', limiters.claimIp, authMiddleware, limiters.claim, async (req, res) => {
    const code = normalizeClaimCode(req.body?.code);
    if (!code) return res.status(400).json({ error: 'Enter the code printed on the receipt.' });
    const hash = hashClaimCode(code);
    try {
      const b = await billQueries.findForClaim(hash, CLAIM_WINDOW_DAYS);
      const no = claimRefusal(b);
      if (no) return res.status(no[0]).json(no[1]);
      const [row] = await billQueries.claim({
        hash, userId: req.userId, windowDays: CLAIM_WINDOW_DAYS,
        receipt: {
          store: { id: b.storeId, name: b.storeName, category: b.category, specialty: b.specialty },
          ...billToReceipt(b, b.lines.map((l) => ({ name: l.name, qty: l.qtyMilli / 1000, unitPriceFils: l.unitPriceFils }))),
        },
      });
      if (!row.found) {
        const again = claimRefusal(await billQueries.findForClaim(hash, CLAIM_WINDOW_DAYS)) ?? [409, { error: CLAIMED }];
        return res.status(again[0]).json(again[1]);
      }
      if (row.pointsFull) {
        return res.status(409).json({ error: "You can't collect any more points.", code: 'points_full' });
      }
      if (!row.userId) return res.status(404).json({ error: NO_MATCH });
      const receipt = afterReceipt(row, { tag: 'claim' });
      res.status(201).json({ receipt, pointsEarned: receipt.pointsEarned, loyaltyPoints: row.customerLoyaltyPoints });
    } catch (err) {
      console.error('[claim] failed', err?.code ?? err?.name);
      if (!res.headersSent) res.status(500).json({ error: 'Internal server error' });
    }
  });

  // POST /api/user/receipts
  router.post('/', ...guard, async (req, res) => {
    const parsed = parseOwnReceipt(req.body, new Date());
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    let receipt;
    try {
      const mine = { userId: req.userId, source: 'user' };
      // shortcut: the total caps are count-then-insert, so parallel POSTs can pass them by a few (bounded by the ownReceipts limiter); make it one conditional INSERT if the cap must be exact.
      const total = await prisma.receipt.count({ where: mine });
      if (!req.emailVerified && total >= caps.unverifiedTotal) {
        return res.status(429).json({
          error: `You've added ${countText(caps.unverifiedTotal, 'receipt')}. Verify your email to add more.`,
          code: 'cap_unverified',
        });
      }
      if (req.emailVerified && total >= caps.total) {
        return res.status(429).json({
          error: `You've added ${countText(caps.total, 'receipt')}, the most Nexus keeps. Delete some old ones to add more.`,
          code: 'cap_total',
        });
      }
      // The day's slot is taken last (after the free checks) and kept even if
      // the receipt is deleted later (A9). UTC day, like the AI caps.
      if (req.emailVerified && await takeQuota(req.userId, KINDS.ownReceipt, caps.perDay) === null) {
        return res.status(429).json({
          error: `You've added ${countText(caps.perDay, 'receipt')} today, the most for one day. Try again tomorrow.`,
          code: 'cap_day',
        });
      }

      receipt = await prisma.receipt.create({
        data: {
          userId: req.userId, source: 'user', pointsEarned: 0, storeId: null, ...editable(parsed),
        },
        select: RECEIPT_SELECT,
      });
    } catch (err) {
      console.error('[own-receipts] create failed', err.message);
      return res.status(500).json({ error: SAVE_FAILED });
    }

    res.status(201).json(receipt);
    budgetCheck(req.userId, receipt);
  });

  // PATCH /api/user/receipts/:id — a full replace of the editable fields. No cap.
  router.patch('/:id', ...guard, async (req, res) => {
    let receipt;
    try {
      const row = await findOwn(req, res);
      if (!row) return;
      const parsed = parseOwnReceipt(req.body, new Date(), { storedCreatedAt: row.createdAt });
      if (parsed.error) return res.status(400).json({ error: parsed.error });

      const where = { id: row.id, userId: req.userId, source: 'user' };
      const { count } = await prisma.receipt.updateMany({ where, data: editable(parsed) });
      if (count === 0) return res.status(404).json({ error: GONE });
      receipt = await prisma.receipt.findFirst({ where, select: RECEIPT_SELECT });
      if (!receipt) return res.status(404).json({ error: GONE });
    } catch (err) {
      console.error('[own-receipts] update failed', err.message);
      return res.status(500).json({ error: SAVE_FAILED });
    }

    res.json(receipt);
    budgetCheck(req.userId, receipt);
  });

  // DELETE /api/user/receipts/:id
  router.delete('/:id', ...guard, async (req, res) => {
    try {
      const row = await findOwn(req, res);
      if (!row) return;
      const { count } = await prisma.receipt.deleteMany({
        where: { id: row.id, userId: req.userId, source: 'user' },
      });
      if (count === 0) return res.status(404).json({ error: GONE });
      res.status(204).end();
    } catch (err) {
      console.error('[own-receipts] delete failed', err.message);
      res.status(500).json({ error: DELETE_FAILED });
    }
  });

  return router;
};

module.exports.DEFAULT_OWN_RECEIPT_CAPS = DEFAULT_OWN_RECEIPT_CAPS;
