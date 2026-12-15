// The open bill (plan 4.1): a pure reducer, plus the storage rules of S43.
import { MAX_FILS, billBase, discountFils, lineGross } from './totals.js';

export const MAX_LINES = 300;
export const MAX_QTY = 9999;
const KEY_PREFIX = 'nx-pos-bill:';
export const billKey = (staffId) => `${KEY_PREFIX}${staffId}`;
// Held bills share the prefix, so an explicit Sign out removes them with the open bill (Extra 2).
export const heldKey = (staffId) => `${KEY_PREFIX}${staffId}:held`;
export const MAX_HELD = 5;

// open: { id, until, creditFils, cost, itemName } while a points request waits for the customer (Phase 18).
// discount: null | { kind: 'percent', value: bp 1..10000 } | { kind: 'amount', value: fils 1..MAX_FILS }, on the bill and on each line (Extra 3).
export const newBill = (clientId) => ({ clientId, lines: [], customer: null, multiplier: null, last: null, next: 1, open: null, discount: null });

// The most a line of this price can hold: 9,999, or what keeps qty * price under the cap (S30).
export const qtyLimit = (priceFils) => (priceFils > 0 ? Math.min(MAX_QTY, Math.floor(MAX_FILS / priceFils)) : MAX_QTY);
const clampQty = (qty, priceFils) => Math.max(1, Math.min(Math.trunc(qty) || 1, qtyLimit(priceFils)));

export const liveLines = (bill) => bill.lines.filter((l) => !l.voided);
export const hasSerial = (bill, serial) => bill.lines.some((l) => !l.voided && l.serial === serial);

/** { item, qty?, serial? } → adds, or +qty on the newest live line of that item. A serial item always gets a new line. */
function add(bill, { item, qty = 1, serial = null }) {
  const base = { ...bill, multiplier: null };
  if (item.serialTracked) {
    if (!serial || hasSerial(bill, serial) || bill.lines.length >= MAX_LINES) return bill;
    return pushLine(base, { item, qty: 1, serial });
  }
  const at = bill.lines.findLastIndex((l) => l.itemId === item.id && !l.voided && !l.serial);
  if (at >= 0) {
    const l = bill.lines[at];
    const q = clampQty(l.qty + qty, l.priceFils);
    return { ...base, last: l.key, lines: bill.lines.map((x, i) => (i === at ? { ...x, qty: q, maxQty: Math.max(x.maxQty, q), flag: null } : x)) };
  }
  if (bill.lines.length >= MAX_LINES) return bill;
  return pushLine(base, { item, qty: clampQty(qty, item.priceFils), serial: null });
}

function pushLine(bill, { item, qty, serial }) {
  const key = `l${bill.next}`;
  const line = {
    key, itemId: item.id, name: item.name, priceFils: item.priceFils, taxRateBp: item.taxRateBp ?? null,
    qty, maxQty: qty, serial, voided: false, flag: null, discount: null,
  };
  return { ...bill, lines: [...bill.lines, line], last: key, next: bill.next + 1 };
}

const mapLine = (bill, key, fn) => ({
  ...bill, last: key, lines: bill.lines.map((l) => (l.key === key ? fn(l) : l)),
});

