// Pure validation for the POS catalogue and sign-up fields (Phase 16). No DB.
const { cleanName } = require('./names');
const { stripBidi } = require('./bidi');

const MAX_PRICE_FILS = 100_000_000; // 100,000 JD
const MAX_TAX_BP = 10_000;          // 100%
const USERNAME_RE = /^[a-z0-9._-]{3,30}$/;
const BARCODE_RE = /^[\x21-\x7E]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;
const MAX_QUERY = 80;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && Object.getPrototypeOf(v) === Object.prototype;
const len = (s) => [...s].length; // code points, like the app
// cleanName + stripBidi: no control or bidi characters in stored text (S22).
const cleanText = (v) => stripBidi(cleanName(v));
const isTaxBp = (v) => Number.isSafeInteger(v) && v >= 0 && v <= MAX_TAX_BP;

/** The username stored trimmed and lowercased, or null when it breaks the rule (S24). */
function parseUsername(v) {
  if (typeof v !== 'string') return null;
  const u = v.trim().toLowerCase();
  return USERNAME_RE.test(u) ? u : null;
}

/** { value } (null = none) or { error } for the optional business specialty (S26). */
function parseSpecialty(v) {
  if (v === undefined || v === null) return { value: null };
  if (typeof v !== 'string') return { error: 'Specialty must be up to 40 characters.' };
  const s = cleanText(v);
  if (len(s) > 40) return { error: 'Specialty must be up to 40 characters.' };
  return { value: s || null };
}

/** A barcode trimmed, or null for none; undefined when it is not allowed. */
function parseBarcode(v) {
  if (v === null || v === '') return null;
  if (typeof v !== 'string') return undefined;
  const b = v.trim();
  if (b === '') return null;
  return BARCODE_RE.test(b) ? b : undefined;
}

// An Open Food Facts product photo link, null for none; undefined when not allowed (S110).
const OFF_IMAGE_RE = /^https:\/\/images\.openfoodfacts\.org\/images\/products\/[A-Za-z0-9/_.-]+$/;
function parseImageUrl(v) {
  if (v === null || v === '') return null;
  return typeof v === 'string' && v.length <= 300 && OFF_IMAGE_RE.test(v) && !v.includes('..') ? v : undefined;
}

const KINDS = ['product', 'menu_item', 'service'];

/**
 * The item body for POST (partial: false) or PATCH (partial: true) /items.
 * { data } or { error }. Unknown fields are ignored.
 */
