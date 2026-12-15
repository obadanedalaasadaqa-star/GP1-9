// Writing a CSV (the sales export; lib/csv.js reads one). The way Excel wants it: UTF-8 with a BOM (so Arabic survives), commas, CRLF, RFC 4180 quoting (Extra 3, #28).
// Text cells that start like a formula get a leading ' so a spreadsheet never runs them (CSV injection).
// Amounts go through raw(): written as they are, never escaped, so a spreadsheet can add them up.

/** A cell that is written as it is: for amounts like -1.250. */
export const raw = (text) => ({ raw: String(text) });

/** Fils as a plain decimal for a spreadsheet: 1250 → "1.250", -1250 → "-1.250" (no commas, ASCII minus). */
export const filsCell = (fils) => raw(`${fils < 0 ? '-' : ''}${Math.trunc(Math.abs(fils) / 1000)}.${String(Math.abs(fils) % 1000).padStart(3, '0')}`);

const quote = (s) => (/[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
// shortcut: this also marks a name that starts with a plain minus, e.g. "-5 off"; harmless, and the safe side.
const text = (v) => quote(/^[=+\-@\t\r\n]/.test(v) ? `'${v}` : v);

/** rows: arrays of strings (text) or raw() cells; null and undefined are empty. */
export const toCsv = (rows) => `﻿${rows.map((r) => r.map((c) => (c == null ? '' : typeof c === 'object' ? quote(c.raw) : text(String(c)))).join(',')).join('\r\n')}\r\n`;
