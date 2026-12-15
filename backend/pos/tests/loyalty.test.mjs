import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rewardCredit, rewardItem, rewardState } from '../src/lib/loyalty.js';

const biz = { taxRateBp: 1600, pricesIncludeTax: true };
const credit = { kind: 'credit', pointsCost: 10, valueFils: 1000, item: null };
const itemReward = { kind: 'item', pointsCost: 20, valueFils: null, item: { id: 'i1', name: 'Milk', priceFils: 1250 } };
const line = (over = {}) => ({ itemId: 'i1', qty: 1, priceFils: 1250, taxRateBp: null, voided: false, ...over });

test('rewardCredit mirrors the server: credit value, or one unit with tax included', () => {
  assert.equal(rewardCredit(credit, {}, biz), 1000);
  assert.equal(rewardCredit(itemReward, { priceFils: 1250, taxRateBp: null }, biz), 1250);
  assert.equal(rewardCredit(itemReward, { priceFils: 1250, taxRateBp: null }, { ...biz, pricesIncludeTax: false }), 1450);
});

test('rewardState: ok, short, too big, item missing', () => {
  const base = { points: 100, lines: [line()], grossFils: 5000, business: biz };
  assert.equal(rewardState(credit, base), 'ok');
  assert.equal(rewardState(credit, { ...base, points: 9 }), 'short');
  assert.equal(rewardState(credit, { ...base, grossFils: 900 }), 'too_big');
  assert.equal(rewardState(itemReward, base), 'ok');
  assert.equal(rewardState(itemReward, { ...base, lines: [] }), 'item_missing');
  assert.equal(rewardState(itemReward, { ...base, lines: [line({ voided: true })] }), 'item_missing');
});

test('S53: a line under one whole unit does not count as the reward item', () => {
  assert.equal(rewardState(itemReward, { points: 100, lines: [line({ qty: 0.5 })], grossFils: 5000, business: biz }), 'item_missing');
});

test('rule 6: an item reward is one unit at the discounted line price, and a free line has no value', () => {
  const lines = [line({ qty: 2, priceFils: 5000 })];
  const ex = { taxRateBp: 1600, pricesIncludeTax: false };
  const reward = { ...itemReward, item: { ...itemReward.item, id: 'i1' } };
  // 10.000 less a 1.000 discount: floor(9000 / 2) = 4500 a unit, 5220 with 16% tax on top.
  assert.deepEqual(rewardItem(reward, lines, [9000]), { priceFils: 4500, taxRateBp: null });
  assert.equal(rewardCredit(reward, rewardItem(reward, lines, [9000]), ex), 5220);
  assert.equal(rewardItem(reward, lines).priceFils, 5000);
  const base = { points: 100, lines, grossFils: 20000, business: ex };
  assert.equal(rewardState(reward, { ...base, nets: [9000] }), 'ok');
  assert.equal(rewardState(reward, { ...base, nets: [0] }), 'no_value');
  assert.equal(rewardState(reward, { ...base, nets: [1] }), 'no_value'); // floor(1 / 2) = 0
  assert.equal(rewardState(reward, { ...base, nets: [9000], grossFils: 5000 }), 'too_big');
});
