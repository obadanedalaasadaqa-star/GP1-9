import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { refundAmount } from '../src/lib/refund.js';

// The same vectors as the server's posRefund tests (S71): the till and the server must agree to the fil.
const vectors = JSON.parse(readFileSync(new URL('../../tests/fixtures/refund-amounts.json', import.meta.url), 'utf8'));

for (const v of vectors) {
  test(`refund: ${v.name}`, () => {
    assert.deepEqual(refundAmount(v.bill, v.lines, v.req), v.expect);
  });
}
