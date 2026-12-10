// Phase 24, D1 (S113, S114, S115): POST /api/pos/items/import.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const http = require('http');
const request = require('supertest');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(120_000);
let app, owner, cashier;
const imp = (o, items) => request(app).post('/api/pos/items/import').set(P.bearer(o.token)).send({ items });
const list = async (o) => (await request(app).get('/api/pos/items?limit=100').set(P.bearer(o.token))).body;
const row = (name, o = {}) => ({ name, priceFils: 500, ...o });

// The server may answer (and close) while the client is still sending 3 MB, so read the reply with plain http.
function postBig(a, headers, payload) {
  return new Promise((resolve, reject) => {
    const server = a.listen(0, () => {
      const req = http.request({
        port: server.address().port, method: 'POST', path: '/api/pos/items/import',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...headers },
      }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(text) }); });
      });
      req.on('error', (err) => { if (err.code !== 'ECONNRESET' && err.code !== 'EPIPE') { server.close(); reject(err); } });
      req.end(payload);
    });
  });
}
const big = (name = 'x') => JSON.stringify({ items: [row(name.repeat(1))], pad: 'A'.repeat(3_000_000) });

beforeAll(async () => {
  app = makeApp();
  owner = await P.ownerReady(app);
  cashier = await P.addCashier(app, owner);
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});

test('201 counts created and skipped; a row with no barcode, group or tax goes in (nulls in the JSON rows)', async () => {
  const o = await P.ownerReady(app);
  await P.addItem(app, o, { name: 'Existing', barcode: '111' });
  const res = await imp(o, [
    row('Plain'),                                                                   // no barcode, no group, blank tax
    row('Milk', { barcode: '222', category: 'Dairy', taxRateBp: 1600 }),
    row('Existing again', { barcode: '111', taxRateBp: null, category: null }),
  ]);
  expect([res.status, res.body]).toEqual([201, { created: 2, skipped: 1 }]);
  const { items, total } = await list(o);
  expect(total).toBe(3);
  expect(items.find((i) => i.name === 'Plain')).toMatchObject({ kind: 'product', category: null, taxRateBp: null, barcode: null, priceFils: 500, trackStock: true, imageUrl: null });
  expect(items.find((i) => i.name === 'Milk')).toMatchObject({ category: 'Dairy', taxRateBp: 1600, barcode: '222' });
  expect(items.some((i) => i.name === 'Existing again')).toBe(false);
});

test('a bad row → 400 with its index and nothing is saved', async () => {
  const o = await P.ownerReady(app);
  const res = await imp(o, [row('Good'), row('Bad', { priceFils: 1.5 })]);
  expect([res.status, res.body]).toEqual([400, { error: 'Price must be between 0 and 100,000 JD.', index: 1 }]);
  expect((await list(o)).total).toBe(0);
});

test('a duplicate barcode, also after trimming → 400 index 1 (S113)', async () => {
  const o = await P.ownerReady(app);
  for (const [a, b] of [['5', '5'], [' 123', '123']]) {
    const res = await imp(o, [row('A', { barcode: a }), row('B', { barcode: b })]);
    expect([res.status, res.body]).toEqual([400, { error: 'This barcode is in the file twice.', index: 1 }]);
  }
  expect((await list(o)).total).toBe(0);
});

test('extra keys are ignored: every row is a stock product with no photo', async () => {
  const o = await P.ownerReady(app);
  await imp(o, [row('Sneaky', { kind: 'service', trackStock: false, imageUrl: 'https://evil.example/x.jpg' })]);
  expect((await list(o)).items[0]).toMatchObject({ kind: 'product', trackStock: true, imageUrl: null });
});

test('a cashier → 403 owner_only, no token → 401, empty → 400', async () => {
  const res = await imp(cashier, [row('A')]);
  expect([res.status, res.body.code]).toEqual([403, 'owner_only']);
  expect((await request(app).post('/api/pos/items/import').send({ items: [row('A')] })).status).toBe(401);
  const empty = await imp(owner, []);
  expect([empty.status, empty.body]).toEqual([400, { error: 'The file has no items.' }]);
});

test('isolation: a barcode that exists only in another business is created here', async () => {
  const [a, b] = [await P.ownerReady(app), await P.ownerReady(app)];
  await P.addItem(app, b, { barcode: '777' });
  const res = await imp(a, [row('Mine', { barcode: '777' })]);
  expect(res.body).toEqual({ created: 1, skipped: 0 });
  expect((await list(b)).total).toBe(1);
});

test('Accept-Language: ar → the row error in Arabic, index kept', async () => {
  const res = await request(app).post('/api/pos/items/import').set(P.bearer(owner.token)).set('Accept-Language', 'ar')
    .send({ items: [row('A'), row('')] });
  expect([res.status, res.body]).toEqual([400, { error: 'يلزم أن يكون اسم الصنف من 1 إلى 80 حرفًا.', index: 1 }]);
});

test('no token + 3 MB → 401 (auth runs before the body is read); owner + over 2 MB → 413 (S113)', async () => {
  expect((await postBig(app, {}, big())).status).toBe(401);
  const res = await postBig(app, P.bearer(owner.token), big());
  expect([res.status, res.body]).toEqual([413, { error: 'Request body is too large.' }]);
});

test('posImport limit 1: the second call with a 3 MB body → 429, not 413 (S114)', async () => {
  const limited = makeApp({ rateLimit: { posImport: { limit: 1 } } });
  const o = await P.ownerReady(limited);
  expect((await request(limited).post('/api/pos/items/import').set(P.bearer(o.token)).send({ items: [row('A')] })).status).toBe(201);
  const res = await postBig(limited, P.bearer(o.token), big());
  expect([res.status, res.body]).toEqual([429, { error: 'Too many imports. Try again later.' }]);
});

describe('the item cap applies to every business (S115)', () => {
  test.each([['pending', false], ['approved', true]])('%s, cap 3, 4 rows → 409 and nothing written', async (_l, approve) => {
    const capped = makeApp({ posCaps: { items: 3 } });
    const o = await P.ownerReady(capped);
    if (approve) await P.setStatus(o.business.id, 'active');
    const res = await request(capped).post('/api/pos/items/import').set(P.bearer(o.token))
      .send({ items: [row('A'), row('B'), row('C'), row('D')] });
    expect([res.status, res.body]).toEqual([409, { error: 'A business can have up to 5,000 items.' }]);
    expect((await request(capped).get('/api/pos/items').set(P.bearer(o.token))).body.total).toBe(0);
  });

  test('skipped rows do not count: A and B exist, import [A, B, C] with cap 3 → created 1, skipped 2', async () => {
    const capped = makeApp({ posCaps: { items: 3 } });
    const o = await P.ownerReady(capped);
    await P.setStatus(o.business.id, 'active');
    for (const barcode of ['A1', 'B1']) await P.addItem(capped, o, { barcode });
    const res = await request(capped).post('/api/pos/items/import').set(P.bearer(o.token))
      .send({ items: [row('A', { barcode: 'A1' }), row('B', { barcode: 'B1' }), row('C', { barcode: 'C1' })] });
    expect([res.status, res.body]).toEqual([201, { created: 1, skipped: 2 }]);
  });
});
