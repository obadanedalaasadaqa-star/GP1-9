import { test } from 'node:test';
import assert from 'node:assert/strict';
import { periodStart } from '../src/lib/period.js';

const ymd = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours()];

test('today starts at local midnight', () => {
  assert.deepEqual(ymd(periodStart('today', new Date(2026, 11, 4, 15, 30))), [2026, 12, 4, 0]);
});

test('the week starts on the most recent Saturday (Friday 4 Dec 2026 -> Saturday 28 Nov)', () => {
  assert.deepEqual(ymd(periodStart('week', new Date(2026, 11, 4, 15, 30))), [2026, 11, 28, 0]);
  assert.deepEqual(ymd(periodStart('week', new Date(2026, 11, 5, 1))), [2026, 12, 5, 0]); // a Saturday is its own start
});

test('the month starts on the 1st', () => {
  assert.deepEqual(ymd(periodStart('month', new Date(2026, 11, 20))), [2026, 12, 1, 0]);
});
