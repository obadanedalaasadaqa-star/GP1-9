// Extra 3: 2,000 seeded random bills. The bill discount shares add up to exactly B, none is negative or above
// its line, and refunding every unit in a random order gives back exactly the paid total (rules 3 and 8).
const { priceBill } = require('../../src/lib/posBill');
const { refundAmount } = require('../../src/lib/posRefund');

function rng(seed) { // mulberry32, so a failure repeats
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('shares are exact and unit-by-unit refunds add up to the paid total', () => {
  const rnd = rng(20261215);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  for (let n = 0; n < 2000; n++) {
    const incl = rnd() < 0.5;
    const count = int(1, 6);
    const items = new Map();
    const lines = [];
    for (let i = 0; i < count; i++) {
      const id = `i${i}`;
      const price = rnd() < 0.1 ? 0 : int(1, rnd() < 0.2 ? 5_000_000 : 20000);
      items.set(id, { priceFils: price, taxRateBp: rnd() < 0.5 ? null : [0, 400, 1600][int(0, 2)] });
      const qty = int(1, 5);
      const voided = rnd() < 0.15;
      lines.push({ itemId: id, qty, voided, itemDiscountFils: rnd() < 0.5 ? int(0, qty * price) : 0 });
    }
    if (lines.every((l) => l.voided)) lines[0].voided = false;
    const live = lines.filter((l) => !l.voided);
    const S = live.reduce((s, l) => s + l.qty * items.get(l.itemId).priceFils - l.itemDiscountFils, 0);
    const B = rnd() < 0.6 ? int(0, S) : 0;
    const r = priceBill(lines, items, { taxRateBp: 1600, pricesIncludeTax: incl }, 0, B);
    expect(r.error).toBeUndefined();
    expect(r.lines.reduce((s, l) => s + l.billDiscountFils, 0)).toBe(B);
    r.lines.forEach((l, i) => {
      const a = lines[i].voided ? 0 : l.lineTotalFils - l.itemDiscountFils;
      expect(l.billDiscountFils).toBeGreaterThanOrEqual(0);
      expect(l.billDiscountFils).toBeLessThanOrEqual(a);
    });
    // refund one unit at a time, in random order
    const stored = r.lines.map((l, i) => ({ position: i, qtyMilli: lines[i].qty * 1000, refundedQtyMilli: 0, unitPriceFils: l.unitPriceFils, taxRateBp: l.taxRateBp, itemDiscountFils: l.itemDiscountFils, billDiscountFils: l.billDiscountFils }))
      .filter((_l, i) => !lines[i].voided);
    const units = stored.flatMap((l) => Array(l.qtyMilli / 1000).fill(l.position));
    for (let k = units.length - 1; k > 0; k--) { const j = int(0, k); [units[k], units[j]] = [units[j], units[k]]; }
    let refunded = 0;
    units.forEach((pos, k) => {
      const out = refundAmount({ totalFils: r.totalFils, discountFils: 0, refundedFils: refunded, pricesIncludeTax: incl }, stored, [{ position: pos, qty: 1 }]);
      expect(out.full).toBe(k === units.length - 1);
      refunded += out.amountFils;
      stored.find((l) => l.position === pos).refundedQtyMilli += 1000;
    });
    expect(refunded).toBe(r.totalFils);
  }
});