export function billReducer(bill, a) {
  // The lines are frozen while the customer decides (the open bill is what they approve).
  if (bill.open && ['add', 'setQty', 'void', 'undoVoid', 'setCustomer', 'clearCustomer', 'setLineDiscount', 'setBillDiscount'].includes(a.type)) return bill;
  switch (a.type) {
    case 'setOpen': return { ...bill, open: a.open };
    case 'unlock': return { ...bill, open: null, clientId: a.clientId }; // the dropped reward needs a new clientId
    case 'add': return add(bill, a);
    case 'setQty': // maxQty keeps the highest quantity this line ever had (Q6)
      return mapLine(bill, a.key, (l) => {
        if (l.voided || l.serial) return l;
        const q = clampQty(a.qty, l.priceFils);
        return { ...l, qty: q, maxQty: Math.max(l.maxQty, q) };
      });
    case 'setLineDiscount': return mapLine(bill, a.key, (l) => (l.voided ? l : { ...l, discount: a.discount }));
    case 'setBillDiscount': return { ...bill, discount: a.discount };
    case 'void': return mapLine(bill, a.key, (l) => ({ ...l, voided: true, flag: null }));
    case 'undoVoid': { // a copy goes back as a new live line; the voided one stays, so the owner still sees the void
      const v = bill.lines.find((l) => l.key === a.key);
      if (!v?.voided || bill.lines.length >= MAX_LINES || (v.serial && hasSerial(bill, v.serial))) return bill;
      const key = `l${bill.next}`;
      return { ...bill, lines: [...bill.lines, { ...v, key, voided: false, maxQty: v.qty, flag: null }], last: key, next: bill.next + 1 };
    }
    case 'setCustomer': return { ...bill, customer: { serial: a.serial, firstName: a.firstName, points: a.points ?? 0 } };
    case 'clearCustomer': return { ...bill, customer: null };
    case 'setMultiplier': return { ...bill, multiplier: a.qty };
    case 'flag': // 'price' | 'gone' on every live line of these items
      return { ...bill, lines: bill.lines.map((l) => (a.itemIds.includes(l.itemId) && !l.voided ? { ...l, flag: a.flag } : l)) };
    case 'flagSerials':
      return { ...bill, lines: bill.lines.map((l) => (l.serial && a.serials.includes(l.serial) && !l.voided ? { ...l, flag: 'gone' } : l)) };
    case 'reprice': // fresh catalogue rows: lines of changed items take the new price
      return {
        ...bill,
        lines: bill.lines.map((l) => {
          const it = a.items.find((i) => i.id === l.itemId);
          if (!it || l.voided || it.priceFils === l.priceFils) return l;
          return { ...l, priceFils: it.priceFils, taxRateBp: it.taxRateBp ?? null, qty: clampQty(l.qty, it.priceFils), flag: 'price' };
        }),
      };
    default: return bill;
  }
}

/** Units left of a stock-tracked [item] once the live lines of [bill] are sold; null when untracked or unknown. */
export function stockLeft(bill, item) {
  if (!item.trackStock || !Number.isFinite(item.stockMilli)) return null;
  return item.stockMilli / 1000 - liveLines(bill).filter((l) => l.itemId === item.id).reduce((n, l) => n + l.qty, 0);
}

/** The cached [items] a paid bill touched, with their stock lowered by the live quantities of [lines]. */
export function afterSale(items, lines) {
  const sold = new Map();
  for (const l of lines) if (!l.voided) sold.set(l.itemId, (sold.get(l.itemId) ?? 0) + l.qty);
  return items.filter((i) => i.trackStock && Number.isFinite(i.stockMilli) && sold.has(i.id))
    .map((i) => ({ ...i, stockMilli: i.stockMilli - sold.get(i.id) * 1000 }));
}

/** The request lines for POST /api/pos/bills. */
export const toRequestLines = (bill) => bill.lines.map((l) => ({
  itemId: l.itemId, qty: l.qty, maxQty: l.maxQty, unitPriceFils: l.priceFils, ...(l.serial ? { serial: l.serial } : {}), voided: l.voided,
  ...(l.discount && !l.voided ? { itemDiscountFils: discountFils(l.discount, lineGross(l)) } : {}),
}));

/** The bill discount in fils for the request body, or {} when there is none. */
export const billDiscountField = (bill) => {
  const f = discountFils(bill.discount, billBase(bill.lines));
  return f > 0 ? { billDiscountFils: f } : {};
};

// --- storage (S43): bad data gives an empty bill, never an error ---

