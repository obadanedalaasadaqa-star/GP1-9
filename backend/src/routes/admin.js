const express = require('express');
const prisma = require('../lib/prisma');
const adminAuth = require('../middleware/adminAuth');
const storeAuth = require('../middleware/storeAuth');
const { UUID_RE } = require('../lib/posItems');
const { summary, lowStock } = require('../lib/dashboardQueries');
const { shape, dashboardBounds } = require('../lib/dashboard');

const STATUSES = ['pending', 'active', 'suspended'];
// to → the statuses it may come from.
const ALLOWED_FROM = { active: ['pending', 'suspended'], suspended: ['pending', 'active'] };

// The Nexus team's page (/pos/admin): list businesses, approve, suspend.
// Router factory: every createApp() gets its own router and limiters.
module.exports = function adminRoutes(limiters) {
  const router = express.Router();
  router.use(limiters.adminKey, adminAuth);

  // GET /api/admin/me
  router.get('/me', (req, res) => res.json({ admin: req.admin }));

  // GET /api/admin/businesses?status= — newest first, at most 200.
  router.get('/businesses', async (req, res) => {
    const status = req.query.status ?? 'pending';
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status.' });
    try {
      const businesses = await prisma.$queryRaw`
        SELECT b.id, b.code, b.name, b.type, b.category, b.specialty, b.status, b."createdAt", b."statusChangedAt",
               o."firstName" || ' ' || o."lastName" AS "ownerName", o.email AS "ownerEmail",
               COALESCE(o."emailVerified", false) AS "ownerVerified",
               (SELECT count(*)::int FROM nexus_catalog_items i WHERE i."businessId" = b.id) AS "itemCount"
          FROM nexus_businesses b
          LEFT JOIN nexus_business_staff o ON o."businessId" = b.id AND o.role = 'owner'
         WHERE b.status = ${status}
         ORDER BY b."createdAt" DESC, b.id
         LIMIT 200`;
      res.json({ businesses });
    } catch (err) {
      console.error('[admin/businesses] failed', err?.code ?? err?.name);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // GET /api/admin/businesses/:id/dashboard?bounds=<from>,<to> — the owner's dashboard for any business,
  // read-only. The id comes only from the path (S97). The limiter runs first so 404s and 400s count (S99).
  router.get('/businesses/:id/dashboard', limiters.adminDashboard, async (req, res) => {
    const { id } = req.params;
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Business not found.' });
    const bounds = dashboardBounds(req.query.bounds);
    if (!bounds) return res.status(400).json({ error: 'Choose a valid period.' });
    const [from, to] = bounds;
    try {
      const [business] = await prisma.$queryRaw`
        SELECT id, code, name, type, category, specialty, status, "createdAt"
          FROM nexus_businesses WHERE id = ${id}`;
      if (!business) return res.status(404).json({ error: 'Business not found.' });
      const [rows, low] = await Promise.all([summary(id, from, to), lowStock(id)]);
      console.log(`[admin] ${req.admin.id} view ${id}`);
      res.json({ business, ...shape(rows, low, from, to) });
    } catch (err) {
      console.error('[admin/dashboard] failed', err?.code ?? err?.name);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // POST /api/admin/businesses/:id/status — { status: 'active' | 'suspended' }.
  // The allowed move and "owner verified" are checked in the WHERE of one
  // UPDATE, so a race can't approve an unverified business (S14).
  router.post('/businesses/:id/status', async (req, res) => {
    const to = req.body?.status;
    const { id } = req.params;
    if (!Object.hasOwn(ALLOWED_FROM, to ?? '')) return res.status(400).json({ error: "This status change isn't allowed." });
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Business not found.' });
    try {
      const rows = await prisma.$queryRaw`
        WITH prev AS (SELECT id, status FROM nexus_businesses WHERE id = ${id} FOR UPDATE)
        UPDATE nexus_businesses b
           SET status = ${to}, "statusChangedAt" = NOW(), "statusChangedBy" = ${req.admin.id}, "updatedAt" = NOW()
          FROM prev
         WHERE b.id = prev.id AND prev.status = ANY(${ALLOWED_FROM[to]}::text[])
           AND (${to} <> 'active' OR prev.status <> 'pending' OR EXISTS (
                 SELECT 1 FROM nexus_business_staff
                  WHERE "businessId" = b.id AND role = 'owner' AND "emailVerified"))
        RETURNING b.id, b.code, b.name, b.type, b.category, b.specialty, b.status, b."statusChangedAt", prev.status AS "from", b."storeId"`;
      if (rows[0]) {
        const { from, storeId, ...business } = rows[0];
        storeAuth.forget(storeId); // a suspension or approval applies to the receipt API at once (S107)
        console.log(`[admin] ${req.admin.id} ${id} ${from}->${to}`);
        return res.json({ business });
      }
      const now = await prisma.$queryRaw`
        SELECT b.status, EXISTS (SELECT 1 FROM nexus_business_staff
                                  WHERE "businessId" = b.id AND role = 'owner' AND "emailVerified") AS verified
          FROM nexus_businesses b WHERE b.id = ${id}`;
      if (!now[0]) return res.status(404).json({ error: 'Business not found.' });
      if (to === 'active' && now[0].status === 'pending' && !now[0].verified) {
        return res.status(409).json({ error: "The owner hasn't verified their email yet." });
      }
      res.status(400).json({ error: "This status change isn't allowed." });
    } catch (err) {
      console.error('[admin/status] failed', err?.code ?? err?.name);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  return router;
};
