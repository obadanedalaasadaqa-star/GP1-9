const crypto = require('crypto');
const express = require('express');
const { Prisma } = require('@prisma/client');
const { UUID_RE } = require('../lib/posItems');
const { dashboardBounds } = require('../lib/dashboard');
const { ready, ownerOnly } = require('../middleware/posAuth');
const { parseBill, parsePayOpen, priceBill, billToReceipt, customerSerial } = require('../lib/posBill');
const { rewardCredit } = require('../lib/loyalty');
const { presentRequest } = require('../lib/loyaltyQueries');
const { emitToUser } = require('../lib/realtime');
const { CLAIM_WINDOW_DAYS, claimCodeFor, hashClaimCode } = require('../lib/claimCode');
const { afterReceipt } = require('../lib/receiptInsert');
const { parseRefund, refundAmount, pointsBack, nexusPointsBack } = require('../lib/posRefund');
const billQueries = require('../lib/billQueries');
const refundQueries = require('../lib/refundQueries');
const prisma = require('../lib/prisma');

const CATALOG_MAX = 50_000;
const DAY_MS = 86_400_000;
const BILL_404 = 'Bill not found.';
const NOT_ACTIVE = "This business can't send receipts to Nexus customers until Nexus approves it.";
const NO_CUSTOMER = 'No Nexus customer with this serial.';
const SERIAL_FORMAT = 'Enter a valid Nexus serial (NXS-XXXXX-XXXXX).';
const REWARD_404 = 'Reward not found.';
const ITEM_MISSING = 'Add one whole unit of the reward item to the bill first.';
const REFUND_TOO_MUCH = "You can't refund more than was sold.";
const POINTS_SHORT = "This customer doesn't have enough points for this reward.";
// A bill that was paid, even if it was refunded since (a pay retry still gets its bill back).
const PAID = ['paid', 'partly_refunded', 'refunded'];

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
  // pending past its deadline reads 'expired' while the bill is still open (nothing writes it)
  const approval = r.approval === 'pending' && r.status === 'open' && new Date(r.approvalUntil) <= new Date() ? 'expired' : (r.approval ?? null);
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
    saleDiscountFils: r.saleDiscountFils ?? 0,
    totalFils: r.totalFils,
    paymentMethod: r.paymentMethod,
    tenderedFils: r.tenderedFils,
    changeFils: r.changeFils,
    customer: (sent || r.status === 'open') && r.customerFirstName ? { firstName: r.customerFirstName } : null,
    receiptSent: sent,
    claimed,
    pointsEarned: sent ? (r.pointsEarned ?? null) : null,
    claimCode: claimable ? claimCodeFor(r.id) : null,
    claimUntil: claimable ? new Date(created.getTime() + CLAIM_WINDOW_DAYS * DAY_MS).toISOString() : null,
    approval,
    approvalUntil: r.approvalUntil ? new Date(r.approvalUntil).toISOString() : null,
    loyaltyEarned: r.loyaltyEarned ?? 0,
    loyaltySpent: r.loyaltySpent ?? 0,
    refundedFils: r.refundedFils ?? 0,
    reward: r.rewardId ? { kind: r.rewardKind, pointsCost: r.rewardCost, valueFils: r.rewardValueFils ?? null, itemName: r.rewardItemName ?? null } : null,
    lines: r.lines.map((l) => ({
      position: l.position,
      kind: l.kind ?? 'item',
      name: l.name,
      qty: l.qtyMilli / 1000,
      ...(owner ? { maxQty: l.maxQtyMilli / 1000 } : {}), // only the owner sees reductions (design answer)
      unitPriceFils: l.unitPriceFils,
      taxRateBp: l.taxRateBp,
      lineTotalFils: l.lineTotalFils,
      itemDiscountFils: l.itemDiscountFils ?? 0,
      billDiscountFils: l.billDiscountFils ?? 0,
      serial: l.serial ?? null,
      voided: l.voided,
      refundedQty: (l.refundedQtyMilli ?? 0) / 1000,
    })),
    // No staffId, clientId or customerId here (S66).
    refunds: (r.refunds ?? []).map((f) => ({
      id: f.id, createdAt: new Date(f.createdAt).toISOString(), amountFils: f.amountFils, staffName: f.staffName,
      loyaltyDelta: f.loyaltyDelta, reason: f.reason ?? null, lines: f.lines.map((l) => ({ position: l.position, name: l.name, qty: l.qtyMilli / 1000 })),
    })),
  };
}

