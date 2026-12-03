const crypto = require('crypto');

// Store keys: "nxs_sk_" + 48 hex chars (192 random bits). Only the SHA-256
// hash is stored. A fast hash is fine here because the key is random, not a
// human password, and it lets us look the store up by hash (unique index).
function generateStoreKey() {
  return `nxs_sk_${crypto.randomBytes(24).toString('hex')}`;
}

function hashStoreKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

// POS business codes (Phase 16, S24): 6 random characters with no look-alikes
// (no 0/O, 1/I/L, U). An identifier for sign-in, not a secret.
const BUSINESS_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
function generateBusinessCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += BUSINESS_CODE_ALPHABET[crypto.randomInt(BUSINESS_CODE_ALPHABET.length)];
  return code;
}

module.exports = { generateStoreKey, hashStoreKey, generateBusinessCode, BUSINESS_CODE_ALPHABET };
