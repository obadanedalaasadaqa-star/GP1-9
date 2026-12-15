// Pure rules for a POS refund (Phase 19): the body check, the amount and the points. No DB.
// Money is integer fils. qty is a whole number because sale lines are whole units (posBill.js);
// a later phase that sells fractional quantities must widen parseRefund at the same time.
const { isPlainObject, UUID_RE } = require('./posItems');
const { MAX_FILS, MAX_LINES, MAX_QTY, divRound } = require('./posBill');

const TOP_KEYS = ['clientId', 'lines', 'totalFils', 'reason'];
const REFUND_REASONS = ['damaged', 'wrong_item', 'changed_mind', 'other'];
const LINE_KEYS = ['position', 'qty'];
const BAD = { error: 'Invalid request.' };

const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

/** { data: { clientId, lines: [{ position, qty }], totalFils } } or { error }. */
function parseRefund(body) {
  if (!isPlainObject(body) || Object.keys(body).some((k) => !TOP_KEYS.includes(k))) return BAD;
  if (typeof body.clientId !== 'string' || !UUID_RE.test(body.clientId)) return BAD;
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > MAX_LINES) {
    return { error: 'A refund needs 1 to 300 lines.' };
  }
  const seen = new Set();
  for (const l of body.lines) {
    if (!isPlainObject(l) || Object.keys(l).some((k) => !LINE_KEYS.includes(k))) return BAD;
    if (!isInt(l.position, 0, MAX_LINES - 1) || !isInt(l.qty, 1, MAX_QTY) || seen.has(l.position)) return BAD;
    seen.add(l.position);
  }
  if (!isInt(body.totalFils, 0, MAX_FILS)) return BAD;
  // Optional in the API (older clients); the till requires it.
  if (body.reason !== undefined && !REFUND_REASONS.includes(body.reason)) return BAD;
  return {
    data: {
      clientId: body.clientId.toLowerCase(),
      lines: body.lines.map((l) => ({ position: l.position, qty: l.qty })),
      totalFils: body.totalFils,
      reason: body.reason ?? null,
    },
  };
}

// divRound(a * b, c) exactly: a * b can pass 2^53 at the 100,000,000-fils cap (S71).
const propRound = (a, b, c) => Number((2n * BigInt(a) * BigInt(b) + BigInt(c)) / (2n * BigInt(c)));

/**
 * The money back for [req] ([{ position, qty }]). bill: { totalFils, discountFils, refundedFils, pricesIncludeTax };
 * lines: the stored live item lines { position, qtyMilli, refundedQtyMilli, unitPriceFils, taxRateBp,
 * itemDiscountFils?, billDiscountFils? }. Returns { amountFils, full }.
 * A discounted line is refunded by running total, back(m) = floor(net * m / qty), so the units add up to its net
 * (Extra 3); with no discount a unit is its price. A points-reward credit is shared in proportion to the line values
 * (Q3); the refund that finishes the bill gives back exactly what is left, so rounding never loses a fil.
 */
function refundAmount(bill, lines, req) {
  const qty = new Map(req.map((r) => [r.position, r.qty * 1000]));
  let value = 0;
  let full = true;
  for (const l of lines) {
    const q = qty.get(l.position) ?? 0;
    full = full && l.refundedQtyMilli + q === l.qtyMilli;
    if (!q) continue;
    const net = (l.unitPriceFils * l.qtyMilli) / 1000 - (l.itemDiscountFils ?? 0) - (l.billDiscountFils ?? 0);
    const back = (m) => Math.floor((net * m) / l.qtyMilli); // net <= 1e8, m <= 1e7: under 2^53
    const portion = back(l.refundedQtyMilli + q) - back(l.refundedQtyMilli);
    value += bill.pricesIncludeTax ? portion : portion + divRound(portion * l.taxRateBp, 10000);
  }
  const left = bill.totalFils - bill.refundedFils;
  const gross = bill.totalFils + bill.discountFils;
  if (full) return { amountFils: left, full };
  return { amountFils: gross === 0 ? 0 : Math.min(propRound(value, bill.totalFils, gross), left), full };
}

/**
 * Business points to take back when the refunded total moves from [before] to [after] fils.
 * T(r) = earned - floor(earned * (total - r) / total), so the steps add up to exactly [earned].
 */
function pointsBack(earned, totalFils, before, after) {
  if (totalFils === 0) return 0;
  const t = (r) => BigInt(earned) - (BigInt(earned) * BigInt(totalFils - r)) / BigInt(totalFils);
  return Number(t(after) - t(before));
}

/** The global "1 point per whole JD" rule of receiptCtes, reversed (Q1). */
const nexusPointsBack = (totalFils, before, after) => Math.floor((totalFils - before) / 1000) - Math.floor((totalFils - after) / 1000);

module.exports = { REFUND_REASONS, parseRefund, refundAmount, pointsBack, nexusPointsBack, propRound };
