import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rewardCredit, rewardState } from '../src/lib/loyalty.js';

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
