// Phase 17: the pure bill rules (parseBill, priceBill, billToReceipt) and the S30 caps.
const crypto = require('crypto');
const vectors = require('../fixtures/bill-totals.json');
const { parseBill, priceBill, billToReceipt, customerSerial } = require('../../src/lib/posBill');

const ID = crypto.randomUUID();
const body = (over = {}) => ({
  clientId: crypto.randomUUID(), totalFils: 1000, payment: { method: 'card' },
  lines: [{ itemId: ID, qty: 1, maxQty: 1, unitPriceFils: 1000, voided: false }], ...over,
});
const lineOf = (over = {}) => ({ itemId: ID, qty: 1, maxQty: 1, unitPriceFils: 1000, voided: false, ...over });

describe('priceBill against the shared vectors (the POS web test reads the same file)', () => {
  test.each(vectors.map((v) => [v.name, v]))('%s', (_n, v) => {
    const ids = v.lines.map(() => crypto.randomUUID());
    const items = new Map(v.lines.map((l, i) => [ids[i], { priceFils: l.priceFils, taxRateBp: l.taxRateBp, name: `i${i}` }]));
    const r = priceBill(v.lines.map((l, i) => ({ itemId: ids[i], qty: l.qty, voided: l.voided })), items,
      { taxRateBp: v.businessTaxBp, pricesIncludeTax: v.pricesIncludeTax });
    expect({ subtotalFils: r.subtotalFils, taxFils: r.taxFils, totalFils: r.totalFils }).toEqual(v.expected);
    expect(r.discountFils).toBe(0);
  });
});

describe('S30 caps', () => {
  const price = (qty, priceFils, biz = { taxRateBp: 1600, pricesIncludeTax: true }, voided = false) =>
    priceBill([{ itemId: ID, qty, voided }], new Map([[ID, { priceFils, taxRateBp: null }]]), biz);
  test('a line over 100,000,000 fils is an error, voided or not', () => {
    expect(price(9999, 100_000_000).error).toBeDefined();
    expect(price(9999, 100_000_000, undefined, true).error).toBeDefined();
    expect(price(1, 100_000_000).error).toBeUndefined();
  });
  test('a total over the cap is an error (tax pushes an exclusive bill over)', () => {
    expect(price(1, 100_000_000, { taxRateBp: 1600, pricesIncludeTax: false }).error).toBeDefined();
  });
  test('parseBill refuses a line, a total and cash over the caps', () => {
    expect(parseBill(body({ lines: [lineOf({ qty: 9999, maxQty: 9999, unitPriceFils: 100_000_000, voided: true }), lineOf()] })).error).toBeDefined();
    expect(parseBill(body({ totalFils: 100_000_001 })).error).toBeDefined();
    expect(parseBill(body({ payment: { method: 'cash', tenderedFils: 1_000_000_001 } })).error).toBeDefined();
    expect(parseBill(body({ payment: { method: 'cash', tenderedFils: 1_000_000_000 }, totalFils: 1000 })).data).toBeDefined();
  });
});

