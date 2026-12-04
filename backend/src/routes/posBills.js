const crypto = require('crypto');
const express = require('express');
const { Prisma } = require('@prisma/client');
const { UUID_RE } = require('../lib/posItems');
const { ready } = require('../middleware/posAuth');
const { parseBill, priceBill, billToReceipt, customerSerial } = require('../lib/posBill');
const { CLAIM_WINDOW_DAYS, claimCodeFor, hashClaimCode } = require('../lib/claimCode');
const { afterReceipt } = require('../lib/receiptInsert');
const billQueries = require('../lib/billQueries');
const prisma = require('../lib/prisma');

const CATALOG_MAX = 50_000;
const DAY_MS = 86_400_000;
const BILL_404 = 'Bill not found.';
const NOT_ACTIVE = "This business can't send receipts to Nexus customers until Nexus approves it.";
const NO_CUSTOMER = 'No Nexus customer with this serial.';
const SERIAL_FORMAT = 'Enter a valid Nexus serial (NXS-XXXXX-XXXXX).';

const PG_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
const isOwner = (req) => req.staff.role === 'owner';

/** The bill object of every reply and of the print page (plan 3.7). Fields are picked one by one (S39). */
function presentBill(r, { owner }) {
  const claimed = r.claimedAt != null;
  const created = new Date(r.createdAt);
  // Claimable only while every rule holds and the code still derives to the stored hash (S37, S-Q9).
  const claimable = r.status === 'paid' && r.businessStatus === 'active' && !r.customerId && !r.receiptId && !claimed
    && Date.now() - created.getTime() < CLAIM_WINDOW_DAYS * DAY_MS && !!r.claimCodeHash
    && hashClaimCode(claimCodeFor(r.id)) === r.claimCodeHash;
  const sent = !!r.receiptId && !claimed;
  return {
    id: r.id,
    number: r.number,
    createdAt: created.toISOString(),
    status: r.status,
    staffName: r.staffName,
    pricesIncludeTax: r.pricesIncludeTax,
    subtotalFils: r.subtotalFils,
    taxFils: r.taxFils,
    discountFils: r.discountFils,
    totalFils: r.totalFils,
    paymentMethod: r.paymentMethod,
    tenderedFils: r.tenderedFils,
    changeFils: r.changeFils,
    customer: sent && r.customerFirstName ? { firstName: r.customerFirstName } : null,
    receiptSent: sent,
    claimed,
    pointsEarned: sent ? (r.pointsEarned ?? null) : null,
    claimCode: claimable ? claimCodeFor(r.id) : null,
    claimUntil: claimable ? new Date(created.getTime() + CLAIM_WINDOW_DAYS * DAY_MS).toISOString() : null,
    lines: r.lines.map((l) => ({
      position: l.position,
      name: l.name,
      qty: l.qtyMilli / 1000,
      ...(owner ? { maxQty: l.maxQtyMilli / 1000 } : {}), // only the owner sees reductions (design answer)
      unitPriceFils: l.unitPriceFils,
      taxRateBp: l.taxRateBp,
      lineTotalFils: l.lineTotalFils,
      serial: l.serial ?? null,
      voided: l.voided,
    })),
  };
}

const catalogItem = (r) => ({
  id: r.id, name: r.name, category: r.category, barcode: r.barcode, priceFils: r.priceFils, taxRateBp: r.taxRateBp,
  trackStock: r.trackStock, serialTracked: r.serialTracked, active: r.active,
});

const encodeBillCursor = (t, id) => Buffer.from(JSON.stringify({ t, id })).toString('base64url');
function decodeBillCursor(c) {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
    // v.t is Postgres's own timestamptz text (microseconds), which Date.parse can't be trusted with.
    if (typeof v?.t === 'string' && typeof v.id === 'string' && UUID_RE.test(v.id) && PG_TIMESTAMP.test(v.t)) {
      return { t: v.t, id: v.id };
    }
  } catch { /* falls through to null */ }
  return null;
}

