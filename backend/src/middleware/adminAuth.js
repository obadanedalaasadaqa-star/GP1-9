const prisma = require('../lib/prisma');
const { hashStoreKey } = require('../lib/storeKeys');

// The Nexus team (Phase 16, S13): X-Admin-Key, looked up by its SHA-256 on
// every request (no cache), so deleting the row revokes the key at once.
// Sets req.admin = { id, name }.
module.exports = async function adminAuth(req, res, next) {
  const key = req.get('x-admin-key');
  if (!key) return res.status(401).json({ error: 'Admin key required.' });
  try {
    const admin = await prisma.platformAdmin.findUnique({
      where: { keyHash: hashStoreKey(key) },
      select: { id: true, name: true },
    });
    if (!admin) return res.status(401).json({ error: 'Invalid admin key.' });
    req.admin = admin;
  } catch (err) {
    console.error('[adminAuth]', err.message);
    return res.status(503).json({ error: 'Could not check the admin key. Try again.' });
  }
  next();
};
