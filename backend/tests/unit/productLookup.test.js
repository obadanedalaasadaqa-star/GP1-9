// Phase 24 (D3, S109): Open Food Facts lookup with a fake fetch. Never reaches the network.
const { lookupProduct } = require('../../src/lib/productLookup');

const IMG = 'https://images.openfoodfacts.org/images/products/301/762/401/0701/front_en.5.200.jpg';
const reply = (body, { ok = true, headers = {} } = {}) => async () => ({
  ok, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const hit = (p = {}) => ({ status: 1, product: { product_name: 'Nutella', brands: 'Ferrero,Other', quantity: '400.0 g', image_front_small_url: IMG, ...p } });

beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

test('sends the exact URL, no redirects, a timeout and the plain User-Agent', async () => {
  const fetchImpl = jest.fn(reply(hit()));
  await lookupProduct('3017624010701', { fetchImpl });
  const [url, opts] = fetchImpl.mock.calls[0];
  expect(url).toBe('https://world.openfoodfacts.org/api/v2/product/3017624010701?fields=product_name,brands,quantity,image_front_small_url');
  expect(opts.redirect).toBe('error');
  expect(opts.signal).toBeInstanceOf(AbortSignal);
  expect(opts.headers).toEqual({ 'User-Agent': 'NexusPOS/1.0' });
});

test('a hit gives exactly { name, imageUrl }, brand first', async () => {
  const r = await lookupProduct('3017624010701', { fetchImpl: reply(hit()) });
  expect(r).toEqual({ name: 'Ferrero Nutella 400.0 g', imageUrl: IMG });
  expect(Object.keys(r)).toEqual(['name', 'imageUrl']);
});

test('the brand is not repeated when the product name has it', async () => {
  const r = await lookupProduct('3017624010701', { fetchImpl: reply(hit({ product_name: 'Ferrero Nutella' })) });
  expect(r.name).toBe('Ferrero Nutella 400.0 g');
});

test.each([
  ['status 0', reply({ status: 0 })],
  ['HTTP 404', reply({ status: 0 }, { ok: false })],
  ['bad JSON', reply('<html>')],
  ['a body over 64 KB', reply('x'.repeat(70_000))],
  ['a content-length over 64 KB', reply(hit(), { headers: { 'content-length': '70000' } })],
  ['no name', reply(hit({ product_name: '', brands: '', quantity: '' }))],
  ['a thrown error', async () => { throw new Error('boom'); }],
  ['an abort', async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); }],
])('%s → null', async (_l, fetchImpl) => {
  expect(await lookupProduct('3017624010701', { fetchImpl })).toBeNull();
});

test('a photo from another host is dropped; the name stays', async () => {
  const r = await lookupProduct('3017624010701', { fetchImpl: reply(hit({ image_front_small_url: 'https://evil.example/a.jpg' })) });
  expect(r).toEqual({ name: 'Ferrero Nutella 400.0 g', imageUrl: null });
});

test('control and bidi characters are stripped, and the name is cut to 80', async () => {
  const r = await lookupProduct('3017624010701', { fetchImpl: reply(hit({ product_name: 'A‮B\u0007C', brands: '', quantity: '' })) });
  expect(r.name).not.toMatch(/[‮\u0007]/);
  const long = await lookupProduct('3017624010701', { fetchImpl: reply(hit({ product_name: 'y'.repeat(200), brands: '', quantity: '' })) });
  expect([...long.name]).toHaveLength(80);
});

test('the log has the error name only', async () => {
  await lookupProduct('3017624010701', { fetchImpl: async () => { throw new TypeError('secret 3017624010701'); } });
  expect(console.error.mock.calls.flat().join(' ')).not.toMatch(/3017624010701|secret/);
});
