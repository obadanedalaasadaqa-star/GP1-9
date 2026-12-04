import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billReducer, clearStoredBills, hasSerial, MAX_LINES, newBill, qtyLimit, restoreBill, serializeBill, toRequestLines } from '../src/lib/bill.js';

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
