// The app's side of per-business loyalty (Phase 18): points cards, waiting requests and the customer's
// decision. Every route is the customer's own (authMiddleware: a staff token gets 401, S55).
const express = require('express');
const authMiddleware = require('../middleware/auth');
const { UUID_RE, isPlainObject } = require('../lib/posItems');
const q = require('../lib/loyaltyQueries');

const NOT_FOUND = 'Request not found.';
const SERVER_ERROR = 'Internal server error';

// Router factory, mounted before /api/user so these paths land here.
module.exports = function loyaltyRoutes(limiters) {
  const router = express.Router();
  const guard = [authMiddleware, limiters.loyalty];
  // Async handler with a generic 500; logs the error code only (S40, S55).
  const handle = (tag, fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      console.error(`[loyalty] ${tag} failed`, err?.code ?? err?.name);
      if (!res.headersSent) res.status(500).json({ error: SERVER_ERROR });
    }
  };

  // GET /api/user/loyalty — one card per business where this user has an account.
  router.get('/', ...guard, handle('cards', async (req, res) => {
    res.json({ cards: (await q.listCards(req.userId)).map(q.presentCard) });
  }));

  // GET /api/user/loyalty/:businessId/history — this user's points entries at one business (Extra 4, S168).
  // One 404 for a malformed id, an unknown business and a business with no points account here.
  router.get('/:businessId/history', ...guard, handle('history', async (req, res) => {
    if (!UUID_RE.test(req.params.businessId)) return res.status(404).json({ error: NOT_FOUND });
    const entries = await q.history(req.userId, req.params.businessId.toLowerCase());
    if (!entries) return res.status(404).json({ error: NOT_FOUND });
    res.json({ entries });
  }));

  // GET /api/user/loyalty/requests — this user's waiting, unexpired requests.
  router.get('/requests', ...guard, handle('requests', async (req, res) => {
    res.json({ requests: (await q.listRequests(req.userId)).map(q.presentRequest) });
  }));

  // POST /api/user/loyalty/requests/:id — { approve: true | false }. One body for an unknown id, a bad id and another user's (S55).
  router.post('/requests/:id', ...guard, handle('decide', async (req, res) => {
    const b = req.body;
    if (!isPlainObject(b) || Object.keys(b).length !== 1 || typeof b.approve !== 'boolean') {
      return res.status(400).json({ error: 'Invalid request.' });
    }
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: NOT_FOUND });
    const id = req.params.id.toLowerCase();
    if (await q.decide({ id, userId: req.userId, approve: b.approve })) {
      return res.json({ status: b.approve ? 'approved' : 'declined' });
    }
    // Why nothing was written comes from a re-read after the update, never before it (S49).
    const why = await q.declineReason(id, req.userId);
    if (!why) return res.status(404).json({ error: NOT_FOUND });
    if (why === 'expired') return res.status(409).json({ error: 'This request has expired.', code: 'expired' });
    res.status(409).json({ error: 'This request is no longer open.', code: 'closed' });
  }));

  return router;
};
