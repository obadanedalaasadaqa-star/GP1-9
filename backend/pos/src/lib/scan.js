// What a scanned or typed line is (plan 4.1). One function; the camera and the gun both use it.
import { hasArabicLetters, toLatinDigits } from './digits.js';

const CUSTOMER = /^(NEXUS:|NXS-[A-Z0-9]{5}-[A-Z0-9]{5}$)/i;
// shortcut: a code is 3-64 letters, digits or dashes with a digit in it; a word like "milk" is a name search. Upgrade if a store uses digit-free barcodes.
const BARCODE = /^(?=.*\d)[A-Za-z0-9._-]{3,64}$/;

/** { kind: 'empty' | 'arabic' | 'multiplier' | 'customer' | 'claim' | 'barcode' | 'text', ... } */
export function parseScan(raw) {
  const text = toLatinDigits(raw).trim();
  if (!text) return { kind: 'empty' };
  if (hasArabicLetters(text)) return { kind: 'arabic' };
  const mult = /^(\d{1,4})\s*[*×]$/.exec(text);
  if (mult) {
    const qty = Number(mult[1]);
    return qty >= 1 && qty <= 9999 ? { kind: 'multiplier', qty } : { kind: 'empty' };
  }
  if (CUSTOMER.test(text)) return { kind: 'customer', code: text };
  if (/^NXC-/i.test(text)) return { kind: 'claim' }; // a claim code means nothing at the till
  if (BARCODE.test(text)) return { kind: 'barcode', code: text };
  return { kind: 'text', text };
}
