// The till's mirror of the server's priceBill (backend/src/lib/posBill.js); both
// run the vectors in backend/tests/fixtures/bill-totals.json. Integer fils only.
export const MAX_FILS = 100_000_000;

// Round half up of a / b for non-negative integers.
const divRound = (a, b) => Math.floor((2 * a + b) / (2 * b));

/** lines: [{ qty, priceFils, taxRateBp (null = the business rate), voided }] */
export function computeTotals(lines, { taxRateBp, pricesIncludeTax }, discountFils = 0) {
  let subtotalFils = 0;
  let taxFils = 0;
  for (const l of lines) {
    if (l.voided) continue;
    const total = l.qty * l.priceFils;
    const bp = l.taxRateBp ?? taxRateBp;
    subtotalFils += total;
    taxFils += pricesIncludeTax ? divRound(total * bp, 10000 + bp) : divRound(total * bp, 10000);
  }
  // A points reward comes off AFTER tax, so taxFils is unchanged.
  return { subtotalFils, taxFils, totalFils: (pricesIncludeTax ? subtotalFils : subtotalFils + taxFils) - discountFils };
}
