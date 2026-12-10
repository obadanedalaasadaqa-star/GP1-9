// CSV import (Phase 24): pure functions, no DOM. The browser parses the file; the server only sees { items }.
import { parseBp, parseFils } from './money.js';
import { toLatinDigits } from './digits.js';

export const MAX_ROWS = 5000; // same as the server's cap

// UTF-8 (with or without BOM) first; Arabic Excel's "CSV" is windows-1256, which never throws.
export function decodeCsv(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1256').decode(bytes);
  }
}

// ';' when the header line has more of them than ',' outside quotes (Excel in many locales).
function separator(src) {
  let quoted = false;
  let commas = 0;
  let semis = 0;
  for (const c of src) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) break;
    else if (!quoted && c === ',') commas++;
    else if (!quoted && c === ';') semis++;
  }
  return semis > commas ? ';' : ',';
}

/**
 * RFC 4180: quoted fields, "" inside quotes, newlines inside quotes, CRLF or LF.
 * { rows: [{ line, cells }], sep }; line is where the row starts in the file. Blank lines are skipped.
 */
export function parseCsv(text) {
  const src = text.replace(/^﻿/, '');
  const sep = separator(src);
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== '')) rows.push({ line: start, cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') {
        cell += c;
        if (c === '\n') line++;
      } else if (src[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) {
      cells.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      endRow();
      line++;
      start = line;
    } else cell += c;
  }
  if (cell !== '' || cells.length) endRow();
  return { rows, sep };
}

/**
 * Rows → { items, lines } for POST /items/import, or { error: { key, line? } } with an import.* string key.
 * Columns by header name (case and spaces ignored, unknown ones skipped): name, price, barcode, group, tax.
 * Name rules are left to the server.
 */
export function toItems({ rows, sep }) {
  if (rows.length === 0) return { error: { key: 'import.empty' } };
  const head = rows[0].cells.map((c) => c.trim().toLowerCase());
  const col = Object.fromEntries(['name', 'price', 'barcode', 'group', 'tax'].map((k) => [k, head.indexOf(k)]));
  if (col.name < 0 || col.price < 0) return { error: { key: 'import.noHeader', line: rows[0].line } };
  const data = rows.slice(1);
  if (data.length === 0) return { error: { key: 'import.empty' } };
  if (data.length > MAX_ROWS) return { error: { key: 'import.tooMany' } };
  const get = (cells, k) => (col[k] < 0 ? '' : (cells[col[k]] ?? '').trim());
  const items = [];
  for (const { line, cells } of data) {
    // With ';' a comma is the decimal mark ("0,85"), not a thousands mark.
    const price = parseFils(sep === ';' ? get(cells, 'price').replace(',', '.') : get(cells, 'price'));
    if (price === null) return { error: { key: 'import.badPrice', line } };
    const taxText = get(cells, 'tax');
    const tax = taxText === '' ? null : parseBp(sep === ';' ? taxText.replace(',', '.') : taxText);
    if (taxText !== '' && tax === null) return { error: { key: 'import.badTax', line } };
    items.push({
      name: get(cells, 'name'), category: get(cells, 'group') || null, priceFils: price, taxRateBp: tax,
      barcode: toLatinDigits(get(cells, 'barcode')) || null,
    });
  }
  return { items, lines: data.map((r) => r.line) };
}
