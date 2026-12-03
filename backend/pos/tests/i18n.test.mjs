import { test } from 'node:test';
import assert from 'node:assert/strict';
import en from '../src/i18n/en.js';
import ar from '../src/i18n/ar.js';

test('en and ar have the same keys', () => {
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
});

test('plural entries are plural in both, with "other"', () => {
  for (const key of Object.keys(en)) {
    assert.equal(typeof en[key], typeof ar[key], key);
    if (typeof en[key] === 'object') {
      assert.ok(en[key].other && ar[key].other, key);
      for (const form of ['zero', 'one', 'two', 'few', 'many']) assert.ok(ar[key][form], `${key}.${form}`);
    }
  }
});

test('placeholders match between languages', () => {
  const marks = (v) => JSON.stringify(v).match(/\{\w+\}/g)?.filter((m, i, a) => a.indexOf(m) === i).sort() ?? [];
  for (const key of Object.keys(en)) {
    if (typeof en[key] === 'object') continue;
    assert.deepEqual(marks(ar[key]), marks(en[key]), key);
  }
});
