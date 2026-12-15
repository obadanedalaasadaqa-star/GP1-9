import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  afterSale, billDiscountField, billReducer, clearStoredBills, hasSerial, heldKey, MAX_HELD, MAX_LINES, newBill, qtyLimit, restoreBill, restoreHeld,
  serializeBill, serializeHeld, stockLeft, toRequestLines,
} from '../src/lib/bill.js';

const ID = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';
const milk = { id: A, name: 'Milk', priceFils: 1250, taxRateBp: null, serialTracked: false };
const phone = { id: B, name: 'Phone', priceFils: 149000, taxRateBp: 1600, serialTracked: true };
const run = (b, ...acts) => acts.reduce(billReducer, b);

test('adding the same item again is +1 on the newest live line', () => {
  const b = run(newBill(ID), { type: 'add', item: milk }, { type: 'add', item: milk });
  assert.equal(b.lines.length, 1);
  assert.equal(b.lines[0].qty, 2);
  assert.equal(b.last, b.lines[0].key);
});

test('a multiplier adds N and is used up', () => {
  let b = run(newBill(ID), { type: 'setMultiplier', qty: 3 });
  b = run(b, { type: 'add', item: milk, qty: b.multiplier });
  assert.equal(b.lines[0].qty, 3);
  assert.equal(b.multiplier, null);
});

test('after a void, the same item starts a new line', () => {
  let b = run(newBill(ID), { type: 'add', item: milk });
  b = run(b, { type: 'void', key: b.lines[0].key }, { type: 'add', item: milk });
  assert.equal(b.lines.length, 2);
  assert.equal(b.lines[0].voided, true);
  assert.equal(b.lines[1].qty, 1);
});

test('serial items: one line each, no duplicates, no serial no line', () => {
  let b = run(newBill(ID), { type: 'add', item: phone, serial: 'S1' }, { type: 'add', item: phone, serial: 'S2' });
  assert.equal(b.lines.length, 2);
  assert.ok(hasSerial(b, 'S1'));
  assert.equal(run(b, { type: 'add', item: phone, serial: 'S1' }), b);
  assert.equal(run(b, { type: 'add', item: phone }), b);
  assert.equal(run(b, { type: 'setQty', key: b.lines[0].key, qty: 5 }).lines[0].qty, 1);
});

test('maxQty keeps the highest quantity after lowering', () => {
  let b = run(newBill(ID), { type: 'add', item: milk, qty: 5 });
  b = run(b, { type: 'setQty', key: b.lines[0].key, qty: 2 });
  assert.equal(b.lines[0].qty, 2);
  assert.equal(b.lines[0].maxQty, 5);
  assert.deepEqual(toRequestLines(b)[0], { itemId: A, qty: 2, maxQty: 5, unitPriceFils: 1250, voided: false });
});

test('quantities are clamped to 9,999 and to the money cap', () => {
  let b = run(newBill(ID), { type: 'add', item: milk, qty: 99999 });
  assert.equal(b.lines[0].qty, 9999);
  assert.equal(qtyLimit(100_000_000), 1);
  b = run(newBill(ID), { type: 'add', item: { ...milk, priceFils: 50_000_000 }, qty: 5 });
  assert.equal(b.lines[0].qty, 2);
});

