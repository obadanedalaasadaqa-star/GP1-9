// POS rewards (Phase 18): the owner adds, edits and archives what a business's points buy; staff read the
// active ones. Mounted by posRoutes after posAuth. Every query is scoped by req.staff.businessId (S7).
const express = require('express');
const prisma = require('../lib/prisma');
const { ready, ownerOnly } = require('../middleware/posAuth');
const { UUID_RE } = require('../lib/posItems');
const { parseReward, presentReward } = require('../lib/loyalty');
const loyaltyQueries = require('../lib/loyaltyQueries');

const REWARD_404 = 'Reward not found.';

module.exports = function posRewardRoutes({ posCaps, handle }) {
  const router = express.Router();

  // GET /api/pos/rewards[?all=1] — all=1 (owner only) adds archived rewards.
  router.get('/rewards', ready, handle('rewards', async (req, res) => {
    const all = req.query.all === '1';
    if (all && req.staff.role !== 'owner') return res.status(403).json({ error: 'Only the owner can do this.' });
    const rows = await loyaltyQueries.listRewards(req.staff.businessId, all);
    res.json({ rewards: rows.map(presentReward) });
  }));

  // POST /api/pos/rewards — { kind: 'credit', pointsCost, valueFils } or { kind: 'item', pointsCost, itemId }
  router.post('/rewards', ready, ownerOnly, handle('rewards/add', async (req, res) => {
    const parsed = parseReward(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const d = parsed.data;
    const bid = req.staff.businessId;
    if (d.itemId) {
      const [item] = await prisma.$queryRaw`SELECT 1 AS ok FROM nexus_catalog_items WHERE id = ${d.itemId} AND "businessId" = ${bid} AND active`;
      if (!item) return res.status(404).json({ error: 'Item not found.' });
    }
    const row = await loyaltyQueries.insertReward(bid, d, posCaps.rewards);
    if (!row) return res.status(409).json({ error: 'This business has reached its reward limit.', code: 'reward_cap' });
    res.status(201).json({ reward: presentReward(row) });
  }));

  // PATCH /api/pos/rewards/:id — { pointsCost?, valueFils? (credit only), active? }. Bills already waiting keep their snapshot.
  router.patch('/rewards/:id', ready, ownerOnly, handle('rewards/edit', async (req, res) => {
    const parsed = parseReward(req.body, { partial: true });
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const bid = req.staff.businessId;
    const current = UUID_RE.test(req.params.id) ? await loyaltyQueries.getReward(bid, req.params.id.toLowerCase()) : null;
    if (!current) return res.status(404).json({ error: REWARD_404 });
    if (parsed.data.valueFils !== undefined && current.kind !== 'credit') return res.status(400).json({ error: 'Invalid request.' });
    const row = await loyaltyQueries.updateReward(bid, current.id, parsed.data);
    res.json({ reward: presentReward(row) });
  }));

  return router;
};