describe('parseBill', () => {
  test('a valid card bill and the normalized customer serial', () => {
    const r = parseBill(body({ customerCode: 'NEXUS:nxs-0a1b2-c3d4e:00000000-0000-0000-0000-000000000000' }));
    expect(r.data.customerSerial).toBe('NXS-0A1B2-C3D4E');
    expect(parseBill(body({ customerCode: 'nxs-0a1b2-c3d4e' })).data.customerSerial).toBe('NXS-0A1B2-C3D4E');
    expect(parseBill(body({ customerCode: 'NEXUS:garbage:x' })).error).toMatch(/valid Nexus serial/);
  });
  test('every 400', () => {
    const bad = [
      null, [], { ...body(), extra: 1 }, body({ clientId: 'nope' }), body({ cancel: false }), body({ emailCopy: 'yes' }),
      body({ lines: [] }), body({ lines: Array(301).fill(lineOf()) }), body({ lines: [lineOf({ qty: 0, maxQty: 0 })] }),
      body({ lines: [lineOf({ maxQty: 0 })] }), body({ lines: [lineOf({ qty: 10000, maxQty: 10000 })] }),
      body({ lines: [lineOf({ voided: 'no' })] }), body({ lines: [lineOf({ itemId: 'x' })] }),
      body({ lines: [lineOf({ extra: 1 })] }), body({ lines: [lineOf({ unitPriceFils: 1.5 })] }),
      body({ lines: [lineOf({ qty: 2, maxQty: 2, serial: 'S1' })] }),
      body({ lines: [lineOf({ voided: true })] }), // nothing left to pay
      body({ payment: undefined }), body({ payment: { method: 'cheque' } }), body({ payment: { method: 'card', tenderedFils: 5 } }),
      body({ payment: { method: 'cash' } }), body({ payment: { method: 'cash', tenderedFils: 999 } }),
      body({ totalFils: -1 }), body({ totalFils: 1.5 }),
    ];
    for (const b of bad) expect(parseBill(b).error).toBeDefined();
  });
  test('cancel: every line voided, no payment, no customer', () => {
    const c = { clientId: crypto.randomUUID(), cancel: true, totalFils: 0, lines: [lineOf({ voided: true })] };
    expect(parseBill(c).data.cancel).toBe(true);
    expect(parseBill({ ...c, lines: [lineOf()] }).error).toBeDefined();
    expect(parseBill({ ...c, payment: { method: 'card' } }).error).toBeDefined();
    expect(parseBill({ ...c, customerCode: 'NXS-0A1B2-C3D4E' }).error).toBeDefined();
  });
  test('the same serial twice is serial_twice (409)', () => {
    const r = parseBill(body({ lines: [lineOf({ serial: 'S1' }), lineOf({ serial: 'S1' })] }));
    expect(r).toMatchObject({ status: 409, code: 'serial_twice' });
    // a voided copy of the same serial is fine
    expect(parseBill(body({ lines: [lineOf({ serial: 'S1', voided: true }), lineOf({ serial: 'S1' })] })).data).toBeDefined();
  });
  test('customerSerial drops the id part and refuses long text', () => {
    expect(customerSerial('NEXUS:NXS-0A1B2-C3D4E:whatever')).toBe('NXS-0A1B2-C3D4E');
    expect(customerSerial('x'.repeat(300))).toBeNull();
    expect(customerSerial(5)).toBeNull();
  });
});

describe('billToReceipt', () => {
  const lines = [{ name: 'Milk', qty: 2, unitPriceFils: 1250 }, { name: 'Bread', qty: 1, unitPriceFils: 350 }];
  test('prices including tax: no Tax line, the lines add up to the total', () => {
    const r = billToReceipt({ totalFils: 2850, taxFils: 393, pricesIncludeTax: true }, lines);
    expect(r.totalAmount).toBe(2.85);
    expect(r.lineItems.map((l) => l.qty * l.unitPrice).reduce((a, b) => a + b, 0)).toBeCloseTo(2.85, 6);
    expect(r.lineItems.some((l) => l.kind)).toBe(false);
  });
  test('prices excluding tax: one qty-1 Tax line with kind "tax", and items[i] matches lineItems[i]', () => {
    const r = billToReceipt({ totalFils: 3300, taxFils: 400, pricesIncludeTax: false }, [{ name: 'A', qty: 3, unitPriceFils: 1000 }]);
    expect(r.lineItems.at(-1)).toEqual({ name: 'Tax', qty: 1, unitPrice: 0.4, kind: 'tax' });
    expect(r.lineItems.reduce((s, l) => s + l.qty * l.unitPrice, 0)).toBeCloseTo(3.4, 6);
    expect(r.itemStrings).toEqual(['A x3', 'Tax']);
    r.lineItems.forEach((l, i) => expect(r.itemStrings[i].startsWith(l.name)).toBe(true));
  });
});
