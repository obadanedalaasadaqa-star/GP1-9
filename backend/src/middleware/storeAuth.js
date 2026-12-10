const prisma = require('../lib/prisma');
const { hashStoreKey } = require('../lib/storeKeys');

// Valid keys are cached in memory for 60 s, so a receipt needs no extra DB
// round trip for the key. Trade-off: revoking a store (deleting its row)
// takes up to 60 s to apply. Wrong keys and refused businesses are never
// cached. Replacing a key or changing a business status calls forget().
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map(); // apiKeyHash -> { store, at }

// Drop every cached key of a store (S107).
function forget(storeId) {
  for (const [hash, hit] of cache) if (hit.store.id === storeId) cache.delete(hash);
}

// Store routes send the store key in X-Store-Key (kept apart from the user
// JWT in Authorization). Sets req.store = { id, name, category }.
async function storeAuth(req, res, next) {
  const key = req.get('x-store-key');
  if (!key) return res.status(401).json({ error: 'Store key required.' });

  const apiKeyHash = hashStoreKey(key);
  const hit = cache.get(apiKeyHash);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    req.store = hit.store;
    return next();
  }
  cache.delete(apiKeyHash);

  try {
    // A store with no business (Simulator, store:create) passes; a POS business must be active (S105).
    const rows = await prisma.$queryRaw`
      SELECT s.id, s.name, s.category, b.status FROM nexus_stores s
        LEFT JOIN nexus_businesses b ON b."storeId" = s.id WHERE s."apiKeyHash" = ${apiKeyHash}`;
    if (!rows[0]) return res.status(401).json({ error: 'Invalid store key.' });
    const { status, ...store } = rows[0];
    if (status !== null && status !== 'active') {
      return res.status(403).json({ error: 'This business is not approved to send receipts.' });
    }
    cache.set(apiKeyHash, { store, at: Date.now() });
    req.store = store;
  } catch (err) {
    console.error('[storeAuth]', err);
    return res.status(500).json({ error: 'Could not check the store key.' });
  }
  next();
}

module.exports = storeAuth;
storeAuth.forget = forget;
