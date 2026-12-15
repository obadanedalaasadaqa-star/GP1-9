import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountText, cashForm, cashInit } from '../src/lib/cash.js';

const cur = (over = {}) => ({ lastNumber: 3, sinceAt: '2026-12-15T09:00:00.000Z', openingFils: 357750, salesFils: 320500, refundFils: 12000, ...over });
const edit = (s, field, value, clientId) => cashForm(s, { type: 'edit', field, value, clientId });

test('the form starts from the last counted cash, with no counted cash', () => {
  const s = cashInit(cur(), 'id1');
  assert.deepEqual([s.opening, s.counted, s.clientId, s.lastNumber, s.banner], ['357.750', '', 'id1', 3, null]);
  assert.equal(cashInit(cur({ openingFils: 0, lastNumber: 0 }), 'x').opening, '0.000');
  assert.equal(amountText(100_000_000), '100000.000');
});

test('save, type again, save uses two ids (a second count is never lost to a replay)', () => {
  let s = edit(cashInit(cur(), 'id1'), 'counted', '357.000', 'id2');
  assert.equal(s.clientId, 'id2');
  s = cashForm(s, { type: 'saved', current: cur({ lastNumber: 4, openingFils: 357000 }), clientId: 'id3' });
  assert.equal(s.counted, '');
  assert.equal(s.opening, '357.000');
  assert.equal(s.lastNumber, 4);
  assert.equal(edit(s, 'counted', '10.000', 'id4').clientId, 'id4');
  assert.notEqual(s.clientId, 'id2');
});

test('an edit of either amount gives a new id, and clears the banner', () => {
  let s = cashForm(cashInit(cur(), 'id1'), { type: 'count_changed', current: cur({ salesFils: 1 }), clientId: 'id2' });
  assert.equal(s.banner, 'changed');
  s = edit(s, 'opening', '50.000', 'id3');
  assert.deepEqual([s.clientId, s.banner, s.opening], ['id3', null, '50.000']);
  assert.equal(edit(s, 'counted', '1', 'id4').clientId, 'id4');
});

test('count_changed with the same last count keeps the typed opening and counted cash', () => {
  const s = edit(edit(cashInit(cur(), 'id1'), 'opening', '50.000', 'id2'), 'counted', '9.000', 'id3');
  const n = cashForm(s, { type: 'count_changed', current: cur({ salesFils: 400000 }), clientId: 'id4' });
  assert.deepEqual([n.opening, n.counted, n.banner, n.lastNumber, n.current.salesFils], ['50.000', '9.000', 'changed', 3, 400000]);
});

test('count_changed after another count resets the opening to the new prefill and keeps the counted cash', () => {
  const s = edit(edit(cashInit(cur(), 'id1'), 'opening', '50.000', 'id2'), 'counted', '9.000', 'id3');
  const n = cashForm(s, { type: 'count_changed', current: cur({ lastNumber: 4, openingFils: 77750 }), clientId: 'id4' });
  assert.deepEqual([n.opening, n.counted, n.banner, n.lastNumber], ['77.750', '9.000', 'changedCount', 4]);
});
