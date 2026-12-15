import { toLatinDigits } from './digits.js';

const group = (n) => n.toLocaleString('en-US');

// Whole number with thousands commas and a real minus sign: -3 → "−3".
export const formatInt = (n) => (n < 0 ? `−${group(-n)}` : group(n || 0));

// Signed for the stock history: +5 / −2.
export const formatSigned = (n) => (n > 0 ? `+${group(n)}` : formatInt(n));

// 1250 fils → "1.250".
export function formatFils(fils) {
  const a = Math.abs(fils);
  const s = `${group(Math.trunc(a / 1000))}.${String(a % 1000).padStart(3, '0')}`;
  return fils < 0 ? `−${s}` : s;
}

// For the cash difference: +0.250 / −0.750 / 0.000.
export const formatFilsSigned = (fils) => (fils > 0 ? `+${formatFils(fils)}` : formatFils(fils));

// "1.25" with up to `places` decimals → integer in 10^-places units, no float maths.
// Returns null for anything else.
export function parseDecimal(text, places) {
  const s = toLatinDigits(text).trim().replace(/٫/g, '.').replace(/,/g, '');
  const m = /^(\d{0,9})(?:\.(\d*))?$/.exec(s);
  if (!m || (m[1] === '' && !m[2]) || (m[2] && m[2].length > places)) return null;
  return Number(m[1] || '0') * 10 ** places + Number((m[2] || '').padEnd(places, '0'));
}

export const parseFils = (text) => parseDecimal(text, 3);
// Percent → basis points: "16" → 1600, "7.5" → 750.
export const parseBp = (text) => parseDecimal(text, 2);
// 1600 → "16", 750 → "7.5".
export const formatBp = (bp) => String(bp / 100);
// Thousandths → whole units for display (stock is whole units in this phase).
export const milliToUnits = (m) => Math.trunc(m / 1000);
