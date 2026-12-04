// The till's side of loyalty rewards (Phase 18): the mirror of the server's rewardCredit
// (backend/src/lib/loyalty.js) and whether a reward can be offered on this bill. Integer fils.

// Round half up of a / b for non-negative integers.
const divRound = (a, b) => Math.floor((2 * a + b) / (2 * b));

/** What a reward takes off after tax. item: { priceFils, taxRateBp (null = the business rate) } (the bill's line). */
export function rewardCredit(reward, item, { taxRateBp, pricesIncludeTax }) {
  if (reward.kind === 'credit') return reward.valueFils;
  const bp = item.taxRateBp ?? taxRateBp;
  return pricesIncludeTax ? item.priceFils : item.priceFils + divRound(item.priceFils * bp, 10000);
}

/** The newest live line of at least one whole unit of the reward's item (S53), or undefined. */
export const rewardLine = (reward, lines) => lines.findLast((l) => !l.voided && l.itemId === reward.item?.id && l.qty >= 1);

/**
 * 'ok' | 'item_missing' | 'short' | 'too_big'. grossFils: the bill's total before any reward.
 * Matches the server's refusals (reward_item_missing, points_short, reward_too_big).
 */
export function rewardState(reward, { points, lines, grossFils, business }) {
  const line = reward.kind === 'item' ? rewardLine(reward, lines) : null;
  if (reward.kind === 'item' && !line) return 'item_missing';
  if (points < reward.pointsCost) return 'short';
  if (rewardCredit(reward, line ?? {}, business) > grossFils) return 'too_big';
  return 'ok';
}
