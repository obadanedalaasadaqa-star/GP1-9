// The owner's dashboard (Phase 19). Mounted by posRoutes after posAuth. Every query is scoped by
// req.staff.businessId (S64). Owner only, and rate-limited per staff member (S69).
const express = require('express');
const { ready, ownerOnly } = require('../middleware/posAuth');
const { summary, lowStock } = require('../lib/dashboardQueries');
const { shape, dashboardBounds } = require('../lib/dashboard');

const BAD_PERIOD = 'Choose a valid period.';

module.exports = function posDashboardRoutes(limiters, { handle }) {
  const router = express.Router();

  // GET /api/pos/dashboard?bounds=<from>,<to> — two ISO instants, at most 400 days apart.
  router.get('/dashboard', ready, ownerOnly, limiters.posDashboard, handle('dashboard', async (req, res) => {
    const bounds = dashboardBounds(req.query.bounds);
    if (!bounds) return res.status(400).json({ error: BAD_PERIOD });
    const [from, to] = bounds;
    const bid = req.staff.businessId;
    const [rows, low] = await Promise.all([summary(bid, from, to), lowStock(bid)]);
    res.json(shape(rows, low, from, to));
  }));

  return router;
};