test('the bill stops at 300 lines', () => {
  let b = newBill(ID);
  for (let i = 0; i < MAX_LINES + 5; i++) b = run(b, { type: 'add', item: { ...milk, id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` } });
  assert.equal(b.lines.length, MAX_LINES);
});

test('flags and repricing', () => {
  let b = run(newBill(ID), { type: 'add', item: milk });
  b = run(b, { type: 'reprice', items: [{ ...milk, priceFils: 1500 }] });
  assert.equal(b.lines[0].priceFils, 1500);
  assert.equal(b.lines[0].flag, 'price');
  b = run(b, { type: 'flag', itemIds: [A], flag: 'gone' });
  assert.equal(b.lines[0].flag, 'gone');
  b = run(b, { type: 'void', key: b.lines[0].key });
  assert.equal(b.lines[0].flag, null);
});

test('restore: a saved bill comes back, with its clientId', () => {
  let b = run(newBill(ID), { type: 'add', item: milk, qty: 4 }, { type: 'add', item: phone, serial: 'S1' });
  b = run(b, { type: 'setCustomer', serial: 'NXS-ABCDE-12345', firstName: 'Lina' });
  const back = restoreBill(serializeBill(b), 'x');
  assert.equal(back.clientId, ID);
  assert.deepEqual(back.customer, { serial: 'NXS-ABCDE-12345', firstName: 'Lina', points: 0 });
  assert.deepEqual(toRequestLines(back), toRequestLines(b));
});

test('S43: junk restores as an empty bill, and the stored text never holds the raw QR text', () => {
  const fresh = '44444444-4444-4444-8444-444444444444';
  const base = { clientId: ID, lines: [], customer: null, multiplier: null };
  const line = { itemId: A, name: 'Milk', priceFils: 1250, taxRateBp: null, qty: 1, maxQty: 1, serial: null, voided: false };
  for (const bad of [
    'not json', 'null', '[]', '{}',
    JSON.stringify({ ...base, lines: [{ ...line, qty: 'lots' }] }),
    JSON.stringify({ ...base, lines: [{ ...line, qty: 0 }] }),
    JSON.stringify({ ...base, lines: [{ ...line, itemId: '<img src=x onerror=alert(1)>' }] }),
    JSON.stringify({ ...base, lines: [{ ...line, priceFils: -1 }] }),
    JSON.stringify({ ...base, lines: [{ ...line, maxQty: 0 }] }),
    JSON.stringify({ ...base, clientId: 'nope' }),
  ]) {
    const r = restoreBill(bad, fresh);
    assert.equal(r.clientId, fresh, bad);
    assert.equal(r.lines.length, 0, bad);
  }
  // An unknown key is dropped; a markup name stays plain text (React escapes it).
  const r = restoreBill(JSON.stringify({ ...base, extra: 1, lines: [{ ...line, name: '<img src=x>', evil: true }] }), fresh);
  assert.equal(r.lines[0].name, '<img src=x>');
  assert.equal('evil' in r.lines[0], false);
  const raw = run(newBill(ID), { type: 'setCustomer', serial: 'NXS-ABCDE-12345', firstName: 'Lina' });
  assert.ok(!serializeBill(raw).includes('NEXUS:'));
});

test('sign out removes every stored bill, and only those', () => {
  const m = new Map([['nx-pos-bill:s1', 'a'], ['nx-pos-bill:s2', 'b'], ['nx-pos-lang', 'ar']]);
  const storage = {
    get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, removeItem: (k) => m.delete(k),
  };
  clearStoredBills(storage);
  assert.deepEqual([...m.keys()], ['nx-pos-lang']);
});

// --- Phase 18: the open bill (a points request waiting for the customer) ---
const OPEN = { id: '44444444-4444-4444-8444-444444444444', until: '2026-12-04T10:05:00.000Z', creditFils: 1000, cost: 10, itemName: null };
const withCustomer = (b = newBill(ID)) => run(b, { type: 'add', item: milk }, { type: 'setCustomer', serial: 'NXS-AAAAA-BBBBB', firstName: 'Lina', points: 120 });

test('while a request is open the lines and the customer are frozen; unlock drops it with a new clientId', () => {
  const open = run(withCustomer(), { type: 'setOpen', open: OPEN });
  const frozen = run(open, { type: 'add', item: milk }, { type: 'setQty', key: open.lines[0].key, qty: 5 },
    { type: 'void', key: open.lines[0].key }, { type: 'clearCustomer' }, { type: 'setCustomer', serial: 'NXS-CCCCC-DDDDD', firstName: 'X' });
  assert.deepEqual(frozen, open);
  const back = run(open, { type: 'unlock', clientId: A });
  assert.equal(back.open, null);
  assert.equal(back.clientId, A);
  assert.equal(back.lines.length, 1);
});

test('restoreBill keeps a valid open request and the customer points, and drops a bad one', () => {
  const b = run(withCustomer(), { type: 'setOpen', open: OPEN });
  const back = restoreBill(serializeBill(b), A);
  assert.deepEqual(back.open, OPEN);
  assert.equal(back.customer.points, 120);
  for (const bad of [{ ...OPEN, id: 'x' }, { ...OPEN, until: 'nope' }, { ...OPEN, creditFils: 0 }, { ...OPEN, cost: 1.5 }]) {
    const raw = JSON.parse(serializeBill(b));
    raw.open = bad;
    assert.equal(restoreBill(JSON.stringify(raw), A).open, null);
  }
  const noCustomer = JSON.parse(serializeBill(b));
  noCustomer.customer = null;
  assert.equal(restoreBill(JSON.stringify(noCustomer), A).open, null);
});

// --- Extra 2 ---
const C = '55555555-5555-4555-8555-555555555555';
const held = (bill, heldAt = '2026-12-15T10:32:00.000Z') => ({ heldAt, bill });

test('hold and restore round-trip: lines, customer, clientId and heldAt; the held key is under the Sign out prefix', () => {
  const b = withCustomer();
  const back = restoreHeld(serializeHeld([held(b)]));
  assert.equal(back.length, 1);
  assert.equal(back[0].heldAt, '2026-12-15T10:32:00.000Z');
  assert.equal(back[0].bill.clientId, ID);
  assert.deepEqual(back[0].bill.customer, b.customer);
  assert.deepEqual(toRequestLines(back[0].bill), toRequestLines(b));
  assert.ok(heldKey('s1').startsWith('nx-pos-bill:'));
  const m = new Map([[heldKey('s1'), 'x'], ['nx-pos-bill:s1', 'y'], ['nx-pos-lang', 'ar']]);
  clearStoredBills({ get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, removeItem: (k) => m.delete(k) });
  assert.deepEqual([...m.keys()], ['nx-pos-lang']);
});

test('held bills: junk gives [], more than MAX_HELD is cut, empty and bad-time entries are dropped (S142)', () => {
  for (const raw of [null, '', 'nope', '{}', '"x"', '[1,"a",null]', '[{"heldAt":"x","bill":"{}"}]']) assert.deepEqual(restoreHeld(raw), []);
  const one = withCustomer();
  assert.equal(restoreHeld(serializeHeld(Array.from({ length: 9 }, () => held(one)))).length, MAX_HELD);
  assert.deepEqual(restoreHeld(serializeHeld([held(newBill(ID))])), []);
  assert.deepEqual(restoreHeld(JSON.stringify([{ heldAt: 'not a time', bill: serializeBill(one) }])), []);
  assert.deepEqual(restoreHeld(JSON.stringify([{ heldAt: '2026-12-15T10:00:00Z', bill: 5 }])), []);
});

test('a held bill never revives a points request, even if the stored text has one (S142)', () => {
  const open = run(withCustomer(), { type: 'setOpen', open: OPEN });
  assert.equal(restoreHeld(serializeHeld([held(open)]))[0].bill.open, null);
  const tampered = JSON.stringify([{ heldAt: '2026-12-15T10:00:00Z', bill: serializeBill(open) }]);
  assert.deepEqual(restoreHeld(tampered), []);
});

test('stockLeft: counts live lines of the item, ignores voided ones, null when untracked or unknown', () => {
  const it = { ...milk, trackStock: true, stockMilli: 5000 };
  assert.equal(stockLeft(newBill(ID), it), 5);
  let b = run(newBill(ID), { type: 'add', item: it, qty: 2 });
  b = run(b, { type: 'add', item: it, qty: 1 });
  assert.equal(stockLeft(b, it), 2);
  b = run(b, { type: 'void', key: b.lines[0].key });
  assert.equal(stockLeft(b, it), 5);
  assert.equal(stockLeft(b, { ...it, trackStock: false }), null);
  assert.equal(stockLeft(b, { ...it, stockMilli: undefined }), null);
  assert.equal(stockLeft(run(newBill(ID), { type: 'add', item: it, qty: 7 }), it), -2);
});

test('afterSale lowers only tracked items by live quantities and leaves voided lines out', () => {
  const tracked = { ...milk, trackStock: true, stockMilli: 5000 };
  const other = { id: C, name: 'Tea', priceFils: 500, trackStock: true, stockMilli: 3000 };
  const menu = { id: B, name: 'Meal', priceFils: 900, trackStock: false, stockMilli: 0 };
  let b = run(newBill(ID), { type: 'add', item: tracked, qty: 2 }, { type: 'add', item: other }, { type: 'add', item: menu });
  b = run(b, { type: 'void', key: b.lines[1].key });
  const changed = afterSale([tracked, other, menu], b.lines);
  assert.deepEqual(changed.map((i) => [i.id, i.stockMilli]), [[A, 3000]]);
});

test('undoVoid adds a copy as a new live line and keeps the voided one', () => {
  let b = run(newBill(ID), { type: 'add', item: milk, qty: 3 });
  const key = b.lines[0].key;
  b = run(b, { type: 'void', key });
  const undone = run(b, { type: 'undoVoid', key });
  assert.equal(undone.lines.length, 2);
  assert.equal(undone.lines[0].voided, true);
  assert.deepEqual([undone.lines[1].voided, undone.lines[1].qty, undone.lines[1].maxQty, undone.lines[1].itemId], [false, 3, 3, A]);
  assert.notEqual(undone.lines[1].key, key);
  assert.equal(undone.last, undone.lines[1].key);
});

test('undoVoid does nothing on a live line, an unknown key, at 300 lines, while open, or when the serial is live again', () => {
  let b = run(newBill(ID), { type: 'add', item: milk });
  assert.equal(run(b, { type: 'undoVoid', key: b.lines[0].key }), b);
  assert.equal(run(b, { type: 'undoVoid', key: 'zz' }), b);
  const voided = run(b, { type: 'void', key: b.lines[0].key });
  const full = { ...voided, lines: [...voided.lines, ...Array.from({ length: MAX_LINES - 1 }, (_, i) => ({ ...voided.lines[0], key: `f${i}`, voided: false }))] };
  assert.equal(run(full, { type: 'undoVoid', key: voided.lines[0].key }), full);
  const open = { ...voided, customer: { serial: 'NXS-AAAAA-BBBBB', firstName: 'L', points: 0 }, open: OPEN };
  assert.equal(run(open, { type: 'undoVoid', key: voided.lines[0].key }), open);
  let s = run(newBill(ID), { type: 'add', item: phone, serial: 'S1' });
  s = run(s, { type: 'void', key: s.lines[0].key }, { type: 'add', item: phone, serial: 'S1' });
  assert.equal(run(s, { type: 'undoVoid', key: s.lines[0].key }), s);
  // the serial line goes back when the same serial is not live
  const sv = run(newBill(ID), { type: 'add', item: phone, serial: 'S2' });
  const undoS = run(sv, { type: 'void', key: sv.lines[0].key }, { type: 'undoVoid', key: sv.lines[0].key });
  assert.equal(undoS.lines.length, 2);
  assert.ok(hasSerial(undoS, 'S2'));
});

// --- Extra 3: discounts ---
const pct = { kind: 'percent', value: 1000 };
const amt = { kind: 'amount', value: 500 };

test('discounts: set, replace and remove on a line and on the bill; a voided line refuses one', () => {
  let b = run(newBill(ID), { type: 'add', item: milk, qty: 2 });
  const key = b.lines[0].key;
  b = run(b, { type: 'setLineDiscount', key, discount: pct }, { type: 'setBillDiscount', discount: amt });
  assert.deepEqual(b.lines[0].discount, pct);
  assert.deepEqual(b.discount, amt);
  b = run(b, { type: 'setLineDiscount', key, discount: null }, { type: 'setBillDiscount', discount: null });
  assert.equal(b.lines[0].discount, null);
  assert.equal(b.discount, null);
  b = run(b, { type: 'void', key }, { type: 'setLineDiscount', key, discount: pct });
  assert.equal(b.lines[0].discount, null);
});

test('discounts are frozen while a points request waits, and undo keeps the discount', () => {
  let b = run(newBill(ID), { type: 'add', item: milk }, { type: 'setLineDiscount', key: 'l1', discount: pct });
  const frozen = run(b, { type: 'setOpen', open: { id: A, until: 'x', creditFils: 1, cost: 1, itemName: null } });
  assert.equal(run(frozen, { type: 'setLineDiscount', key: 'l1', discount: amt }), frozen);
  assert.equal(run(frozen, { type: 'setBillDiscount', discount: amt }), frozen);
  b = run(b, { type: 'void', key: 'l1' }, { type: 'undoVoid', key: 'l1' });
  assert.deepEqual(b.lines[1].discount, pct);
});

test('requests carry the discounts in fils: percent rounds down, the bill discount takes the base after item discounts', () => {
  let b = run(newBill(ID), { type: 'add', item: milk, qty: 3 }); // 3.750
  b = run(b, { type: 'setLineDiscount', key: 'l1', discount: { kind: 'percent', value: 333 } }, { type: 'setBillDiscount', discount: { kind: 'percent', value: 1000 } });
  assert.equal(toRequestLines(b)[0].itemDiscountFils, 124); // floor(3750 * 3.33%)
  assert.deepEqual(billDiscountField(b), { billDiscountFils: 362 }); // floor((3750 - 124) * 10%)
  assert.deepEqual(billDiscountField(newBill(ID)), {});
  assert.equal('itemDiscountFils' in toRequestLines(run(newBill(ID), { type: 'add', item: milk }))[0], false);
});

test('storage keeps discounts, treats a missing one as none and drops a bill with a bad one', () => {
  let b = run(newBill(ID), { type: 'add', item: milk }, { type: 'setLineDiscount', key: 'l1', discount: pct }, { type: 'setBillDiscount', discount: amt });
  const back = restoreBill(serializeBill(b), 'x');
  assert.deepEqual(back.lines[0].discount, pct);
  assert.deepEqual(back.discount, amt);
  const old = JSON.parse(serializeBill(b));
  delete old.discount;
  delete old.lines[0].discount;
  const r = restoreBill(JSON.stringify(old), 'x');
  assert.equal(r.clientId, ID);
  assert.equal(r.discount, null);
  assert.equal(r.lines[0].discount, null);
  for (const bad of [{ kind: 'percent', value: 0 }, { kind: 'percent', value: 10001 }, { kind: 'amount', value: 1.5 }, { kind: 'x', value: 1 }, 'ten', { kind: 'amount', value: 100000001 }]) {
    const a = JSON.parse(serializeBill(b)); a.lines[0].discount = bad;
    assert.equal(restoreBill(JSON.stringify(a), 'fresh').clientId, 'fresh');
    const c = JSON.parse(serializeBill(b)); c.discount = bad;
    assert.equal(restoreBill(JSON.stringify(c), 'fresh').clientId, 'fresh');
  }
});
