// Phase 18: the pure loyalty rules (D1, D2).
const crypto = require('crypto');
const { earnedPoints, rewardCredit, parseReward, parseEarnRule, presentReward } = require('../../src/lib/loyalty');

describe('earnedPoints', () => {
  const rule = (p, j) => ({ loyaltyEarnPoints: p, loyaltyEarnPerJd: j });
  test('steps, floor, zero rate and the largest bill', () => {
    expect(earnedPoints(7500, rule(2, 1))).toBe(14);
    expect(earnedPoints(7500, rule(1, 5))).toBe(1);
    expect(earnedPoints(4999, rule(1, 5))).toBe(0);
    expect(earnedPoints(100000, rule(0, 1))).toBe(0);
    expect(earnedPoints(100_000_000, rule(1000, 1))).toBe(100_000_000);
  });
});

describe('rewardCredit', () => {
  const item = { priceFils: 1250, taxRateBp: null };
  test('credit is its value; an item is one unit, tax included', () => {
    expect(rewardCredit({ kind: 'credit', valueFils: 2000 }, null, { taxRateBp: 1600, pricesIncludeTax: true })).toBe(2000);
    expect(rewardCredit({ kind: 'item' }, item, { taxRateBp: 1600, pricesIncludeTax: true })).toBe(1250);
    expect(rewardCredit({ kind: 'item' }, item, { taxRateBp: 1600, pricesIncludeTax: false })).toBe(1450);
  });
});

describe('parseReward / parseEarnRule', () => {
  const id = crypto.randomUUID();
  test('create', () => {
    expect(parseReward({ kind: 'credit', pointsCost: 10, valueFils: 1000 }).data).toMatchObject({ kind: 'credit', itemId: null });
    expect(parseReward({ kind: 'item', pointsCost: 5, itemId: id }).data).toMatchObject({ kind: 'item', valueFils: null });
    for (const b of [{ kind: 'credit', pointsCost: 0, valueFils: 1 }, { kind: 'credit', pointsCost: 1_000_001, valueFils: 1 },
      { kind: 'credit', pointsCost: 1.5, valueFils: 1 }, { kind: 'credit', pointsCost: 1, valueFils: 0 },
      { kind: 'credit', pointsCost: 1, valueFils: 100_000_001 }, { kind: 'item', pointsCost: 1 },
      { kind: 'item', pointsCost: 1, itemId: id, valueFils: 5 }, { kind: 'credit', pointsCost: 1, valueFils: 5, itemId: id },
      { kind: 'x', pointsCost: 1 }, { kind: 'credit', pointsCost: 1, valueFils: 5, active: false }, null, []]) {
      expect(parseReward(b).error).toBeDefined();
    }
  });
  test('patch', () => {
    expect(parseReward({ active: false }, { partial: true }).data).toEqual({ active: false });
    expect(parseReward({}, { partial: true }).error).toBe('Nothing to change.');
    expect(parseReward({ kind: 'credit' }, { partial: true }).error).toBeDefined();
    expect(parseReward({ pointsCost: 0 }, { partial: true }).error).toBeDefined();
  });
  test('earn rule', () => {
    expect(parseEarnRule({ loyaltyEarnPoints: 0, loyaltyEarnPerJd: 1000 }).data).toEqual({ loyaltyEarnPoints: 0, loyaltyEarnPerJd: 1000 });
    expect(parseEarnRule({ loyaltyEarnPoints: 1001 }).error).toMatch(/0 to 1,000/);
    expect(parseEarnRule({ loyaltyEarnPerJd: 0 }).error).toMatch(/1 to 1,000/);
    expect(parseEarnRule({ loyaltyEarnPerJd: 1.5 }).error).toBeDefined();
  });
  test('presentReward', () => {
    expect(presentReward({ id, kind: 'credit', pointsCost: 1, valueFils: 5, itemId: null, active: true }).item).toBeNull();
  });
});
