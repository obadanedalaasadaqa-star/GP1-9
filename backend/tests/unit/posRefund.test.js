const { parseRefund, refundAmount, pointsBack, nexusPointsBack } = require('../../src/lib/posRefund');
const { divRound } = require('../../src/lib/posBill');
const vectors = require('../fixtures/refund-amounts.json');

const ID = '11111111-1111-4111-8111-111111111111';
const ok = (over = {}) => ({ clientId: ID, lines: [{ position: 0, qty: 1 }], totalFils: 1000, ...over });

describe('parseRefund', () => {
  test('accepts a good body and lower-cases the clientId', () => {
    expect(parseRefund(ok({ clientId: ID.toUpperCase() })).data).toEqual({ clientId: ID, lines: [{ position: 0, qty: 1 }], totalFils: 1000, reason: null });
  });
  test.each(['damaged', 'wrong_item', 'changed_mind', 'other'])('accepts the reason %s', (reason) => {
    expect(parseRefund(ok({ reason })).data.reason).toBe(reason);
  });
  test.each([['unknown', 'stolen'], ['non-string', 5], ['null', null], ['empty', ''], ['array', ['other']]])('refuses a %s reason', (_n, reason) => {
    expect(parseRefund(ok({ reason })).error).toBeTruthy();
  });
  test.each([
    ['unknown key', ok({ extra: 1 })],
    ['unknown line key', ok({ lines: [{ position: 0, qty: 1, x: 1 }] })],
    ['bad clientId', ok({ clientId: 'nope' })],
    ['duplicate positions', ok({ lines: [{ position: 1, qty: 1 }, { position: 1, qty: 2 }] })],
    ['position 300', ok({ lines: [{ position: 300, qty: 1 }] })],
    ['qty 0', ok({ lines: [{ position: 0, qty: 0 }] })],
    ['qty 10000', ok({ lines: [{ position: 0, qty: 10000 }] })],
    ['fractional qty', ok({ lines: [{ position: 0, qty: 1.5 }] })],
    ['negative total', ok({ totalFils: -1 })],
    ['total over the cap', ok({ totalFils: 100_000_001 })],
    ['no lines', ok({ lines: [] })],
  ])('refuses %s', (_n, body) => expect(parseRefund(body).error).toBeTruthy());
  test('refuses a non-object', () => expect(parseRefund(null).error).toBeTruthy());
});

describe('refundAmount', () => {
  test.each(vectors.map((v) => [v.name, v]))('%s', (_n, v) => {
    expect(refundAmount(v.bill, v.lines, v.req)).toEqual(v.expect);
  });
  test('the large vector really needs BigInt', () => {
    const v = vectors[vectors.length - 1];
    const R = v.lines[0].unitPriceFils;
    expect(divRound(R * v.bill.totalFils, v.bill.totalFils + v.bill.discountFils)).not.toBe(v.expect.amountFils);
  });
  test('two partials plus the rest add up to exactly totalFils', () => {
    const bill = { totalFils: 1001, discountFils: 3, pricesIncludeTax: true };
    const mk = (r) => [0, 1, 2].map((p) => ({ position: p, qtyMilli: 1000, refundedQtyMilli: r.includes(p) ? 1000 : 0, unitPriceFils: 334, taxRateBp: 1600 }));
    let refunded = 0;
    let done = [];
    for (const p of [0, 1, 2]) {
      const { amountFils, full } = refundAmount({ ...bill, refundedFils: refunded }, mk(done), [{ position: p, qty: 1 }]);
      refunded += amountFils;
      done = [...done, p];
      expect(full).toBe(p === 2);
    }
    expect(refunded).toBe(1001);
  });
});

describe('points', () => {
  test('business points over a full sequence equal loyaltyEarned', () => {
    let before = 0;
    let sum = 0;
    for (const after of [333, 700, 1001]) { sum += pointsBack(7, 1001, before, after); before = after; }
    expect(sum).toBe(7);
  });
  test('global points over a full sequence equal floor(total / 1000)', () => {
    let before = 0;
    let sum = 0;
    for (const after of [1500, 2200, 3999]) { sum += nexusPointsBack(3999, before, after); before = after; }
    expect(sum).toBe(3);
  });
  test('a 0 JD bill takes nothing', () => {
    expect(pointsBack(5, 0, 0, 0)).toBe(0);
    expect(nexusPointsBack(0, 0, 0)).toBe(0);
  });
});
