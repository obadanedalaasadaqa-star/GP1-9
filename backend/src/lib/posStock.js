// Pure validation of POST /api/pos/items/:id/stock bodies (Phase 16). These
// per-request bounds apply to every business, pending or active (S11).
const { isPlainObject, cleanText } = require('./posItems');

const MAX_RESTOCK = 100_000;
const MAX_COUNT = 1_000_000;
const MAX_SERIALS = 200;
const MAX_NOTE = 200;
// Stock stays within ±1,000,000 units (milli), inside INTEGER.
const MAX_STOCK_MILLI = 1_000_000_000;
const SERIAL_RE = /^[\x20-\x7E]{1,64}$/;

const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

function parseNote(v) {
  if (v === undefined || v === null) return { note: null };
  if (typeof v !== 'string') return { error: 'Note must be up to 200 characters.' };
  const n = cleanText(v);
  if ([...n].length > MAX_NOTE) return { error: 'Note must be up to 200 characters.' };
  return { note: n || null };
}

// 1..200 trimmed serials, each 1-64 printable characters, none twice.
function parseSerials(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_SERIALS) {
    return { error: 'Enter 1 to 200 serial numbers.' };
  }
  const out = [];
  for (const raw of list) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!SERIAL_RE.test(s)) return { error: 'Each serial number must be 1 to 64 letters, numbers or symbols.' };
    out.push(s);
  }
  const twice = [...new Set(out.filter((s, i) => out.indexOf(s) !== i))];
  if (twice.length) return { error: 'Some serial numbers are in the list twice.', serials: twice };
  return { serials: out };
}

/**
 * The stock body → { data: { mode, ... , note } } or { error, serials? }.
 * Modes: restock (qty), count (countedQty), restockSerials (serials),
 * removeSerials (removeSerials). Whether the mode fits the item
 * (serialTracked, trackStock) is checked in the SQL against the locked row.
 */
function parseStock(body) {
  if (!isPlainObject(body)) return { error: 'Invalid stock change.' };
  const { note, error: noteError } = parseNote(body.note);
  if (noteError) return { error: noteError };

  if (body.kind === 'restock' && body.serials !== undefined && body.qty === undefined) {
    const r = parseSerials(body.serials);
    return r.error ? r : { data: { mode: 'restockSerials', serials: r.serials, note } };
  }
  if (body.kind === 'restock' && body.qty !== undefined && body.serials === undefined) {
    if (!isInt(body.qty, 1, MAX_RESTOCK)) return { error: 'Quantity must be a whole number from 1 to 100,000.' };
    return { data: { mode: 'restock', qtyMilli: body.qty * 1000, note } };
  }
  if (body.kind === 'adjustment' && body.removeSerials !== undefined && body.countedQty === undefined) {
    const r = parseSerials(body.removeSerials);
    return r.error ? r : { data: { mode: 'removeSerials', serials: r.serials, note } };
  }
  if (body.kind === 'adjustment' && body.countedQty !== undefined && body.removeSerials === undefined) {
    if (!isInt(body.countedQty, 0, MAX_COUNT)) {
      return { error: 'Counted quantity must be a whole number from 0 to 1,000,000.' };
    }
    return { data: { mode: 'count', countedMilli: body.countedQty * 1000, note } };
  }
  return { error: 'Invalid stock change.' };
}

module.exports = { MAX_STOCK_MILLI, MAX_SERIALS, parseStock, parseSerials, parseNote };