// Router factory, mounted by posRoutes after posAuth. posCaps: the pending-only caps.
module.exports = function posBillRoutes(limiters, { posCaps, handle, uniqueViolation }) {
  const router = express.Router();

  // GET /api/pos/catalog?since=<iso> — the till's item cache: every active item,
  // or with since the rows changed after it (archived ones too, so the till drops them).
  router.get('/catalog', ready, limiters.posCatalog, handle('catalog', async (req, res) => {
    const { since } = req.query;
    if (since !== undefined && (typeof since !== 'string' || Number.isNaN(Date.parse(since)))) {
      return res.status(400).json({ error: 'Invalid request.' });
    }
    // shortcut: "at" is this server's clock minus 5 s (the DB stamps updatedAt), so a delta overlaps a little; the till upserts by id.
    const at = new Date(Date.now() - 5000).toISOString();
    const where = since === undefined ? Prisma.sql`active` : Prisma.sql`"updatedAt" > ${new Date(since).toISOString()}::timestamptz`;
    const rows = await prisma.$queryRaw`
      SELECT ${billQueries.CATALOG_COLS} FROM nexus_catalog_items
       WHERE "businessId" = ${req.staff.businessId} AND ${where}
       ORDER BY name, id LIMIT ${CATALOG_MAX + 1}`;
    res.json({ items: rows.slice(0, CATALOG_MAX).map(catalogItem), at, ...(rows.length > CATALOG_MAX ? { truncated: true } : {}) });
  }));

  // POST /api/pos/customers/lookup — { code }: raw scan text. POST, so serials stay out of URLs and logs.
  router.post('/customers/lookup', ready, limiters.posCustomer, handle('customers/lookup', async (req, res) => {
    const serial = customerSerial(req.body?.code);
    if (!serial) return res.status(400).json({ error: SERIAL_FORMAT });
    // S36: answered from the business row alone, before any nexus_users query.
    if (req.business.status !== 'active') return res.status(403).json({ error: NOT_ACTIVE, code: 'not_active' });
    const rows = await prisma.$queryRaw`SELECT "firstName" FROM nexus_users WHERE "serialNumber" = ${serial}`;
    if (!rows[0]) return res.status(404).json({ error: NO_CUSTOMER });
    res.json({ customer: { firstName: rows[0].firstName } });
  }));

  // The owner or the bill's own cashier gets the stored bill back (D7); anyone else gets 409 and nothing (S31).
  async function replay(req, res, clientId, cancel) {
    const owner = isOwner(req);
    const rec = await billQueries.loadBill({ bid: req.staff.businessId, clientId });
    if (!rec || (!owner && rec.staffId !== req.staff.id)) {
      return res.status(409).json({ error: 'This bill was already sent from another till. Start a new bill.', code: 'client_id_used' });
    }
    // The same clientId used for the other action (cancel vs pay) is a mistake, not a replay.
    if ((rec.status === 'cancelled') !== cancel) {
      return res.status(409).json({ error: 'This bill was already ' + rec.status + '.', code: 'client_id_used', status: rec.status });
    }
    return res.status(200).json({ bill: presentBill(rec, { owner }), replayed: true });
  }

  // POST /api/pos/bills — pay or cancel a bill (plan 3.3, 3.4).
  router.post('/bills', ready, limiters.posEmailCopy, handle('bills', async (req, res) => {
    const parsed = parseBill(req.body);
    if (parsed.error) {
      return res.status(parsed.status ?? 400).json(parsed.code ? { error: parsed.error, code: parsed.code } : { error: parsed.error });
    }
    const d = parsed.data;
    const bid = req.staff.businessId;
    const biz = req.business;
    // S36: a pending business is refused before any nexus_users query.
    if (d.customerSerial && biz.status !== 'active') return res.status(403).json({ error: NOT_ACTIVE, code: 'not_active' });

    const itemIds = [...new Set(d.lines.map((l) => l.itemId))];
    const [first] = await billQueries.readForPay({ bid, clientId: d.clientId, itemIds, customerSerial: d.customerSerial });
    // A replay is answered before every price, stock, serial and customer check.
    if (first.existingId) return replay(req, res, d.clientId, d.cancel);
    if (d.customerSerial && !first.customerFound) {
      return res.status(404).json({ error: NO_CUSTOMER, code: 'customer_not_found' });
    }

    const items = new Map(first.items.map((i) => [i.id, i]));
    const gone = d.lines.filter((l) => !items.has(l.itemId) || (!l.voided && !items.get(l.itemId).active)).map((l) => l.itemId);
    if (gone.length) {
      return res.status(409).json({ error: 'Some items are not available any more.', code: 'item_unavailable', itemIds: [...new Set(gone)] });
    }
    if (d.lines.some((l) => !l.voided && items.get(l.itemId).serialTracked !== !!l.serial)) {
      return res.status(400).json({ error: 'Check the serial numbers on this bill.' });
    }
    const priced = priceBill(d.lines, items, biz);
    if (priced.error) return res.status(400).json({ error: priced.error });
    const changed = d.lines.filter((l) => !l.voided && l.unitPriceFils !== items.get(l.itemId).priceFils);
    if (changed.length) {
      return res.status(409).json({
        error: 'Prices changed. Check the new total.', code: 'prices_changed',
        items: [...new Set(changed.map((l) => l.itemId))].map((id) => catalogItem(items.get(id))),
      });
    }
    if (d.totalFils !== priced.totalFils) {
      return res.status(409).json({ error: 'The total changed. Check the bill and pay again.', code: 'total_mismatch', totalFils: priced.totalFils });
    }

    const billId = crypto.randomUUID();
    const lines = d.lines.map((l, i) => ({
      position: i, itemId: l.itemId, name: items.get(l.itemId).name, qty: l.qty, maxQty: l.maxQty,
      unitPriceFils: priced.lines[i].unitPriceFils, taxRateBp: priced.lines[i].taxRateBp,
      lineTotalFils: priced.lines[i].lineTotalFils, voided: l.voided, serial: l.serial,
    }));
    const common = { bid, billId, clientId: d.clientId, staffId: req.staff.id, lines, billCap: posCaps.bills };

    let row;
    try {
      if (d.cancel) {
        [row] = await billQueries.cancel(common);
      } else {
        const live = lines.filter((l) => !l.voided);
        [row] = await billQueries.pay({
          ...common,
          business: { taxRateBp: biz.taxRateBp, pricesIncludeTax: biz.pricesIncludeTax },
          totals: priced,
          payment: d.payment,
          customerSerial: d.customerSerial,
          emailCopy: d.emailCopy,
          claimHash: d.customerSerial ? null : hashClaimCode(claimCodeFor(billId)),
          receipt: d.customerSerial ? {
            store: { id: biz.storeId, name: biz.name, category: biz.category, specialty: biz.specialty },
            ...billToReceipt({ totalFils: priced.totalFils, taxFils: priced.taxFils, pricesIncludeTax: biz.pricesIncludeTax }, live),
          } : undefined,
        });
      }
    } catch (err) {
      // Two identical retries at once: the second hits the unique key and is answered as a replay.
      if (uniqueViolation(err) === 'nexus_bills_client_key') return replay(req, res, d.clientId, d.cancel);
      throw err;
    }

    if (row.billRowId == null) {
      // A retry that arrived while the first request still held the business lock sees that bill's
      // stock and serials as already taken; it is a replay, not a refusal.
      if (await billQueries.loadBill({ bid, clientId: d.clientId, staffId: null })) return replay(req, res, d.clientId, d.cancel);
      if (row.suspended) return res.status(403).json({ error: 'This business is suspended.', code: 'suspended' });
      if (row.notActive) return res.status(403).json({ error: NOT_ACTIVE, code: 'not_active' });
      if (row.billCap) {
        return res.status(409).json({ error: 'This business has reached its bill limit. It lifts once Nexus approves the business.', code: 'bill_cap' });
      }
      if (row.noCustomer) return res.status(404).json({ error: NO_CUSTOMER, code: 'customer_not_found' });
      if (row.inactiveIds) {
        return res.status(409).json({ error: 'Some items are not available any more.', code: 'item_unavailable', itemIds: row.inactiveIds });
      }
      if (row.priceChanged) {
        const fresh = await billQueries.catalogRows(bid, itemIds);
        return res.status(409).json({ error: 'Prices changed. Check the new total.', code: 'prices_changed', items: fresh.map(catalogItem) });
      }
      if (row.serialMissing) {
        return res.status(409).json({ error: 'Some serial numbers are not in stock.', code: 'serial_not_in_stock', serials: row.serialMissing });
      }
      if (row.outOfRange) return res.status(409).json({ error: 'Stock must stay between -1,000,000 and 1,000,000.', code: 'stock_range' });
      if (row.pointsFull) return res.status(409).json({ error: "This customer can't collect any more points.", code: 'points_full' });
      return res.status(409).json({ error: 'This bill could not be saved. Try again.', code: 'refused' });
    }

    // Saved. With a customer the live push goes out now; the email copy and the budget check are queued behind the reply.
    if (d.customerSerial) afterReceipt(row, { emailCopy: d.emailCopy, tag: 'pos/bills' });
    const sent = !!d.customerSerial;
    const bill = presentBill({
      id: billId, number: row.number, createdAt: row.billCreatedAt, status: d.cancel ? 'cancelled' : 'paid',
      staffName: `${req.staff.firstName} ${req.staff.lastName}`, customerId: sent ? row.userId : null,
      receiptId: sent ? row.id : null, claimedAt: null, claimCodeHash: row.claimCodeHash,
      pricesIncludeTax: biz.pricesIncludeTax, subtotalFils: d.cancel ? 0 : priced.subtotalFils,
      taxFils: d.cancel ? 0 : priced.taxFils, discountFils: 0, totalFils: d.cancel ? 0 : priced.totalFils,
      paymentMethod: d.payment?.method ?? null, tenderedFils: d.payment?.tenderedFils ?? null,
      changeFils: d.payment?.method === 'cash' ? d.payment.tenderedFils - priced.totalFils : null,
      customerFirstName: sent ? row.customerFirstName : null, pointsEarned: sent ? row.pointsEarned : null,
      businessStatus: biz.status,
      lines: lines.map((l) => ({
        position: l.position, name: l.name, qtyMilli: l.qty * 1000, maxQtyMilli: l.maxQty * 1000,
        unitPriceFils: l.unitPriceFils, taxRateBp: l.taxRateBp, lineTotalFils: l.lineTotalFils,
        serial: l.voided ? null : l.serial, voided: l.voided,
      })),
    }, { owner: isOwner(req) });
    res.status(201).json({ bill });
  }));

  // GET /api/pos/bills?cursor=&limit= — the owner sees every bill, a cashier only their own.
  router.get('/bills', ready, handle('bills/list', async (req, res) => {
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return res.status(400).json({ error: 'Invalid request.' });
    let cursor = null;
    if (req.query.cursor !== undefined) {
      cursor = typeof req.query.cursor === 'string' ? decodeBillCursor(req.query.cursor) : null;
      if (!cursor) return res.status(400).json({ error: 'Invalid request.' });
    }
    const rows = await billQueries.listBills({
      bid: req.staff.businessId, staffId: isOwner(req) ? null : req.staff.id, cursor, limit,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json({
      bills: page.map((r) => ({
        id: r.id, number: r.number, createdAt: new Date(r.createdAt).toISOString(), status: r.status,
        staffName: r.staffName, totalFils: r.totalFils, paymentMethod: r.paymentMethod,
        customerAttached: r.customerAttached, claimed: r.claimed, claimable: r.claimable,
      })),
      nextCursor: rows.length > limit ? encodeBillCursor(last.createdAtRaw, last.id) : null,
    });
  }));

  // GET /api/pos/bills/:id — one body for a bad id, another business's bill and another cashier's bill (S32).
  router.get('/bills/:id', ready, handle('bills/one', async (req, res) => {
    const owner = isOwner(req);
    const rec = UUID_RE.test(req.params.id)
      ? await billQueries.loadBill({ bid: req.staff.businessId, id: req.params.id.toLowerCase(), staffId: owner ? null : req.staff.id })
      : null;
    if (!rec) return res.status(404).json({ error: BILL_404 });
    res.json({ bill: presentBill(rec, { owner }) });
  }));

  return router;
};
