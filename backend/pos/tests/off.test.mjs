import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offLink } from '../src/lib/off.js';

test('a digit code gets the Open Food Facts link', () => {
  assert.equal(offLink('3017624010701'), 'https://world.openfoodfacts.org/product/3017624010701');
  assert.equal(offLink('12345678'), 'https://world.openfoodfacts.org/product/12345678');
});

test('anything else gets no link (S112)', () => {
  for (const v of ['1234567', '123456789012345', 'x/../?y', '123#4', '12345678\n', '', null, undefined, 3017624010701]) {
    assert.equal(offLink(v), null, String(v));
  }
});
