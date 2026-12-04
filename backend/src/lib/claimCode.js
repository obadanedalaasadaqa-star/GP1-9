// Claim codes for printed POS receipts (Phase 17). The code is derived from
// the bill id with a key of its own, so only the SHA-256 hash is stored and a
// reprint re-derives the same code. 10 characters of the 30-letter business
// code alphabet = about 49 bits.
const crypto = require('crypto');
const { BUSINESS_CODE_ALPHABET } = require('./storeKeys');

// Q2: a code works for 30 days after the bill was paid. The SQL gets it as a parameter.
const CLAIM_WINDOW_DAYS = 30;
const LEN = 10;
const CODE_RE = /^NXC-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;

// Its own key (S37): never staffKey(), challengeKey() or the raw secret.
function claimKey() {
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update('nexus-pos-claim').digest();
}

/** NXC-XXXXX-XXXXX for a bill id. */
function claimCodeFor(billId) {
  const mac = crypto.createHmac('sha256', claimKey()).update(String(billId)).digest();
  let n = mac.readBigUInt64BE(0); // 64 bits, base 30 twice over for 10 digits: bias is below 1e-4
  const base = BigInt(BUSINESS_CODE_ALPHABET.length);
  let out = '';
  for (let i = 0; i < LEN; i++) {
    out += BUSINESS_CODE_ALPHABET[Number(n % base)];
    n /= base;
  }
  return `NXC-${out.slice(0, 5)}-${out.slice(5)}`;
}

const ARABIC_DIGITS = /[٠-٩]/g;
const PERSIAN_DIGITS = /[۰-۹]/g;

/** The code in NXC-XXXXX-XXXXX form for typed or scanned text, or null. */
function normalizeClaimCode(text) {
  if (typeof text !== 'string' || text.length > 40) return null;
  let t = text.replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(PERSIAN_DIGITS, (d) => String(d.charCodeAt(0) - 0x6F0))
    .toUpperCase().replace(/[\s-]/g, '');
  if (t.length === LEN + 3 && t.startsWith('NXC')) t = t.slice(3);
  if (t.length !== LEN) return null;
  const code = `NXC-${t.slice(0, 5)}-${t.slice(5)}`;
  return CODE_RE.test(code) ? code : null;
}

const hashClaimCode = (code) => crypto.createHash('sha256').update(code).digest('hex');

module.exports = { CLAIM_WINDOW_DAYS, claimCodeFor, normalizeClaimCode, hashClaimCode, claimKey };