const catalogItem = (r) => ({
  id: r.id, kind: r.kind, name: r.name, category: r.category, barcode: r.barcode, priceFils: r.priceFils, taxRateBp: r.taxRateBp,
  trackStock: r.trackStock, serialTracked: r.serialTracked, active: r.active,
  stockMilli: r.stockMilli, lowStockQty: r.lowStockMilli == null ? null : r.lowStockMilli / 1000, favourite: r.favourite,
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
    // points = the balance at THIS business only, 0 with no account (S52), never the global total.
    const rows = await prisma.$queryRaw`
      SELECT u."firstName", COALESCE(a.balance, 0) AS points FROM nexus_users u
        LEFT JOIN nexus_loyalty_accounts a ON a."userId" = u.id AND a."businessId" = ${req.staff.businessId}
       WHERE u."serialNumber" = ${serial}`;
    if (!rows[0]) return res.status(404).json({ error: NO_CUSTOMER });
    res.json({ customer: { firstName: rows[0].firstName, points: rows[0].points } });
  }));

  // The owner or the bill's own cashier gets the stored bill back (D7); anyone else gets 409 and nothing (S31).
  // action: 'pay', 'cancel' or 'open'. S47: the stored bill must be the same kind of request (an open bill is
  // never "replayed" as paid); the open action may find its own bill in any status, because it moves on.
  async function replay(req, res, clientId, action) {
    const owner = isOwner(req);
    const rec = await billQueries.loadBill({ bid: req.staff.businessId, clientId });
    if (!rec || (!owner && rec.staffId !== req.staff.id)) {
      return res.status(409).json({ error: 'This bill was already sent from another till. Start a new bill.', code: 'client_id_used' });
    }
    const same = action === 'open' ? !!rec.rewardId : action === 'cancel' ? rec.status === 'cancelled' : PAID.includes(rec.status);
    if (!same) {
      return res.status(409).json({ error: 'This bill was already ' + rec.status + '.', code: 'client_id_used', status: rec.status });
    }
    return res.status(200).json({ bill: presentBill(rec, { owner }), replayed: true });
  }

  // POST /api/pos/bills — pay or cancel a bill (plan 3.3, 3.4).
  router.post('/bills', ready, limiters.posEmailCopy, limiters.posRedeem, handle('bills', async (req, res) => {
    const parsed = parseBill(req.body);
    if (parsed.error) {
      return res.status(parsed.status ?? 400).json(parsed.code ? { error: parsed.error, code: parsed.code } : { error: parsed.error });
    }
    const d = parsed.data;
    const action = d.redeem ? 'open' : d.cancel ? 'cancel' : 'pay';
    const bid = req.staff.businessId;
    const biz = req.business;
    // S36: a pending business is refused before any nexus_users query.
    if (d.customerSerial && biz.status !== 'active') return res.status(403).json({ error: NOT_ACTIVE, code: 'not_active' });

    const itemIds = [...new Set(d.lines.map((l) => l.itemId))];
    const [first] = await billQueries.readForPay({ bid, clientId: d.clientId, itemIds, customerSerial: d.customerSerial, rewardId: d.redeem?.rewardId });
    // A replay is answered before every price, stock, serial and customer check.
    if (first.existingId) return replay(req, res, d.clientId, action);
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
    const reward = d.redeem ? first.reward : null;
    if (d.redeem && !reward?.active) return res.status(404).json({ error: REWARD_404, code: 'reward_not_found' });
    // S53: an item reward needs the item on the bill, at least one whole unit (the statement checks it again under lock).
    if (reward?.kind === 'item' && !d.lines.some((l) => !l.voided && l.itemId === reward.itemId && l.qty >= 1)) {
      return res.status(409).json({ error: ITEM_MISSING, code: 'reward_item_missing' });
    }
    // The price check comes first: a dropped price must read as prices_changed, not as a discount error (S145).
    const changed = d.lines.filter((l) => !l.voided && l.unitPriceFils !== items.get(l.itemId).priceFils);
    if (changed.length) {
      return res.status(409).json({
        error: 'Prices changed. Check the new total.', code: 'prices_changed',
        items: [...new Set(changed.map((l) => l.itemId))].map((id) => catalogItem(items.get(id))),
      });
    }
    let priced = priceBill(d.lines, items, biz, 0, d.billDiscountFils);
    if (priced.code) return res.status(409).json({ error: priced.error, code: priced.code });
    if (priced.error) return res.status(400).json({ error: priced.error });
    // S144: fail closed. A missing limit (NaN) makes the comparison false, so a cashier is refused.
    const limit = Math.floor((priced.subtotalFils * biz.cashierDiscountMaxBp) / 10000);
    if (priced.saleDiscountFils > 0 && !isOwner(req) && !(priced.saleDiscountFils <= limit)) {
      return res.status(403).json({ error: 'This discount is more than you can give.', code: 'discount_limit', maxBp: biz.cashierDiscountMaxBp ?? 0 });
    }
    if (reward) {
      let credit = 0;
      if (reward.kind === 'credit') credit = rewardCredit(reward, null, biz);
      else {
        // An item reward is worth one unit at the line's discounted price (rule 6); the last live line of the item.
        const at = d.lines.findLastIndex((l) => !l.voided && l.itemId === reward.itemId && l.qty >= 1);
        const item = items.get(reward.itemId);
        credit = rewardCredit(reward, { priceFils: Math.floor(priced.lines[at].netFils / d.lines[at].qty), taxRateBp: item.taxRateBp }, biz);
        if (credit < 1) return res.status(409).json({ error: 'This item is already free on this bill.', code: 'reward_no_value' });
      }
      priced = priceBill(d.lines, items, biz, credit, d.billDiscountFils);
      if (priced.code) return res.status(409).json({ error: priced.error, code: priced.code });
      if (priced.error) return res.status(400).json({ error: priced.error });
    }
    if (d.totalFils !== priced.totalFils) {
      return res.status(409).json({ error: 'The total changed. Check the bill and pay again.', code: 'total_mismatch', totalFils: priced.totalFils });
    }

    const billId = crypto.randomUUID();
    const lines = d.lines.map((l, i) => ({
      position: i, itemId: l.itemId, name: items.get(l.itemId).name, qty: l.qty, maxQty: l.maxQty,
      unitPriceFils: priced.lines[i].unitPriceFils, taxRateBp: priced.lines[i].taxRateBp,
      lineTotalFils: priced.lines[i].lineTotalFils, voided: l.voided, serial: l.serial,
      itemDiscountFils: priced.lines[i].itemDiscountFils, billDiscountFils: priced.lines[i].billDiscountFils,
    }));
    const common = { bid, billId, clientId: d.clientId, staffId: req.staff.id, lines, billCap: posCaps.bills, recipeCap: posCaps.recipeIngredientsPerBill };

    let row;
    try {
      if (d.cancel) {
        [row] = await billQueries.cancel(common);
      } else if (reward) {
        [row] = await billQueries.open({
          ...common, business: { taxRateBp: biz.taxRateBp, pricesIncludeTax: biz.pricesIncludeTax },
          totals: priced, customerSerial: d.customerSerial, reward,
        });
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
            ...billToReceipt({ totalFils: priced.totalFils, taxFils: priced.taxFils, saleDiscountFils: priced.saleDiscountFils, pricesIncludeTax: biz.pricesIncludeTax }, live),
          } : undefined,
        });
      }
    } catch (err) {
      // Two identical retries at once: the second hits the unique key and is answered as a replay.
      if (uniqueViolation(err) === 'nexus_bills_client_key') return replay(req, res, d.clientId, action);
      throw err;
    }

    if (row.billRowId == null) {
      // A retry that arrived while the first request still held the business lock sees that bill's
      // stock and serials as already taken; it is a replay, not a refusal.
      if (await billQueries.loadBill({ bid, clientId: d.clientId, staffId: null })) return replay(req, res, d.clientId, action);
      if (row.suspended) return res.status(403).json({ error: 'This business is suspended.', code: 'suspended' });
      if (row.notActive) return res.status(403).json({ error: NOT_ACTIVE, code: 'not_active' });
      if (row.billCap) {
        return res.status(409).json({ error: 'This business has reached its bill limit. It lifts once Nexus approves the business.', code: 'bill_cap' });
      }
      if (row.noCustomer) return res.status(404).json({ error: NO_CUSTOMER, code: 'customer_not_found' });
      if (row.rewardGone) return res.status(404).json({ error: REWARD_404, code: 'reward_not_found' });
      if (row.rewardChanged) return res.status(409).json({ error: 'This reward has changed. Choose it again.', code: 'reward_changed' });
      if (row.rewardItemMissing) return res.status(409).json({ error: ITEM_MISSING, code: 'reward_item_missing' });
      if (row.pointsShort) return res.status(409).json({ error: POINTS_SHORT, code: 'points_short' });
      if (row.requestPending) return res.status(409).json({ error: 'This customer already has a request waiting.', code: 'request_pending' });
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
      if (row.recipeTooBig) return res.status(409).json({ error: 'This bill uses too many different ingredients.', code: 'recipe_too_big' });
      if (row.pointsFull) return res.status(409).json({ error: "This customer can't collect any more points.", code: 'points_full' });
      return res.status(409).json({ error: 'This bill could not be saved. Try again.', code: 'refused' });
    }

    if (reward) {
      // The customer id comes from the locked row of the open statement, never from the earlier read (S55).
      try {
        emitToUser(row.customerId, 'loyalty:request', presentRequest({
          id: billId, businessName: biz.name, specialty: biz.specialty, kind: reward.kind,
          itemName: reward.itemId ? items.get(reward.itemId).name : null, valueFils: priced.discountFils,
          points: reward.pointsCost, balance: row.balance, totalFils: priced.totalFils, until: row.approvalUntil,
        }));
      } catch (err) {
        console.error('[pos/bills] request push failed', err?.code ?? err?.name);
      }
      const saved = await billQueries.loadBill({ bid, id: billId });
      return res.status(201).json({ bill: presentBill(saved, { owner: isOwner(req) }) });
    }

    // Saved. With a customer the live push goes out now; the email copy and the budget check are queued behind the reply.
    if (d.customerSerial) afterReceipt(row, { emailCopy: d.emailCopy, tag: 'pos/bills' });
    const sent = !!d.customerSerial;
    const bill = presentBill({
      id: billId, number: row.number, createdAt: row.billCreatedAt, status: d.cancel ? 'cancelled' : 'paid',
      staffName: `${req.staff.firstName} ${req.staff.lastName}`, customerId: sent ? row.userId : null,
      receiptId: sent ? row.id : null, claimedAt: null, claimCodeHash: row.claimCodeHash,
      pricesIncludeTax: biz.pricesIncludeTax, subtotalFils: d.cancel ? 0 : priced.subtotalFils,
      taxFils: d.cancel ? 0 : priced.taxFils, discountFils: 0, saleDiscountFils: d.cancel ? 0 : priced.saleDiscountFils, totalFils: d.cancel ? 0 : priced.totalFils,
      paymentMethod: d.payment?.method ?? null, tenderedFils: d.payment?.tenderedFils ?? null,
      changeFils: d.payment?.method === 'cash' ? d.payment.tenderedFils - priced.totalFils : null,
      customerFirstName: sent ? row.customerFirstName : null, pointsEarned: sent ? row.pointsEarned : null,
      businessStatus: biz.status, loyaltyEarned: d.cancel ? 0 : row.loyaltyEarned,
      lines: lines.map((l) => ({
        position: l.position, name: l.name, qtyMilli: l.qty * 1000, maxQtyMilli: l.maxQty * 1000,
        unitPriceFils: l.unitPriceFils, taxRateBp: l.taxRateBp, lineTotalFils: l.lineTotalFils,
        serial: l.voided ? null : l.serial, voided: l.voided,
        itemDiscountFils: l.itemDiscountFils, billDiscountFils: l.billDiscountFils,
      })),
    }, { owner: isOwner(req) });
    res.status(201).json({ bill });
  }));

  // The open bill of this business (and cashier), or null: one body for a bad id, another business's bill and
  // another cashier's bill (S32). Only a bill that waited for a customer (it has a reward) belongs to these routes.
  async function ownOpenable(req) {
    if (!UUID_RE.test(req.params.id)) return null;
    const rec = await billQueries.loadBill({
      bid: req.staff.businessId, id: req.params.id.toLowerCase(), staffId: isOwner(req) ? null : req.staff.id,
    });
    return rec?.rewardId ? rec : null;
  }

  // POST /api/pos/bills/:id/pay — pay an open bill the customer approved (Phase 18). The body is only
  // { payment, totalFils, emailCopy? } (S48): lines, customer, reward and points come from the stored bill.
  router.post('/bills/:id/pay', ready, limiters.posEmailCopy, handle('bills/pay', async (req, res) => {
    const parsed = parsePayOpen(req.body);
    if (parsed.error) return res.status(parsed.status ?? 400).json({ error: parsed.error });
    const d = parsed.data;
    const bid = req.staff.businessId;
    const biz = req.business;
    const owner = isOwner(req);
    const rec = await ownOpenable(req);
    if (!rec) return res.status(404).json({ error: BILL_404 });
    if (PAID.includes(rec.status)) return res.status(200).json({ bill: presentBill(rec, { owner }), replayed: true });
    if (rec.status !== 'open') return res.status(409).json({ error: 'This bill is not open.', code: 'not_open', status: rec.status });
    if (biz.status !== 'active') return res.status(403).json({ error: NOT_ACTIVE, code: 'not_active' });
    if (!rec.customerId) return res.status(404).json({ error: NO_CUSTOMER, code: 'customer_not_found' });
    // Cheap answers from this read; the statement checks every one of them again under lock.
    if (rec.approval === 'pending') return refusePending(res, rec);

    const stored = rec.lines.filter((l) => l.kind === 'item');
    const itemIds = [...new Set(stored.map((l) => l.itemId))];
    const items = new Map((await billQueries.catalogRows(bid, itemIds)).map((i) => [i.id, i]));
    const gone = stored.filter((l) => !items.has(l.itemId) || (!l.voided && !items.get(l.itemId).active)).map((l) => l.itemId);
    if (gone.length) {
      return res.status(409).json({ error: 'Some items are not available any more.', code: 'item_unavailable', itemIds: [...new Set(gone)] });
    }
    const changed = stored.filter((l) => !l.voided && l.unitPriceFils !== items.get(l.itemId).priceFils);
    if (changed.length) {
      return res.status(409).json({
        error: 'Prices changed. Check the new total.', code: 'prices_changed',
        items: [...new Set(changed.map((l) => l.itemId))].map((id) => catalogItem(items.get(id))),
      });
    }
    // The discounts are the stored ones; the customer approved that total and the limit isn't checked again (S146).
    const lines = stored.map((l) => ({ itemId: l.itemId, name: l.name, qty: l.qtyMilli / 1000, unitPriceFils: l.unitPriceFils, voided: l.voided, itemDiscountFils: l.itemDiscountFils }));
    const storedBillDiscount = stored.reduce((n, l) => n + (l.voided ? 0 : l.billDiscountFils), 0);
    const priced = priceBill(lines, items, biz, rec.discountFils, storedBillDiscount);
    if (priced.code) return res.status(409).json({ error: priced.error, code: priced.code });
    if (priced.error) return res.status(400).json({ error: priced.error });
    if (d.totalFils !== priced.totalFils) {
      return res.status(409).json({ error: 'The total changed. Check the bill and pay again.', code: 'total_mismatch', totalFils: priced.totalFils });
    }

    const [row] = await billQueries.pay({
      bid, billId: rec.id, openBillId: rec.id, clientId: null, staffId: req.staff.id, lines: [], billCap: posCaps.bills, recipeCap: posCaps.recipeIngredientsPerBill,
      business: { taxRateBp: biz.taxRateBp, pricesIncludeTax: biz.pricesIncludeTax },
      totals: priced, payment: d.payment, emailCopy: d.emailCopy,
      receipt: {
        store: { id: biz.storeId, name: biz.name, category: biz.category, specialty: biz.specialty },
        ...billToReceipt({ totalFils: priced.totalFils, taxFils: priced.taxFils, saleDiscountFils: priced.saleDiscountFils, pricesIncludeTax: biz.pricesIncludeTax, discountFils: priced.discountFils },
          lines.filter((l) => !l.voided)),
      },
    });

    if (row.billRowId == null) {
      // Zero rows written: the reason comes from a re-read AFTER the write and never decides whether to write (S49, S51).
      const now = await billQueries.loadBill({ bid, id: rec.id });
      if (PAID.includes(now?.status)) return res.status(200).json({ bill: presentBill(now, { owner }), replayed: true });
      if (row.suspended) return res.status(403).json({ error: 'This business is suspended.', code: 'suspended' });
      if (row.notActive) return res.status(403).json({ error: NOT_ACTIVE, code: 'not_active' });
      if (row.noCustomer) return res.status(404).json({ error: NO_CUSTOMER, code: 'customer_not_found' });
      if (row.notOpen) return res.status(409).json({ error: 'This bill is not open.', code: 'not_open', status: now?.status ?? null });
      if (row.approvalPending || row.approvalExpired) return refusePending(res, { approval: 'pending', approvalUntil: row.approvalExpired ? 0 : Date.now() + 1000 });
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
      if (row.recipeTooBig) return res.status(409).json({ error: 'This bill uses too many different ingredients.', code: 'recipe_too_big' });
      if (row.pointsShort) return res.status(409).json({ error: POINTS_SHORT, code: 'points_short' });
      if (row.pointsFull) return res.status(409).json({ error: "This customer can't collect any more points.", code: 'points_full' });
      return res.status(409).json({ error: 'This bill could not be saved. Try again.', code: 'refused' });
    }
    afterReceipt(row, { emailCopy: d.emailCopy, tag: 'pos/bills/pay' });
    res.json({ bill: presentBill(await billQueries.loadBill({ bid, id: rec.id }), { owner }) });
  }));

  const refusePending = (res, rec) => (new Date(rec.approvalUntil) <= new Date()
    ? res.status(409).json({ error: "The customer didn't answer in time. Cancel and try again.", code: 'approval_expired' })
    : res.status(409).json({ error: 'Waiting for the customer to approve.', code: 'approval_pending' }));

  // POST /api/pos/bills/:id/cancel — open -> cancelled in one conditional UPDATE (S49). Already cancelled: 200.
  router.post('/bills/:id/cancel', ready, handle('bills/cancel', async (req, res) => {
    const owner = isOwner(req);
    const rec = await ownOpenable(req);
    if (!rec) return res.status(404).json({ error: BILL_404 });
    await billQueries.cancelOpen({ bid: req.staff.businessId, id: rec.id, staffId: owner ? null : req.staff.id });
    const now = await billQueries.loadBill({ bid: req.staff.businessId, id: rec.id });
    if (now.status !== 'cancelled') return res.status(409).json({ error: 'This bill is not open.', code: 'not_open', status: now.status });
    res.json({ bill: presentBill(now, { owner }) });
  }));

  // POST /api/pos/bills/:id/refund — owner only. { clientId, lines: [{ position, qty }], totalFils } (Phase 19).
  router.post('/bills/:id/refund', ready, ownerOnly, handle('bills/refund', async (req, res) => {
    const parsed = parseRefund(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const d = parsed.data;
    const bid = req.staff.businessId;
    // One body for a bad id and another business's bill (S32, S64).
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: BILL_404 });
    const id = req.params.id.toLowerCase();

    // The stored refund of this clientId, answered on EVERY path (S63): the same bill is a replay,
    // another bill is refused with nothing of the first one in the reply. A replay never writes or emits.
    const replayRefund = async (existing) => {
      if (existing.billId !== id) {
        return res.status(409).json({ error: 'This request was already used for another bill.', code: 'client_id_used' });
      }
      const bill = presentBill(await billQueries.loadBill({ bid, id }), { owner: true });
      return res.status(200).json({ bill, refund: bill.refunds.find((f) => f.id === existing.id), replayed: true });
    };

    const first = await refundQueries.readForRefund({ bid, id, clientId: d.clientId });
    if (!first.bill) return res.status(404).json({ error: BILL_404 });
    if (first.existing) return replayRefund(first.existing);
    const { bill } = first;
    if (!['paid', 'partly_refunded'].includes(bill.status)) {
      return res.status(409).json({ error: 'Only a paid bill can be refunded.', code: 'not_refundable', status: bill.status });
    }
    const byPos = new Map(first.lines.map((l) => [l.position, l]));
    const tooMuch = d.lines.some((r) => {
      const l = byPos.get(r.position);
      return !l || l.kind !== 'item' || l.voided || r.qty * 1000 > l.qtyMilli - l.refundedQtyMilli
        || (l.serialId != null && r.qty * 1000 !== l.qtyMilli);
    });
    if (tooMuch) return res.status(409).json({ error: REFUND_TOO_MUCH, code: 'refund_too_much' });

    const live = first.lines.filter((l) => l.kind === 'item' && !l.voided);
    const { amountFils, full } = refundAmount(bill, live, d.lines);
    if (d.totalFils !== amountFils) {
      return res.status(409).json({ error: 'The refund amount changed. Check it and confirm again.', code: 'total_mismatch', amountFils });
    }
    // The points to take back come from the bill's own fixed fields, whether or not this read saw a customer (S62).
    const before = bill.refundedFils;
    const after = before + amountFils;
    const refundId = crypto.randomUUID();

    let row;
    try {
      [row] = await refundQueries.refund({
        bid, id, staffId: req.staff.id, clientId: d.clientId, refundId, amountFils, full, reason: d.reason,
        positions: d.lines.map((r) => r.position), qtyMilli: d.lines.map((r) => r.qty * 1000),
        expectedMilli: d.lines.map((r) => byPos.get(r.position).refundedQtyMilli), expectedRefundedFils: before,
        due: pointsBack(bill.loyaltyEarned, bill.totalFils, before, after), dueNexus: nexusPointsBack(bill.totalFils, before, after),
        returned: full ? bill.loyaltySpent : 0, refundCap: posCaps.refunds, refundsPerBill: posCaps.refundsPerBill,
      });
    } catch (err) {
      // same columns as the bill key: here it is nexus_bill_refunds_client_key
      if (uniqueViolation(err) === 'nexus_bills_client_key') {
        const again = await refundQueries.readForRefund({ bid, id, clientId: d.clientId });
        if (again.existing) return replayRefund(again.existing);
      }
      throw err;
    }

    if (row.refundRowId == null) {
      // A retry that waited on the business lock sees the first refund as "stale": it is a replay, not a refusal (S49).
      const again = await refundQueries.readForRefund({ bid, id, clientId: d.clientId });
      if (again.existing) return replayRefund(again.existing);
      if (row.notFound) return res.status(404).json({ error: BILL_404 });
      if (row.suspended) return res.status(403).json({ error: 'This business is suspended.', code: 'suspended' });
      if (row.refundCap) {
        return res.status(409).json({ error: 'This business has reached its refund limit. It lifts once Nexus approves the business.', code: 'refund_cap' });
      }
      if (row.billRefundCap) return res.status(409).json({ error: 'This bill has too many refunds.', code: 'bill_refund_cap' });
      if (row.notRefundable) return res.status(409).json({ error: 'Only a paid bill can be refunded.', code: 'not_refundable' });
      if (row.stale) return res.status(409).json({ error: 'This bill changed. Open it again.', code: 'bill_changed' });
      if (row.tooMuch) return res.status(409).json({ error: REFUND_TOO_MUCH, code: 'refund_too_much' });
      if (row.outOfRange) return res.status(409).json({ error: 'Stock must stay between -1,000,000 and 1,000,000.', code: 'stock_range' });
      if (row.pointsFull) return res.status(409).json({ error: "This customer can't collect any more points.", code: 'points_full' });
      return res.status(409).json({ error: 'This bill could not be saved. Try again.', code: 'refused' });
    }

    // The target is the customer of the LOCKED bill (S62); only two keys go out (S55, S66).
    if (row.receiptId && row.customerId) {
      try {
        emitToUser(row.customerId, 'receipt:refunded', { receiptId: row.receiptId, refundedAmount: Number(row.refundedAmount) });
      } catch (err) {
        console.error('[pos/bills/refund] push failed', err?.code ?? err?.name);
      }
    }
    const saved = presentBill(await billQueries.loadBill({ bid, id }), { owner: true });
    res.status(201).json({ bill: saved, refund: saved.refunds.find((f) => f.id === refundId) });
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
    // Find by number and/or day (Extra 2): a string of 1 to 9 digits, and bounds=<from>,<to>.
    const { number, bounds: rawBounds } = req.query;
    if (number !== undefined && !(typeof number === 'string' && /^\d{1,9}$/.test(number))) {
      return res.status(400).json({ error: 'Invalid request.' });
    }
    const bounds = rawBounds === undefined ? null : dashboardBounds(rawBounds);
    if (rawBounds !== undefined && !bounds) return res.status(400).json({ error: 'Invalid request.' });
    const rows = await billQueries.listBills({
      bid: req.staff.businessId, staffId: isOwner(req) ? null : req.staff.id, cursor, limit,
      number: number ?? null, from: bounds?.[0] ?? null, to: bounds?.[1] ?? null,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json({
      bills: page.map((r) => ({
        id: r.id, number: r.number, createdAt: new Date(r.createdAt).toISOString(), status: r.status,
        staffName: r.staffName, totalFils: r.totalFils, refundedFils: r.refundedFils, paymentMethod: r.paymentMethod,
        customerAttached: r.customerAttached, claimed: r.claimed, claimable: r.claimable, reward: r.reward,
        approval: r.approval === 'pending' && r.status === 'open' && new Date(r.approvalUntil) <= new Date() ? 'expired' : (r.approval ?? null),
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