function parseItem(body, { partial = false } = {}) {
  if (!isPlainObject(body)) return { error: 'Invalid request.' };
  // The kind is fixed at creation (S77): it keeps recipes one level deep.
  if (partial && body.kind !== undefined) return { error: "An item's type can't be changed." };
  if (body.kind !== undefined && !KINDS.includes(body.kind)) return { error: 'Invalid request.' };
  const menu = body.kind === 'menu_item';
  const service = body.kind === 'service';
  if (menu && (body.trackStock === true || body.serialTracked === true)) {
    return { error: "Menu items don't keep stock. Their recipe does." };
  }
  if (service && (body.trackStock === true || body.serialTracked === true)) {
    return { error: "Services don't keep stock." };
  }
  const data = {};

  if (!partial || body.name !== undefined) {
    const name = cleanText(body.name);
    if (!name || len(name) > 80) return { error: 'Item name must be 1 to 80 characters.' };
    data.name = name;
  }
  if (body.category !== undefined) {
    if (body.category !== null && typeof body.category !== 'string') {
      return { error: 'Shelf group must be up to 40 characters.' };
    }
    const c = cleanText(body.category ?? '');
    if (len(c) > 40) return { error: 'Shelf group must be up to 40 characters.' };
    data.category = c || null;
  }
  if (!partial || body.priceFils !== undefined) {
    const p = body.priceFils;
    if (!Number.isSafeInteger(p) || p < 0 || p > MAX_PRICE_FILS) {
      return { error: 'Price must be between 0 and 100,000 JD.' };
    }
    data.priceFils = p;
  }
  if (body.taxRateBp !== undefined) {
    if (body.taxRateBp !== null && !isTaxBp(body.taxRateBp)) return { error: 'Tax rate must be between 0% and 100%.' };
    data.taxRateBp = body.taxRateBp;
  }
  if (body.barcode !== undefined) {
    const b = parseBarcode(body.barcode);
    if (b === undefined) return { error: 'Barcode must be 1 to 64 letters, numbers or symbols, with no spaces.' };
    data.barcode = b;
  }
  if (body.imageUrl !== undefined) {
    const u = parseImageUrl(body.imageUrl);
    if (u === undefined) return { error: 'Photo must be an Open Food Facts image link.' };
    data.imageUrl = u;
  }
  for (const k of partial ? ['trackStock', 'serialTracked', 'active'] : ['trackStock', 'serialTracked']) {
    if (body[k] === undefined) continue;
    if (typeof body[k] !== 'boolean') return { error: 'Invalid item settings.' };
    data[k] = body[k];
  }
  // Quick button on the till (Extra 2), any kind.
  if (body.favourite !== undefined) {
    if (typeof body.favourite !== 'boolean') return { error: 'Invalid request.' };
    data.favourite = body.favourite;
  }
  // Low-stock alert level in whole units, or null for none (Phase 19).
  if (body.lowStockQty !== undefined) {
    const q = body.lowStockQty;
    if (q !== null && (!Number.isSafeInteger(q) || q < 0 || q > 1_000_000)) {
      return { error: 'Low-stock level must be a whole number from 0 to 1,000,000.' };
    }
    data.lowStockQty = q;
  }
  // Serial numbers need stock tracking, and no tracking means no serials.
  if (data.serialTracked === true) data.trackStock = true;
  if (data.trackStock === false) data.serialTracked = false;
  // No tracking means no stock level to alert on.
  if (data.trackStock === false) data.lowStockQty = null;
  if (menu) Object.assign(data, { kind: 'menu_item', trackStock: false, serialTracked: false, lowStockQty: null });
  if (service) Object.assign(data, { kind: 'service', trackStock: false, serialTracked: false, lowStockQty: null });

  if (partial) {
    if (Object.keys(data).length === 0) return { error: 'Nothing to change.' };
    return { data };
  }
  return {
    data: {
      kind: 'product', category: null, taxRateBp: null, barcode: null, trackStock: true, serialTracked: false,
      lowStockQty: null, imageUrl: null, favourite: false, ...data,
    },
  };
}

const MAX_IMPORT = 5000;

/**
 * POST /items/import body → { rows: [{ name, category, price, tax, barcode }] } or
 * { error, index? } (S113). Rows are built from named keys only, so every row is a plain stock product.
 */
function parseImport(body) {
  const list = isPlainObject(body) ? body.items : undefined;
  if (!Array.isArray(list) || list.length === 0) return { error: 'The file has no items.' };
  if (list.length > MAX_IMPORT) return { error: 'A file can have up to 5,000 items.' };
  const rows = [];
  const seen = new Set();
  for (const [index, e] of list.entries()) {
    const o = isPlainObject(e) ? e : {};
    const { data, error } = parseItem({
      name: o.name, category: o.category, priceFils: o.priceFils, taxRateBp: o.taxRateBp, barcode: o.barcode,
    });
    if (error) return { error, index };
    if (data.barcode !== null) {
      if (seen.has(data.barcode)) return { error: 'This barcode is in the file twice.', index };
      seen.add(data.barcode);
    }
    rows.push({ name: data.name, category: data.category, price: data.priceFils, tax: data.taxRateBp, barcode: data.barcode });
  }
  return { rows };
}

