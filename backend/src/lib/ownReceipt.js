// Validation for the receipts a user adds himself (Phase 13,
// POST/PATCH /api/user/receipts). Pure, no DB. Error texts are English;
// i18n/errorsAr.js has the Arabic.
const {
  PRICE_DECIMALS, MAX_TOTAL, MAX_ITEMS, TOTAL_TOLERANCE, hasPriceDecimals, parseItem,
} = require('./storeReceipt');
const { parseInstant } = require('./stats');
const { isUserCategory } = require('./categories');
const { codePoints, isCleanText } = require('./textRules');

const MAX_STORE = 60;
const MAX_NOTE = 200;
const MIN_AMOUNT = 0.001;
const MAX_AMOUNT = 10000;
const FUTURE_MS = 10 * 60 * 1000;
const PAST_MS = 366 * 24 * 60 * 60 * 1000;
const SCALE = 10 ** PRICE_DECIMALS;

const ERR = Object.freeze({
  body: 'Invalid request body.',
  kind: 'Pick amount only or itemised.',
  store: 'Enter where you paid (1 to 60 characters).',
  category: 'Pick a category.',
  note: 'Description can be at most 200 characters.',
  date: 'Pick a date in the last 12 months, up to today.',
  amount: 'Enter an amount between 0.001 and 10,000 JD.',
  total: 'A receipt can total at most 10,000 JD.',
  mismatch: "The total doesn't match the items. Check the prices and try again.",
});
const itemError = (n) => `Check item ${n}: it needs a name, a quantity from 1 to 999 and a price.`;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Trimmed text of 1..max code points with no control or invisible characters, or null.
function cleanText(raw, max) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!isCleanText(s)) return null;
  const n = codePoints(s);
  return n >= 1 && n <= max ? s : null;
}

function parseDate(raw, now, storedCreatedAt) {
  if (raw === undefined || raw === null) return now;
  const date = typeof raw === 'string' ? parseInstant(raw) : null;
  if (!date) return null;
  // Editing a receipt without touching its date keeps it, however old.
  if (storedCreatedAt && date.getTime() === new Date(storedCreatedAt).getTime()) return date;
  const t = date.getTime();
  return t <= now.getTime() + FUTURE_MS && t >= now.getTime() - PAST_MS ? date : null;
}

/**
 * Check an own-receipt body against [now]. Returns { error } or
 * { kind, storeName, category, note, createdAt, totalAmount, items, lineItems }.
 * Never reads pointsEarned, source, userId, storeId or id from the body.
 * storedCreatedAt (PATCH): an unchanged date is accepted as is.
 */
function parseOwnReceipt(body, now, { storedCreatedAt } = {}) {
  if (!isPlainObject(body)) return { error: ERR.body };

  const { kind } = body;
  if (kind !== 'amount' && kind !== 'items') return { error: ERR.kind };

  const storeName = cleanText(body.storeName, MAX_STORE);
  if (!storeName) return { error: ERR.store };

  if (!isUserCategory(body.category)) return { error: ERR.category };
  const { category } = body;

  let note = null;
  if (body.note !== undefined && body.note !== null
      && !(typeof body.note === 'string' && body.note.trim() === '')) {
    note = cleanText(body.note, MAX_NOTE);
    if (!note) return { error: ERR.note };
  }

  const createdAt = parseDate(body.date, now, storedCreatedAt);
  if (!createdAt) return { error: ERR.date };

  const base = { kind, storeName, category, note, createdAt };

  if (kind === 'amount') {
    const x = body.totalAmount;
    const noItems = body.items === undefined || (Array.isArray(body.items) && body.items.length === 0);
    if (typeof x !== 'number' || !Number.isFinite(x) || x < MIN_AMOUNT || x > MAX_AMOUNT
        || !hasPriceDecimals(x) || !noItems) {
      return { error: ERR.amount };
    }
    return { ...base, totalAmount: Math.round(x * SCALE) / SCALE, items: [], lineItems: null };
  }

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_ITEMS) {
    return { error: itemError(1) };
  }
  const lines = [];
  for (let i = 0; i < body.items.length; i++) {
    const raw = body.items[i];
    const name = isPlainObject(raw) && typeof raw.name === 'string' ? raw.name : null;
    const item = name !== null && isCleanText(name.trim()) ? parseItem(raw) : null;
    if (!item) return { error: itemError(i + 1) };
    lines.push(item);
  }

  const totalFils = lines.reduce((sum, it) => sum + it.qty * Math.round(it.unitPrice * SCALE), 0);
  const totalAmount = totalFils / SCALE;
  if (totalAmount > MAX_TOTAL) return { error: ERR.total };

  const sent = body.totalAmount;
  if (typeof sent !== 'number' || !Number.isFinite(sent)
      || Math.abs(sent - totalAmount) > TOTAL_TOLERANCE + 1e-9) {
    return { error: ERR.mismatch };
  }

  return {
    ...base,
    totalAmount,
    items: lines.map((it) => (it.qty > 1 ? `${it.name} x${it.qty}` : it.name)),
    lineItems: lines,
  };
}

module.exports = { ERR, MAX_STORE, MAX_NOTE, PAST_MS, FUTURE_MS, parseOwnReceipt };
