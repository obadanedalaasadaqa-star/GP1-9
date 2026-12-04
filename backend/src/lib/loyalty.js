// Pure rules for per-business loyalty (Phase 18): the earn rule, the reward body
// check and the credit a reward is worth. No DB. Money is integer fils.
const { isPlainObject, UUID_RE } = require('./posItems');

const APPROVAL_MINUTES = 5;
const MAX_COST = 1_000_000;
const MAX_VALUE_FILS = 100_000_000;

const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const BAD = { error: 'Invalid request.' };
const POINTS_BAD = { error: 'Points must be a whole number from 1 to 1,000,000.' };
const VALUE_BAD = { error: 'Value must be between 0.001 and 100,000 JD.' };

/** { data: { loyaltyEarnPoints?, loyaltyEarnPerJd? } } from a PATCH /business body (keys present only), or { error }. */
function parseEarnRule(body) {
  const data = {};
  if (body.loyaltyEarnPoints !== undefined) {
    if (!isInt(body.loyaltyEarnPoints, 0, 1000)) return { error: 'Points per step must be from 0 to 1,000.' };
    data.loyaltyEarnPoints = body.loyaltyEarnPoints;
  }
  if (body.loyaltyEarnPerJd !== undefined) {
    if (!isInt(body.loyaltyEarnPerJd, 1, 1000)) return { error: 'The JD step must be from 1 to 1,000.' };
    data.loyaltyEarnPerJd = body.loyaltyEarnPerJd;
  }
  return { data };
}

/** Points a paid total earns: floor(total / (perJd JD)) * points. The pay SQL repeats this on the locked business row. */
const earnedPoints = (totalFils, rule) => Math.floor(totalFils / (rule.loyaltyEarnPerJd * 1000)) * rule.loyaltyEarnPoints;

/**
 * POST (partial: false) or PATCH (partial: true) /rewards body. { data } or { error }.
 * Create: { kind: 'credit', pointsCost, valueFils } or { kind: 'item', pointsCost, itemId }.
 * Patch: any of { pointsCost, valueFils, active } (the route refuses valueFils on an item reward).
 */
function parseReward(body, { partial = false } = {}) {
  const allowed = partial ? ['pointsCost', 'valueFils', 'active'] : ['kind', 'pointsCost', 'valueFils', 'itemId'];
  if (!isPlainObject(body) || Object.keys(body).some((k) => !allowed.includes(k))) return BAD;
  const data = {};
  if (!partial || body.pointsCost !== undefined) {
    if (!isInt(body.pointsCost, 1, MAX_COST)) return POINTS_BAD;
    data.pointsCost = body.pointsCost;
  }
  if (partial) {
    if (body.valueFils !== undefined) {
      if (!isInt(body.valueFils, 1, MAX_VALUE_FILS)) return VALUE_BAD;
      data.valueFils = body.valueFils;
    }
    if (body.active !== undefined) {
      if (typeof body.active !== 'boolean') return BAD;
      data.active = body.active;
    }
    return Object.keys(data).length ? { data } : { error: 'Nothing to change.' };
  }
  if (body.kind === 'credit') {
    if (body.itemId !== undefined) return BAD;
    if (!isInt(body.valueFils, 1, MAX_VALUE_FILS)) return VALUE_BAD;
    return { data: { ...data, kind: 'credit', valueFils: body.valueFils, itemId: null } };
  }
  if (body.kind === 'item') {
    if (body.valueFils !== undefined) return BAD;
    if (typeof body.itemId !== 'string' || !UUID_RE.test(body.itemId)) return { error: 'Choose an item.' };
    return { data: { ...data, kind: 'item', valueFils: null, itemId: body.itemId.toLowerCase() } };
  }
  return BAD;
}

// Round half up of a / b for non-negative integers (as in posBill.js).
const divRound = (a, b) => Math.floor((2 * a + b) / (2 * b));

/**
 * What a reward takes off the bill after tax, in fils. credit: its value. item: one unit at the
 * bill's price, tax included. item: { priceFils, taxRateBp (null = the business rate) }.
 */
function rewardCredit(reward, item, business) {
  if (reward.kind === 'credit') return reward.valueFils;
  const bp = item.taxRateBp ?? business.taxRateBp;
  return business.pricesIncludeTax ? item.priceFils : item.priceFils + divRound(item.priceFils * bp, 10000);
}

/** A rewards row (joined with its item as itemName, itemPriceFils, itemActive) as the API shows it. */
const presentReward = (r) => ({
  id: r.id,
  kind: r.kind,
  pointsCost: r.pointsCost,
  valueFils: r.valueFils ?? null,
  item: r.itemId ? { id: r.itemId, name: r.itemName, priceFils: r.itemPriceFils, active: r.itemActive } : null,
  active: r.active,
});

module.exports = { APPROVAL_MINUTES, parseEarnRule, earnedPoints, parseReward, rewardCredit, presentReward };