const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
// A stored discount: missing is none; a malformed one is undefined, which makes the caller drop the bill.
const readDiscount = (d) => {
  if (d === undefined || d === null) return null;
  if (typeof d !== 'object') return undefined;
  if (d.kind === 'percent' && isInt(d.value, 1, 10000)) return { kind: 'percent', value: d.value };
  if (d.kind === 'amount' && isInt(d.value, 1, MAX_FILS)) return { kind: 'amount', value: d.value };
  return undefined;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max;

/** What is written: lines and the customer as plain values; the raw NEXUS: scan text is never kept. */
export const serializeBill = (bill) => JSON.stringify({
  clientId: bill.clientId,
  multiplier: bill.multiplier,
  customer: bill.customer && { serial: bill.customer.serial, firstName: bill.customer.firstName, points: bill.customer.points ?? 0 },
  open: bill.open,
  discount: bill.discount,
  lines: bill.lines.map(({ itemId, name, priceFils, taxRateBp, qty, maxQty, serial, voided, discount }) => ({ itemId, name, priceFils, taxRateBp, qty, maxQty, serial, voided, discount })),
});

/** Held bills as stored text. A held bill never keeps a points request (S142). */
export const serializeHeld = (list) => JSON.stringify(list.map(({ heldAt, bill }) => ({ heldAt, bill: serializeBill({ ...bill, open: null }) })));

/** Stored held bills: at most MAX_HELD, each checked by restoreBill; empty, open or oddly-timed entries are dropped; junk gives []. */
export function restoreHeld(raw) {
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const e of list.slice(0, MAX_HELD)) {
      if (!e || typeof e.heldAt !== 'string' || Number.isNaN(Date.parse(e.heldAt)) || typeof e.bill !== 'string') continue;
      const bill = restoreBill(e.bill, null);
      if (bill.clientId && !bill.open && (bill.lines.length || bill.customer)) out.push({ heldAt: e.heldAt, bill });
    }
    return out;
  } catch {
    return [];
  }
}

/** Parses stored text with every field checked; falls back to an empty bill with `fallbackId`. */
export function restoreBill(raw, fallbackId) {
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object' || !UUID.test(o.clientId) || !Array.isArray(o.lines) || o.lines.length > MAX_LINES) return newBill(fallbackId);
    let n = 1;
    const lines = [];
    for (const l of o.lines) {
      if (!l || typeof l !== 'object' || !UUID.test(l.itemId) || !str(l.name, 200) || !isInt(l.priceFils, 0, MAX_FILS)) return newBill(fallbackId);
      if (!isInt(l.qty, 1, MAX_QTY) || !isInt(l.maxQty, l.qty, MAX_QTY) || l.qty * l.priceFils > MAX_FILS) return newBill(fallbackId);
      if (l.taxRateBp !== null && !isInt(l.taxRateBp, 0, 10000)) return newBill(fallbackId);
      if (l.serial !== null && !(str(l.serial, 64) && l.qty === 1)) return newBill(fallbackId);
      if (typeof l.voided !== 'boolean') return newBill(fallbackId);
      const discount = readDiscount(l.discount);
      if (discount === undefined) return newBill(fallbackId);
      lines.push({ key: `l${n++}`, itemId: l.itemId, name: l.name, priceFils: l.priceFils, taxRateBp: l.taxRateBp, qty: l.qty, maxQty: l.maxQty, serial: l.serial, voided: l.voided, flag: null, discount });
    }
    const discount = readDiscount(o.discount);
    if (discount === undefined) return newBill(fallbackId);
    const c = o.customer;
    const customer = c && str(c.serial, 64) && str(c.firstName, 80)
      ? { serial: c.serial, firstName: c.firstName, points: isInt(c.points, 0, 2147483647) ? c.points : 0 } : null;
    const w = o.open;
    const open = customer && w && UUID.test(w.id) && str(w.until, 40) && !Number.isNaN(Date.parse(w.until))
      && isInt(w.creditFils, 1, MAX_FILS) && isInt(w.cost, 1, 1000000) && (w.itemName === null || str(w.itemName, 200))
      ? { id: w.id.toLowerCase(), until: w.until, creditFils: w.creditFils, cost: w.cost, itemName: w.itemName } : null;
    const multiplier = isInt(o.multiplier, 1, MAX_QTY) ? o.multiplier : null;
    return { clientId: o.clientId.toLowerCase(), lines, customer, multiplier, last: null, next: n, open, discount };
  } catch {
    return newBill(fallbackId);
  }
}

/** Explicit sign out only: removes every stored open bill (a 401 leaves them). */
export function clearStoredBills(storage) {
  try {
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    for (const k of keys) if (k?.startsWith(KEY_PREFIX)) storage.removeItem(k);
  } catch { /* storage blocked */ }
}
