// Pure rules for a POS bill (Phase 17): the body check, the money, and the
// receipt lines. No DB. Money is integer fils; Phase 17 sells whole units, so
// qty is 1..9999 and the DB stores qty * 1000 (qtyMilli).
const { isPlainObject, UUID_RE } = require('./posItems');
const { normalizeSerial } = require('./storeReceipt');

const MAX_FILS = 100_000_000;          // 100,000 JD: a line, the subtotal, the tax and the total (S30)
const MAX_TENDERED_FILS = 1_000_000_000;
const MAX_LINES = 300;
const MAX_QTY = 9999;
const SERIAL_RE = /^[\x20-\x7E]{1,64}$/;
const TOP_KEYS = ['clientId', 'cancel', 'customerCode', 'lines', 'payment', 'totalFils', 'emailCopy', 'redeem', 'billDiscountFils'];
const PAY_OPEN_KEYS = ['payment', 'totalFils', 'emailCopy'];
const LINE_KEYS = ['itemId', 'qty', 'maxQty', 'unitPriceFils', 'serial', 'voided', 'itemDiscountFils'];

const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const BAD = { error: 'Invalid request.' };
const TOO_BIG = { error: 'This bill is too large.' };

/** The serial inside NEXUS:<serial>:<id> or a bare serial; the <id> is thrown away (S36). */
function customerSerial(code) {
  if (typeof code !== 'string' || code.length > 200) return null;
  const t = code.trim();
  return normalizeSerial(/^NEXUS:/i.test(t) ? t.split(':')[1] : t);
}

function parseLine(l) {
  if (!isPlainObject(l) || Object.keys(l).some((k) => !LINE_KEYS.includes(k))) return BAD;
  if (typeof l.itemId !== 'string' || !UUID_RE.test(l.itemId)) return BAD;
  if (!isInt(l.qty, 1, MAX_QTY) || !isInt(l.maxQty, l.qty, MAX_QTY)) return BAD;
  if (!isInt(l.unitPriceFils, 0, MAX_FILS)) return BAD;
  if (typeof l.voided !== 'boolean') return BAD;
  let serial = null;
  if (l.serial !== undefined && l.serial !== null) {
    serial = typeof l.serial === 'string' ? l.serial.trim() : '';
    if (!SERIAL_RE.test(serial)) return { error: 'Each serial number must be 1 to 64 letters, numbers or symbols.' };
    if (l.qty !== 1 || l.maxQty !== 1) return BAD;
  }
  // A line is capped even when voided: qty * price must fit (S30).
  if (l.qty * l.unitPriceFils > MAX_FILS) return TOO_BIG;
  // Extra 3: an item discount is at most the line's own price; a voided line keeps none.
  if (l.itemDiscountFils !== undefined && !isInt(l.itemDiscountFils, 0, l.qty * l.unitPriceFils)) return BAD;
  const itemDiscountFils = l.voided ? 0 : (l.itemDiscountFils ?? 0);
  return { line: { itemId: l.itemId.toLowerCase(), qty: l.qty, maxQty: l.maxQty, unitPriceFils: l.unitPriceFils, serial, voided: l.voided, itemDiscountFils } };
}