// Keyset cursor: base64url of [name, id] from the last row of a page.
const encodeCursor = (name, id) => Buffer.from(JSON.stringify([name, id])).toString('base64url');
function decodeCursor(s) {
  if (typeof s !== 'string' || s.length > 1024) return null;
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    if (!Array.isArray(v) || v.length !== 2) return null;
    const [name, id] = v;
    if (typeof name !== 'string' || typeof id !== 'string' || !UUID_RE.test(id)) return null;
    return { name, id };
  } catch {
    return null;
  }
}

/**
 * GET /items query → { archived, q, limit, cursor, barcode, kind } or { error }.
 * With barcode the others are ignored (exact lookup for scanner Enter).
 */
function parseListQuery(query) {
  const { barcode, q, limit, cursor, archived, kind } = query ?? {};
  if (barcode !== undefined) {
    const b = typeof barcode === 'string' ? barcode.trim() : '';
    return BARCODE_RE.test(b) ? { barcode: b } : { error: 'Invalid barcode.' };
  }
  let text = null;
  if (q !== undefined) {
    if (typeof q !== 'string') return { error: 'Invalid search.' };
    text = q.trim();
    if (len(text) > MAX_QUERY) return { error: 'Invalid search.' };
    if (text === '') text = null;
  }
  let size = PAGE_DEFAULT;
  if (limit !== undefined) {
    size = typeof limit === 'string' && /^\d{1,3}$/.test(limit) ? Number(limit) : 0;
    if (size < 1 || size > PAGE_MAX) return { error: 'Invalid page.' };
  }
  let after = null;
  if (cursor !== undefined) {
    after = decodeCursor(cursor);
    if (!after) return { error: 'Invalid page.' };
  }
  if (kind !== undefined && !KINDS.includes(kind)) return { error: 'Invalid request.' };
  return { archived: archived === '1', q: text, limit: size, cursor: after, barcode: null, ...(kind ? { kind } : {}) };
}

const MAX_RECIPE_LINES = 30;
const MAX_RECIPE_QTY = 100_000;

/**
 * PUT /items/:id/recipe body → { ids, qtyMilli } (parallel arrays, ids lowercased) or { error } (S78).
 * Amounts are whole units; qtyMilli = qty * 1000 stays inside the column CHECK.
 */
function parseRecipe(body) {
  const keys = (o, k) => Object.keys(o).length === k.length && k.every((x) => Object.hasOwn(o, x));
  if (!isPlainObject(body) || !keys(body, ['lines']) || !Array.isArray(body.lines)) return { error: 'Invalid request.' };
  if (body.lines.length > MAX_RECIPE_LINES) return { error: 'A recipe can have up to 30 ingredients.' };
  const ids = [];
  const qtyMilli = [];
  for (const l of body.lines) {
    if (!isPlainObject(l) || !keys(l, ['itemId', 'qty']) || typeof l.itemId !== 'string' || !UUID_RE.test(l.itemId)) {
      return { error: 'Invalid request.' };
    }
    if (!Number.isSafeInteger(l.qty) || l.qty < 1 || l.qty > MAX_RECIPE_QTY) {
      return { error: 'Each ingredient amount must be a whole number from 1 to 100,000.' };
    }
    ids.push(l.itemId.toLowerCase());
    qtyMilli.push(l.qty * 1000);
  }
  if (new Set(ids).size !== ids.length) return { error: 'Invalid request.' };
  return { ids, qtyMilli };
}

// q inside ILIKE/LIKE: %, _ and \ match themselves.
const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&');

module.exports = {
  MAX_PRICE_FILS, USERNAME_RE, BARCODE_RE, UUID_RE, PAGE_DEFAULT, PAGE_MAX,
  isPlainObject, cleanText, isTaxBp, parseUsername, parseSpecialty, parseItem, parseImageUrl, parseImport,
  encodeCursor, decodeCursor, parseListQuery, escapeLike, parseRecipe,
};
