// The owner's dashboard (Phase 19). Mounted by posRoutes after posAuth. Every query is scoped by
// req.staff.businessId (S64). Owner only, and rate-limited per staff member (S69).
const express = require('express');
const { ready, ownerOnly } = require('../middleware/posAuth');
const { parseBounds } = require('../lib/stats');
const { summary, lowStock } = require('../lib/dashboardQueries');
const { shape } = require('../lib/dashboard');

const MAX_SPAN_MS = 400 * 86_400_000;
const BAD_PERIOD = 'Choose a valid period.';

module.exports = function posDashboardRoutes(limiters, { handle }) {
  const router = express.Router();

  // GET /api/pos/dashboard?bounds=<from>,<to> — two ISO instants, at most 400 days apart.
  router.get('/dashboard', ready, ownerOnly, limiters.posDashboard, handle('dashboard', async (req, res) => {
    const parsed = parseBounds(req.query.bounds);
    if (parsed.error || parsed.bounds.length !== 2 || parsed.bounds[1] - parsed.bounds[0] > MAX_SPAN_MS) {
      return res.status(400).json({ error: BAD_PERIOD });
    }
    const [from, to] = parsed.bounds;
    const bid = req.staff.businessId;
    const [rows, low] = await Promise.all([summary(bid, from, to), lowStock(bid)]);
    res.json(shape(rows, low, from, to));
  }));

  return router;
};
