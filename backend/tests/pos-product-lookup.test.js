// Phase 24, D3 (S109): GET /api/pos/product-lookup with a fake lookup. Never reaches Open Food Facts.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const { makeApp, cleanup } = require('./helpers');
const P = require('./posHelpers');

jest.setTimeout(90_000);
const product = { name: 'Ferrero Nutella 400.0 g', imageUrl: null };
let lookup, app, owner, cashier;
const get = (token, qs) => request(app).get(`/api/pos/product-lookup${qs}`).set(P.bearer(token));

beforeAll(async () => {
  lookup = jest.fn(async () => product);
  app = makeApp({ productLookup: lookup });
  owner = await P.ownerReady(app);
  cashier = await P.addCashier(app, owner);
});
afterAll(async () => {
  await P.cleanupPos();
  await cleanup();
});
beforeEach(() => lookup.mockClear());

test('a hit returns { product }, and the fake only gets the digit code', async () => {
  const res = await get(owner.token, '?barcode=3017624010701');
  expect([res.status, res.body]).toEqual([200, { product }]);
  expect(lookup.mock.calls).toEqual([['3017624010701']]);
});

test.each([['letters', '?barcode=abc'], ['7 digits', '?barcode=1234567'], ['15 digits', '?barcode=123456789012345'],
  ['an array', '?barcode=1&barcode=2'], ['a path', '?barcode=../x'], ['none', '']])('%s → { product: null }, nothing called', async (_l, qs) => {
  const res = await get(owner.token, qs);
  expect([res.status, res.body]).toEqual([200, { product: null }]);
  expect(lookup).not.toHaveBeenCalled();
});

test('a cashier gets 403, no token 401', async () => {
  expect((await get(cashier.token, '?barcode=3017624010701')).body.code).toBe('owner_only');
  expect((await request(app).get('/api/pos/product-lookup?barcode=3017624010701')).status).toBe(401);
  expect(lookup).not.toHaveBeenCalled();
});

test('the 31st call in 10 minutes → 429', async () => {
  const limited = makeApp({ productLookup: lookup, rateLimit: { posLookup: { limit: 2 } } });
  const o = await P.ownerReady(limited);
  const call = () => request(limited).get('/api/pos/product-lookup?barcode=3017624010701').set(P.bearer(o.token));
  expect((await call()).status).toBe(200);
  expect((await call()).status).toBe(200);
  const res = await call();
  expect([res.status, res.body.error]).toEqual([429, 'Too many lookups. Try again in a few minutes.']);
});
