// Phase 16, T10 (S17): /pos serves the built app with strict headers; /api gets none.
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { createApp, POS_CSP } = require('../src/app');

const HEADERS = {
  'content-security-policy': POS_CSP,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
const expectPosHeaders = (res) => {
  for (const [k, v] of Object.entries(HEADERS)) expect(res.headers[k]).toBe(v);
};

let dir;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-build-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>POS</title>');
  fs.writeFileSync(path.join(dir, 'boot.js'), '// boot');
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), '// app');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the exact CSP', () => {
  expect(POS_CSP).toBe("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://images.openfoodfacts.org; "
    + "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; "
    + "frame-ancestors 'none'; require-trusted-types-for 'script'");
});

test.each([['/pos'], ['/pos/'], ['/pos/items/x'], ['/pos/login']])('%s → index.html, no-cache, all headers', async (url) => {
  const app = createApp({ rateLimit: false, posDir: dir });
  const res = await request(app).get(url);
  expect(res.status).toBe(200);
  expect(res.text).toContain('<title>POS</title>');
  expect(res.headers['cache-control']).toBe('no-cache');
  expectPosHeaders(res);
});

test('boot.js is no-cache, hashed assets are long-cached, both with the headers', async () => {
  const app = createApp({ rateLimit: false, posDir: dir });
  const boot = await request(app).get('/pos/boot.js');
  expect(boot.status).toBe(200);
  expect(boot.headers['cache-control']).toBe('no-cache');
  expectPosHeaders(boot);
  const asset = await request(app).get('/pos/assets/app-abc123.js');
  expect(asset.status).toBe(200);
  expect(asset.headers['cache-control']).toContain('immutable');
  expectPosHeaders(asset);
});

test('a missing file with an extension is a 404, not the app', async () => {
  const app = createApp({ rateLimit: false, posDir: dir });
  const res = await request(app).get('/pos/missing.js');
  expect(res.status).toBe(404);
  // Express's own 404 page replaces the CSP with the stricter default-src 'none'.
  expect(res.headers['content-security-policy']).toBe("default-src 'none'");
  expect(res.headers['x-frame-options']).toBe('DENY');
  expect(res.headers['referrer-policy']).toBe('no-referrer');
});

test('no build → 503 text with the headers', async () => {
  const app = createApp({ rateLimit: false, posDir: path.join(dir, 'nope') });
  for (const url of ['/pos', '/pos/items/x']) {
    const res = await request(app).get(url);
    expect(res.status).toBe(503);
    expect(res.text).toBe('POS not built. Run npm run build:pos.');
    expectPosHeaders(res);
  }
});

test('/api/pos/me carries none of the headers and is never answered by the fallback', async () => {
  const app = createApp({ rateLimit: false, posDir: dir });
  const res = await request(app).get('/api/pos/me');
  expect(res.status).toBe(401);
  expect(res.headers['content-type']).toMatch(/json/);
  for (const k of Object.keys(HEADERS)) expect(res.headers[k]).toBeUndefined();
});
