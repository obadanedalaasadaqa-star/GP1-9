import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeTotals, discountFils } from '../src/lib/totals.js';

// The same vectors as the server's posBill tests (D7, Extra 3 A to H).
const vectors = JSON.parse(readFileSync(new URL('../../tests/fixtures/bill-totals.json', import.meta.url), 'utf8'));

for (const v of vectors) {
  test(`totals: ${v.name}`, () => {
    const lines = v.lines.map((l) => ({
      qty: l.qty, priceFils: l.priceFils, taxRateBp: l.taxRateBp, voided: l.voided,
      discount: l.itemDiscountFils ? { kind: 'amount', value: l.itemDiscountFils } : null,
    }));
    const bill = v.billDiscountFils ? { kind: 'amount', value: v.billDiscountFils } : null;
    const got = computeTotals(lines, { taxRateBp: v.businessTaxBp, pricesIncludeTax: v.pricesIncludeTax }, v.creditFils ?? 0, bill);
    // Only the keys the vector states; the older vectors know nothing of discounts.
    assert.deepEqual(Object.fromEntries(Object.keys(v.expected).map((k) => [k, got[k]])), v.expected);
  });
}

test('discountFils: a percent rounds down, an amount is capped at the base, none is 0', () => {
  assert.equal(discountFils({ kind: 'percent', value: 1000 }, 12345), 1234);
  assert.equal(discountFils({ kind: 'percent', value: 10000 }, 777), 777);
  assert.equal(discountFils({ kind: 'amount', value: 5000 }, 3000), 3000);
  assert.equal(discountFils({ kind: 'amount', value: 500 }, 3000), 500);
  assert.equal(discountFils(null, 3000), 0);
});

test('a percent item discount feeds the same maths', () => {
  const lines = [{ qty: 2, priceFils: 5000, taxRateBp: null, voided: false, discount: { kind: 'percent', value: 1000 } }];
  const t = computeTotals(lines, { taxRateBp: 1600, pricesIncludeTax: true });
  assert.equal(t.saleDiscountFils, 1000);
  assert.equal(t.totalFils, 9000);
});
