import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeTotals } from '../src/lib/totals.js';

// The same vectors as the server's posBill tests (D7).
const vectors = JSON.parse(readFileSync(new URL('../../tests/fixtures/bill-totals.json', import.meta.url), 'utf8'));

for (const v of vectors) {
  test(`totals: ${v.name}`, () => {
    const lines = v.lines.map((l) => ({ qty: l.qty, priceFils: l.priceFils, taxRateBp: l.taxRateBp, voided: l.voided }));
    assert.deepEqual(computeTotals(lines, { taxRateBp: v.businessTaxBp, pricesIncludeTax: v.pricesIncludeTax }, v.creditFils ?? 0), v.expected);
  });
}
