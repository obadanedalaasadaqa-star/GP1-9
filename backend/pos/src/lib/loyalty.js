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
 * What the reward's item is worth as a bill line: one unit at the line's price after discounts (rule 6),
 * floor(net / qty). nets: the bill's netFils per line (computeTotals), or none for the full price. undefined when there is no such line.
 */
export function rewardItem(reward, lines, nets) {
  const at = reward.kind === 'item' ? lines.findLastIndex((l) => !l.voided && l.itemId === reward.item?.id && l.qty >= 1) : -1;
  if (at < 0) return undefined;
  const l = lines[at];
  return { priceFils: nets ? Math.floor(nets[at] / l.qty) : l.priceFils, taxRateBp: l.taxRateBp };
}

/**
 * 'ok' | 'item_missing' | 'short' | 'too_big' | 'no_value'. grossFils: the bill's total before any reward.
 * Matches the server's refusals (reward_item_missing, points_short, reward_too_big, reward_no_value).
 */
export function rewardState(reward, { points, lines, grossFils, business, nets }) {
  const item = rewardItem(reward, lines, nets);
  if (reward.kind === 'item' && !item) return 'item_missing';
  if (points < reward.pointsCost) return 'short';
  const credit = rewardCredit(reward, item ?? {}, business);
  if (reward.kind === 'item' && credit < 1) return 'no_value';
  if (credit > grossFils) return 'too_big';
  return 'ok';
}