/** { data } or { error }. data.customerSerial is the normalized serial or null. */
function parseBill(body) {
  if (!isPlainObject(body) || Object.keys(body).some((k) => !TOP_KEYS.includes(k))) return BAD;
  if (typeof body.clientId !== 'string' || !UUID_RE.test(body.clientId)) return BAD;
  if (body.cancel !== undefined && body.cancel !== true) return BAD;
  if (body.emailCopy !== undefined && typeof body.emailCopy !== 'boolean') return BAD;
  const cancel = body.cancel === true;
  if (body.billDiscountFils !== undefined && (cancel || !isInt(body.billDiscountFils, 0, MAX_FILS))) return BAD;

  // redeem makes this the OPEN action (Phase 18): a customer, no payment, no cancel.
  let redeem = null;
  if (body.redeem !== undefined) {
    if (!isPlainObject(body.redeem) || Object.keys(body.redeem).some((k) => k !== 'rewardId')
      || typeof body.redeem.rewardId !== 'string' || !UUID_RE.test(body.redeem.rewardId)) return BAD;
    if (cancel || body.payment !== undefined || !body.customerCode || body.emailCopy !== undefined) return BAD;
    redeem = { rewardId: body.redeem.rewardId.toLowerCase() };
  }

  let serial = null;
  if (body.customerCode !== undefined && body.customerCode !== null) {
    serial = customerSerial(body.customerCode);
    if (!serial) return { error: 'Enter a valid Nexus serial (NXS-XXXXX-XXXXX).' };
  }
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > MAX_LINES) {
    return { error: 'A bill needs 1 to 300 lines.' };
  }
  const lines = [];
  for (const raw of body.lines) {
    const p = parseLine(raw);
    if (p.error) return p;
    lines.push(p.line);
  }
  const live = lines.filter((l) => !l.voided);
  if (cancel ? live.length > 0 : live.length === 0) {
    return { error: cancel ? 'A cancelled bill has every line voided.' : 'Add at least one item to the bill.' };
  }
  const serials = live.filter((l) => l.serial).map((l) => l.serial);
  if (new Set(serials).size !== serials.length) {
    return { error: 'Some serial numbers are in the list twice.', status: 409, code: 'serial_twice' };
  }

  if (!isInt(body.totalFils, 0, MAX_FILS)) return body.totalFils > MAX_FILS ? TOO_BIG : BAD;

  let payment = null;
  if (cancel) {
    if (body.payment !== undefined || serial) return BAD;
  } else if (!redeem) {
    const p = parsePayment(body.payment, body.totalFils);
    if (p.error) return p;
    payment = p.payment;
  }
  return { data: { clientId: body.clientId.toLowerCase(), cancel, redeem, customerSerial: serial, lines, payment, totalFils: body.totalFils, billDiscountFils: body.billDiscountFils ?? 0, emailCopy: body.emailCopy === true } };
}

/** { payment } or { error }: cash needs the amount received, card takes none. */
function parsePayment(p, totalFils) {
  if (!isPlainObject(p) || Object.keys(p).some((k) => k !== 'method' && k !== 'tenderedFils')) {
    return { error: 'Choose cash or card.' };
  }
  if (p.method === 'cash') {
    if (!isInt(p.tenderedFils, 0, MAX_TENDERED_FILS)) return { error: 'Enter the cash received.' };
    if (p.tenderedFils < totalFils) return { error: 'The cash received is less than the total.' };
    return { payment: { method: 'cash', tenderedFils: p.tenderedFils } };
  }
  if (p.method === 'card' && p.tenderedFils === undefined) return { payment: { method: 'card', tenderedFils: null } };
  return { error: 'Choose cash or card.' };
}

/** POST /bills/:id/pay body (S48): only payment, totalFils and emailCopy. { data } or { error }. */
function parsePayOpen(body) {
  if (!isPlainObject(body) || Object.keys(body).some((k) => !PAY_OPEN_KEYS.includes(k))) return BAD;
  if (!isInt(body.totalFils, 0, MAX_FILS)) return body.totalFils > MAX_FILS ? TOO_BIG : BAD;
  if (body.emailCopy !== undefined && typeof body.emailCopy !== 'boolean') return BAD;
  const p = parsePayment(body.payment, body.totalFils);
  if (p.error) return p;
  return { data: { payment: p.payment, totalFils: body.totalFils, emailCopy: body.emailCopy === true } };
}

// Round half up of a / b for non-negative integers (a <= 1e8 * 1e4, safe).
const divRound = (a, b) => Math.floor((2 * a + b) / (2 * b));

/**
 * Prices a bill on the SERVER's numbers. lines: [{ itemId, qty, voided, itemDiscountFils? }],
 * items: Map itemId -> { priceFils, taxRateBp (null = the business rate), name },
 * business: { taxRateBp, pricesIncludeTax }. Voided lines count for nothing.
 * Order (Extra 3): item discounts, the bill discount spread by running total, tax per line on the
 * net, then creditFils (a points reward) off the total AFTER tax, so taxFils doesn't change.
 * Returns { lines: [{ itemId, unitPriceFils, taxRateBp, lineTotalFils, itemDiscountFils, billDiscountFils, netFils }],
 * subtotalFils, saleDiscountFils, taxFils, discountFils, totalFils } or { error } past a cap (S30),
 * { error, code: 'reward_too_big' } or { error, code: 'discount_too_big' }.
 */
