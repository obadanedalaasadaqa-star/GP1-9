// The till's mirror of the server's refundAmount (backend/src/lib/posRefund.js); both run the vectors in
// backend/tests/fixtures/refund-amounts.json. Integer fils; BigInt only for the proportional step (S71).
const divRound = (a, b) => Math.floor((2 * a + b) / (2 * b));
const propRound = (a, b, c) => Number((2n * BigInt(a) * BigInt(b) + BigInt(c)) / (2n * BigInt(c)));

/**
 * bill: { totalFils, discountFils, refundedFils, pricesIncludeTax }. lines: every live item line
 * { position, qtyMilli, refundedQtyMilli, unitPriceFils, taxRateBp }. req: [{ position, qty }] in whole units.
 * Returns { amountFils, full }.
 */
export function refundAmount(bill, lines, req) {
  const qty = new Map(req.map((r) => [r.position, r.qty * 1000]));
  let value = 0;
  let full = true;
  for (const l of lines) {
    const q = qty.get(l.position) ?? 0;
    full = full && l.refundedQtyMilli + q === l.qtyMilli;
    if (!q) continue;
    const portion = (q / 1000) * l.unitPriceFils;
    value += bill.pricesIncludeTax ? portion : portion + divRound(portion * l.taxRateBp, 10000);
  }
  const left = bill.totalFils - bill.refundedFils;
  const gross = bill.totalFils + bill.discountFils;
  if (full) return { amountFils: left, full };
  return { amountFils: gross === 0 ? 0 : Math.min(propRound(value, bill.totalFils, gross), left), full };
}
