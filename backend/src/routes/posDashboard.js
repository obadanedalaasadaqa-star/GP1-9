// The owner's dashboard (Phase 19), plus the cash count and the sales export (Extra 3). Mounted by posRoutes after
// posAuth. Every query is scoped by req.staff.businessId (S64, S149, S151). Owner only, and rate-limited per staff
// member (S69).
const crypto = require('crypto');
const express = require('express');
const { ready, ownerOnly } = require('../middleware/posAuth');
const { summary, lowStock, salesRows } = require('../lib/dashboardQueries');
const { shape, dashboardBounds } = require('../lib/dashboard');
const { isPlainObject, UUID_RE } = require('../lib/posItems');
const cashQueries = require('../lib/cashQueries');

const BAD_PERIOD = 'Choose a valid period.';
const BAD = { error: 'Invalid request.' };
const BAD_CASH = { error: 'Enter the cash as an amount from 0 to 100,000 JD.' };
const COUNT_KEYS = ['clientId', 'from', 'lastNumber', 'openingFils', 'countedFils', 'expectedFils'];
const MAX_CASH_FILS = 100_000_000;
const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

// `from` is always checked as a period start (it is the start of the owner's day), even when an earlier count exists.
const fromDate = (raw) => (typeof raw === 'string' ? dashboardBounds(`${raw},${new Date().toISOString()}`)?.[0] ?? null : null);

module.exports = function posDashboardRoutes(limiters, { handle, posCaps }) {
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

  // GET /api/pos/cash-counts?from=<iso> — the figures the next count starts from, and the last 30 counts.
  router.get('/cash-counts', ready, ownerOnly, limiters.posDashboard, handle('cash-counts', async (req, res) => {
    const from = fromDate(req.query.from);
    if (!from) return res.status(400).json({ error: BAD_PERIOD });
    const bid = req.staff.businessId;
    const [current, counts] = await Promise.all([cashQueries.current(bid, from), cashQueries.list(bid)]);
    res.json({ current, counts });
  }));

  // POST /api/pos/cash-counts — { clientId, from, lastNumber, openingFils, countedFils, expectedFils }. 201 { count },
  // the same clientId again 200 { count, replayed: true }, 409 count_changed when the cash or the last count moved.
  router.post('/cash-counts', ready, ownerOnly, limiters.posDashboard, handle('cash-counts', async (req, res) => {
    const b = req.body;
    if (!isPlainObject(b) || COUNT_KEYS.some((k) => b[k] === undefined) || Object.keys(b).some((k) => !COUNT_KEYS.includes(k))) {
      return res.status(400).json(BAD);
    }
    const from = fromDate(b.from);
    if (typeof b.clientId !== 'string' || !UUID_RE.test(b.clientId) || !from || !isInt(b.lastNumber, 0, 2147483647)
      || !Number.isSafeInteger(b.expectedFils) || typeof b.openingFils !== 'number' || typeof b.countedFils !== 'number') {
      return res.status(400).json(BAD);
    }
    if (!isInt(b.openingFils, 0, MAX_CASH_FILS) || !isInt(b.countedFils, 0, MAX_CASH_FILS)) return res.status(400).json(BAD_CASH);
    const bid = req.staff.businessId;
    const clientId = b.clientId.toLowerCase();
    const saved = await cashQueries.save({
      bid, staffId: req.staff.id, id: crypto.randomUUID(), clientId, from, lastNumber: b.lastNumber,
      openingFils: b.openingFils, countedFils: b.countedFils, expectedFils: b.expectedFils,
    });
    // The replay lookup comes after the locked statement, so a retry is never answered as count_changed.
    const count = await cashQueries.byClientId(bid, clientId);
    if (count && saved) return res.status(201).json({ count });
    if (count) return res.status(200).json({ count, replayed: true });
    res.status(409).json({
      error: 'Sales changed while you were counting. Check the expected cash again.', code: 'count_changed',
      current: await cashQueries.current(bid, from),
    });
  }));

  // GET /api/pos/sales-export?bounds=<from>,<to> — rows for the till's CSV: no customer data, no ids.
  router.get('/sales-export', ready, ownerOnly, limiters.posDashboard, handle('sales-export', async (req, res) => {
    const bounds = dashboardBounds(req.query.bounds);
    if (!bounds) return res.status(400).json({ error: BAD_PERIOD });
    const cap = posCaps.exportRows;
    const rows = await salesRows(req.staff.businessId, bounds[0], bounds[1], cap);
    if (rows.length > cap) {
      return res.status(409).json({ error: 'Too many sales for one file. Choose a shorter period.', code: 'too_many' });
    }
    res.json({ rows: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
  }));

  return router;
};