function priceBill(lines, items, business, creditFils = 0, billDiscountFils = 0) {
  const gross = lines.map((l) => (l.voided ? 0 : l.qty * items.get(l.itemId).priceFils));
  const disc = lines.map((l) => (l.voided ? 0 : (l.itemDiscountFils ?? 0)));
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const subtotal = sum(gross);
  const itemDiscounts = sum(disc);
  const afterItems = subtotal - itemDiscounts;
  if (lines.some((l) => l.qty * items.get(l.itemId).priceFils > MAX_FILS) || subtotal > MAX_FILS) return { error: 'This bill is too large.' };
  if (disc.some((d, i) => d > gross[i]) || billDiscountFils > afterItems) {
    return { error: 'The discount is more than the bill.', code: 'discount_too_big' };
  }
  // B x C passes 2^53 on a big bill, so the spread uses BigInt (case H); the till does the same.
  let running = 0;
  let spread = 0n;
  let tax = 0;
  const priced = lines.map((l, i) => {
    const it = items.get(l.itemId);
    const bp = it.taxRateBp ?? business.taxRateBp;
    running += gross[i] - disc[i];
    const upTo = afterItems === 0 ? 0n : (BigInt(billDiscountFils) * BigInt(running)) / BigInt(afterItems);
    const billDiscount = Number(upTo - spread);
    spread = upTo;
    const net = gross[i] - disc[i] - billDiscount;
    if (!l.voided) tax += business.pricesIncludeTax ? divRound(net * bp, 10000 + bp) : divRound(net * bp, 10000);
    return { itemId: l.itemId, unitPriceFils: it.priceFils, taxRateBp: bp, lineTotalFils: l.qty * it.priceFils, itemDiscountFils: disc[i], billDiscountFils: billDiscount, netFils: net };
  });
  const saleDiscountFils = itemDiscounts + billDiscountFils;
  const total = subtotal - saleDiscountFils + (business.pricesIncludeTax ? 0 : tax);
  if (tax > MAX_FILS || total > MAX_FILS) return { error: 'This bill is too large.' };
  if (creditFils > total) return { error: 'This reward is worth more than the bill.', code: 'reward_too_big' };
  return { lines: priced, subtotalFils: subtotal, saleDiscountFils, taxFils: tax, discountFils: creditFils, totalFils: total - creditFils };
}

/**
 * The receipt pieces for the shared insert. lines: the bill's non-voided item
 * lines { name, qty, unitPriceFils }. With prices EXCLUDING tax one qty-1 Tax
 * line (kind 'tax') makes the lines add up to the total. itemStrings and
 * lineItems are built from one list in one order, so items[i] and lineItems[i]
 * describe the same line. A sale discount (Extra 3) adds one negative 'discount' line before the Tax line,
 * item lines keep their full price. A points reward (bill.discountFils) adds one last negative
 * 'credit' line after the tax line, so the lines still add up to the paid total.
 */
function billToReceipt(bill, lines) {
  const list = lines.map((l) => ({ name: l.name, qty: l.qty, unitPrice: l.unitPriceFils / 1000 }));
  if (bill.saleDiscountFils > 0) list.push({ name: 'Discount', qty: 1, unitPrice: -bill.saleDiscountFils / 1000, kind: 'discount' });
  if (!bill.pricesIncludeTax && bill.taxFils > 0) list.push({ name: 'Tax', qty: 1, unitPrice: bill.taxFils / 1000, kind: 'tax' });
  if (bill.discountFils > 0) list.push({ name: 'Points reward', qty: 1, unitPrice: -bill.discountFils / 1000, kind: 'credit' });
  return {
    totalAmount: bill.totalFils / 1000,
    itemStrings: list.map((it) => (it.qty > 1 ? `${it.name} x${it.qty}` : it.name)),
    lineItems: list,
  };
}

module.exports = { divRound, MAX_FILS, MAX_LINES, MAX_QTY, parseBill, parsePayOpen, priceBill, billToReceipt, customerSerial };
