const express = require('express');
const { Prisma } = require('@prisma/client');
const prisma = require('../lib/prisma');
const storeAuth = require('../middleware/storeAuth');
const { parseStoreReceipt } = require('../lib/storeReceipt');
const { receiptCtes, RECEIPT_ROW_COLS, afterReceipt } = require('../lib/receiptInsert');

// Router factory: every createApp() gets its own router and limiters.
// Used by the Store Simulator (public/store) with a store key.
module.exports = function storeRoutes(limiters) {
  const router = express.Router();

  // GET /api/store/me — store "login": checks the key, returns the store
  router.get('/me', limiters.storeAuth, storeAuth, (req, res) => {
    res.json(req.store);
  });

  // POST /api/store/receipts — send a receipt to a customer by serial.
  // Store name/category come from nexus_stores, never from the body.
  router.post('/receipts', limiters.storeAuth, storeAuth, limiters.storeReceipts, async (req, res) => {
    const started = Date.now();
    const parsed = parseStoreReceipt(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const { store } = req;
    let row;
    try {
      // One statement (atomic, one DB round trip): add the points to the user
      // with this serial and insert the receipt. No match = nothing written.
      const rows = await prisma.$queryRaw`
        WITH ${receiptCtes({
          match: Prisma.sql`"serialNumber" = ${parsed.serial}`,
          store: { id: store.id, name: store.name, category: store.category, specialty: null },
          totalAmount: parsed.totalAmount, itemStrings: parsed.itemStrings, lineItems: parsed.items,
        })}
        SELECT ${RECEIPT_ROW_COLS} FROM u JOIN r ON r."userId" = u.id`;
      row = rows[0];
    } catch (err) {
      console.error('[store/receipts]', err);
      return res.status(500).json({ error: 'Failed to send receipt.' });
    }
    if (!row) return res.status(404).json({ error: 'No Nexus customer with this serial.' });

    // The receipt is saved: from here on nothing may turn it into an error
    // (a cashier retry would double the points). The live push runs now; the
    // email copy and the budget alert (80% / 100%) are queued behind the reply,
    // so a failure there can't turn the saved receipt into an error.
    const receipt = afterReceipt(row, { emailCopy: parsed.emailCopy, tag: 'store/receipts' });

    // Saved: only the customer's first name goes back to the store.
    res.status(201).json({
      receiptId: receipt.id,
      customerFirstName: row.customerFirstName,
      totalAmount: receipt.totalAmount,
      pointsEarned: receipt.pointsEarned,
      createdAt: receipt.createdAt,
    });
    console.log(`[store/receipts] 201 store=${store.id} in ${Date.now() - started}ms`);
  });

  return router;
};
