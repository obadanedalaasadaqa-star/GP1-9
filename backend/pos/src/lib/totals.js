// The till's mirror of the server's priceBill (backend/src/lib/posBill.js); both
// run the vectors in backend/tests/fixtures/bill-totals.json. Integer fils only.
export const MAX_FILS = 100_000_000;

// Round half up of a / b for non-negative integers.
const divRound = (a, b) => Math.floor((2 * a + b) / (2 * b));

/**
 * A discount { kind: 'percent', value: bp } or { kind: 'amount', value: fils } on a base in fils.
 * A percent rounds down, an amount never takes more than the base. null or 0 gives 0.
 */
export const discountFils = (d, base) => {
  if (!d) return 0;
  return d.kind === 'percent' ? Math.floor((base * d.value) / 10000) : Math.min(d.value, base);
};

/** A line's price before any discount. */
export const lineGross = (l) => l.qty * l.priceFils;
/** What the line costs after its own discount (the "now" price). */
export const lineNet = (l) => lineGross(l) - discountFils(l.discount, lineGross(l));
/** The bill discount's base: every live line after its own discount. */
export const billBase = (lines) => lines.reduce((n, l) => (l.voided ? n : n + lineNet(l)), 0);

/**
 * lines: [{ qty, priceFils, taxRateBp (null = the business rate), voided, discount? }]. billDiscount: a discount or null.
 * Returns the money plus, per line, billDiscountSharesFils and netFils (price after both discounts).
 */
export function computeTotals(lines, { taxRateBp, pricesIncludeTax }, creditFils = 0, billDiscount = null) {
  const gross = lines.map((l) => (l.voided ? 0 : lineGross(l)));
  const items = lines.map((l, i) => (l.voided ? 0 : discountFils(l.discount, gross[i])));
  const subtotalFils = gross.reduce((a, b) => a + b, 0);
  const afterItems = subtotalFils - items.reduce((a, b) => a + b, 0);
  const bill = discountFils(billDiscount, afterItems);
  // B x C passes 2^53 on a big bill, so the spread uses BigInt (vector H); the server does the same.
  let running = 0;
  let spread = 0n;
  let taxFils = 0;
  const billDiscountSharesFils = [];
  const netFils = [];
  lines.forEach((l, i) => {
    running += gross[i] - items[i];
    const upTo = afterItems === 0 ? 0n : (BigInt(bill) * BigInt(running)) / BigInt(afterItems);
    const share = Number(upTo - spread);
    spread = upTo;
    const net = gross[i] - items[i] - share;
    billDiscountSharesFils.push(share);
    netFils.push(net);
    if (l.voided) return;
    const bp = l.taxRateBp ?? taxRateBp;
    taxFils += pricesIncludeTax ? divRound(net * bp, 10000 + bp) : divRound(net * bp, 10000);
  });
  const saleDiscountFils = items.reduce((a, b) => a + b, 0) + bill;
  // A points reward comes off AFTER tax, so taxFils is unchanged.
  const totalFils = subtotalFils - saleDiscountFils + (pricesIncludeTax ? 0 : taxFils) - creditFils;
  return { subtotalFils, saleDiscountFils, taxFils, totalFils, billDiscountSharesFils, netFils };
}
