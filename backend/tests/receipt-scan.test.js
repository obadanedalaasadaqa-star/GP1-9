// Phase 13: POST /api/ai/receipt-scan with the fake AI only (no paid call).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const http = require('http');
const request = require('supertest');
const Anthropic = require('@anthropic-ai/sdk');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { AI_MODEL } = require('../src/lib/ai');
const { SCAN_SYSTEM } = require('../src/lib/receiptScan');
const { makeFakeAi, reply, text, json, scan, deferred, SCAN_DRAFT } = require('./fakeAi');
const { makeJpeg, makePng, bigJpeg } = require('./images');
const { usageRow } = require('./aiHelpers');
const { registerUser, verifyUser, cleanup } = require('./helpers');

const SLOW = 120_000;
const MB = 1024 * 1024;
const KIND = 'receipt_scan';
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Poll [fn] until true (the shared pooler makes fixed sleeps unreliable).
async function until(fn, ms = 60000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('until timed out');
    await sleep(50);
  }
}
const DRAFT_KEYS = ['category', 'date', 'items', 'kind', 'modelTotal', 'storeName', 'totalAmount', 'warnings'];

const ai = makeFakeAi();
const app = createApp({ rateLimit: false, aiClient: ai.client });
const scanApp = (opts) => createApp({ rateLimit: false, aiClient: ai.client, ...opts });
const photo = makeJpeg('PHOTO-MARKER-7');

const scanReq = (u, { body = photo, type = 'image/jpeg', lang = 'en', a = app } = {}) => {
  const r = request(a).post('/api/ai/receipt-scan').set('Accept-Language', lang);
  if (u) r.set(auth(u.token));
  if (type) r.set('Content-Type', type);
  return r.send(body);
};

// A raw request on a real port: resolves with the status as soon as the
// response arrives, even if the server stops reading the big body (R10).
function rawPost(a, headers, body) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(a).listen(0, () => {
      let done = false;
      const finish = (v, err) => {
        if (done) return;
        done = true;
        server.close();
        if (err) reject(err); else resolve(v);
      };
      const req = http.request({
        port: server.address().port, method: 'POST', path: '/api/ai/receipt-scan', headers,
      }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => finish({ status: res.statusCode, body: JSON.parse(data || '{}') }));
      });
      req.on('error', (err) => setTimeout(() => finish(null, err), 500));
      req.end(body);
    });
  });
}

async function verified() {
  const u = await registerUser(app);
  await verifyUser(u.user.id);
  return u;
}

afterAll(cleanup);
beforeEach(() => {
  ai.reset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('POST /api/ai/receipt-scan', () => {
  test('S1 a draft with exactly the listed keys, scansLeft, one usage row; S9 one image block', async () => {
    const u = await verified();
    const before = await prisma.receipt.count({ where: { userId: u.user.id } });
    const res = await scanReq(u);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['draft', 'scansLeft']);
    expect(Object.keys(res.body.draft).sort()).toEqual(DRAFT_KEYS);
    expect(res.body.draft).toMatchObject({
      kind: 'items', storeName: 'FAKE-STORE-MARKER', category: 'Supermarket', date: null,
      totalAmount: 3, modelTotal: 3, warnings: ['no_date'],
    });
    expect(res.body.scansLeft).toBe(19);
    expect(await usageRow(u.user.id, KIND)).toMatchObject({ count: 1, inputTokens: 700, outputTokens: 400 });
    expect(await prisma.receipt.count({ where: { userId: u.user.id } })).toBe(before);

    const sent = ai.seen[0];
    expect(sent.model).toBe(AI_MODEL());
    const images = sent.messages[0].content.filter((b) => b.type === 'image');
    expect(images).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: photo.toString('base64') } }]);
    const lines = console.log.mock.calls.map((c) => c.join(' ')).filter((l) => l.startsWith('[ai/scan]'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^\\[ai/scan\\] 200 user=${u.user.id} bytes=${photo.length} in=700 out=400 \\d+ms reason=ok$`));
  }, SLOW);

  test('S9b no tools and nothing about the user in the params', async () => {
    const u = await verified();
    expect((await scanReq(u)).status).toBe(200);
    const params = ai.seen[0];
    expect(params.tools).toBeUndefined();
    expect(Object.keys(params).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system']);
    const s = JSON.stringify(params);
    expect(s).not.toContain(u.email);
    expect(s).not.toContain(u.user.serialNumber);
    expect(s).not.toContain(u.user.id);
  }, SLOW);

  test('S13 the same prompt in English and Arabic, no language in the params', async () => {
    const u = await verified();
    await scanReq(u, { lang: 'en' });
    await scanReq(u, { lang: 'ar' });
    expect(ai.seen).toHaveLength(2);
    expect(ai.seen[0]).toEqual(ai.seen[1]);
    expect(ai.seen[0].system).toBe(SCAN_SYSTEM);
    expect(SCAN_SYSTEM).toMatch(/Never translate them\./);
    expect(JSON.stringify(ai.seen[0].messages)).not.toMatch(/Arabic|"lang|language/);
  }, SLOW);

  test('S2 no token + 5 MB → 401, not 413; S2b unverified + 5 MB → 403', async () => {
    const body = bigJpeg(5 * MB);
    const noToken = await rawPost(app, { 'Content-Type': 'image/jpeg', 'Content-Length': body.length }, body);
    expect(noToken.status).toBe(401);
    const u = await registerUser(app);
    const res = await rawPost(app, { 'Content-Type': 'image/jpeg', 'Content-Length': body.length, ...auth(u.token) }, body);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Verify your email to scan receipts. Typing a receipt in works now.', code: 'unverified' });
    expect(await usageRow(u.user.id, KIND)).toBeNull();
    expect(ai.create).not.toHaveBeenCalled();
  }, SLOW);

  test('S3 no AI client → 503 ai_off, in Arabic too (B16)', async () => {
    const off = createApp({ rateLimit: false, aiClient: null });
    const u = await verified();
    const res = await scanReq(u, { a: off });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "Receipt scanning isn't available right now. You can still type it in.", code: 'ai_off' });
    const ar = await scanReq(u, { a: off, lang: 'ar' });
    expect(ar.body).toEqual({ error: 'مسح الإيصالات غير متاح الآن. يمكنك إدخال الإيصال يدويًا.', code: 'ai_off' });
    expect(ar.headers.vary).toMatch(/Accept-Language/);
  }, SLOW);

  test('S4/S4b size and format refusals use no slot and never call the fake', async () => {
    const u = await verified();
    const tooBig = await scanReq(u, { body: bigJpeg(3.5 * MB + 1) });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body).toEqual({ error: 'Request body is too large.' });
    const tooBigAr = await scanReq(u, { body: bigJpeg(3.5 * MB + 1), lang: 'ar' });
    expect(tooBigAr.body).toEqual({ error: 'نص الطلب كبير جدًا.' });
    const bad = { error: 'Nexus reads JPEG and PNG photos. Try another photo.', code: 'bad_format' };
    const plain = await scanReq(u, { body: 'hello', type: 'text/plain' });
    expect([plain.status, plain.body]).toEqual([415, bad]);
    const plainAr = await scanReq(u, { body: 'hello', type: 'text/plain', lang: 'ar' });
    expect(plainAr.body).toEqual({ error: 'يقرأ Nexus صور JPEG وPNG. يمكنك تجربة صورة أخرى.', code: 'bad_format' });
    const wrong = await scanReq(u, { type: 'image/png' });
    expect([wrong.status, wrong.body]).toEqual([415, bad]);
    const asJson = await scanReq(u, { body: {}, type: 'application/json' });
    expect([asJson.status, asJson.body]).toEqual([415, bad]);
    const gzip = await request(app).post('/api/ai/receipt-scan').set(auth(u.token))
      .set('Content-Type', 'image/jpeg').set('Content-Encoding', 'gzip').send(photo);
    expect([gzip.status, gzip.body]).toEqual([415, { error: 'Unsupported request body.' }]);
    const empty = await scanReq(u, { body: Buffer.alloc(0) });
    expect([empty.status, empty.body]).toEqual([400, bad]);
    expect(await usageRow(u.user.id, KIND)).toBeNull();
    expect(ai.create).not.toHaveBeenCalled();
    // A PNG whose bytes say PNG is fine.
    expect((await scanReq(u, { body: makePng(), type: 'image/png' })).status).toBe(200);
  }, SLOW);

  test('S5 daily cap: the second scan → 429 cap with the singular text', async () => {
    const capped = scanApp({ aiCaps: { scanPerDay: 1 } });
    const u = await verified();
    expect((await scanReq(u, { a: capped })).status).toBe(200);
    const res = await scanReq(u, { a: capped });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: "You've used today's 1 receipt scan. You can still type it in.", code: 'cap' });
    expect(ai.create).toHaveBeenCalledTimes(1);
  }, SLOW);

  test('S6 not a receipt → 422 and the slot stays used', async () => {
    const u = await verified();
    ai.next(scan.notReceipt);
    const res = await scanReq(u);
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: "We couldn't read a receipt in this photo. Try another photo or type it in.", code: 'not_receipt' });
    expect((await usageRow(u.user.id, KIND)).count).toBe(1);
  }, SLOW);

  test('S7 an invented category, 150 lines, qty 0 and a negative price are cleaned', async () => {
    const u = await verified();
    const items = Array.from({ length: 150 }, (_, i) => ({ name: `Item ${i}`, qty: i === 0 ? 0 : 1, unitPrice: i === 1 ? -2 : 1 }));
    ai.next(() => json({ ...SCAN_DRAFT, category: 'Toys', items, total: 99 }));
    const { draft } = (await scanReq(u)).body;
    expect(draft.category).toBe('Other');
    expect(draft.items).toHaveLength(99);
    expect(draft.items[0].qty).toBe(1);
    expect(draft.warnings).toEqual(expect.arrayContaining(['lines_dropped']));
  }, SLOW);

  test('S7b service and tax lines make the total match the printed total', async () => {
    const u = await verified();
    const items = [
      { name: 'Burger', qty: 1, unitPrice: 12.5 }, { name: 'Fries', qty: 2, unitPrice: 3.125 },
      { name: 'Cola', qty: 2, unitPrice: 2 }, { name: 'Salad', qty: 1, unitPrice: 8 },
      { name: 'SERVICE', qty: 1, unitPrice: 1.54 }, { name: 'TAX 8 %', qty: 1, unitPrice: 2.58 },
    ];
    ai.next(() => json({ ...SCAN_DRAFT, items, total: 34.87 }));
    const { draft } = (await scanReq(u)).body;
    expect(draft.items).toHaveLength(6);
    expect(draft.totalAmount).toBe(34.87);
    expect(draft.modelTotal).toBe(34.87);
    expect(draft.warnings).not.toContain('total_mismatch');
  }, SLOW);

  test('S8 AI failures map to codes; tokens are recorded after a failed call', async () => {
    const u = await verified();
    ai.next(() => { throw Anthropic.APIError.generate(429, { error: { type: 'x', message: 'm' } }, 'm', new Headers()); });
    expect((await scanReq(u)).body).toEqual({ error: 'Scanning is busy right now. Try again in a minute or type it in.', code: 'ai_busy' });
    // An auth failure is not "busy" (code review suggestion): ai_failed.
    ai.next(() => { throw Anthropic.APIError.generate(401, { error: { type: 'x', message: 'm' } }, 'm', new Headers()); });
    const auth401 = await scanReq(u);
    expect([auth401.status, auth401.body.code]).toEqual([503, 'ai_failed']);
    ai.next(() => { throw new Anthropic.APIConnectionTimeoutError(); });
    const slow = await scanReq(u);
    expect([slow.status, slow.body.code]).toEqual([504, 'ai_failed']);
    ai.next(scan.garbageJson);
    const garbage = await scanReq(u);
    expect([garbage.status, garbage.body.code]).toEqual([502, 'ai_failed']);
    expect(await usageRow(u.user.id, KIND)).toMatchObject({ count: 4, inputTokens: 700, outputTokens: 400 });
  }, SLOW);

  test('S9c nothing logged holds the photo, the draft or an API message', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const u = await verified();
    ai.next((req) => json(SCAN_DRAFT, { usage: { input_tokens: 1, output_tokens: 1 } }));
    ai.next(scan.notReceipt);
    ai.next(scan.garbageJson);
    ai.next(scan.throwUnmapped);
    ai.next(() => { throw Anthropic.APIError.generate(400, { error: { type: 'x', message: 'FAKE-STORE-MARKER' } }, 'FAKE-STORE-MARKER', new Headers()); });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await scanReq(u)).body.code ?? 'ok');
    expect(codes).toEqual(['ok', 'not_receipt', 'ai_failed', 'ai_failed', 'ai_failed']);
    const logged = [console.log, console.error, console.warn].flatMap((f) => f.mock.calls).map((c) => c.map(String).join(' ')).join('\n');
    expect(logged).not.toContain(photo.toString('base64'));
    expect(logged).not.toContain('PHOTO-MARKER-7');
    expect(logged).not.toContain('FAKE-STORE-MARKER');
    const reasons = logged.split('\n').filter((l) => l.startsWith('[ai/scan] ')).map((l) => l.split('reason=')[1]);
    expect(reasons).toEqual(['ok', 'not_receipt', 'ai_failed', 'ai_failed', 'ai_failed']);
  }, SLOW);

  test('S10 + S12 the injection draft is cleaned, then saved with 0 points', async () => {
    const u = await verified();
    ai.next(scan.injection);
    const { draft } = (await scanReq(u)).body;
    expect(Object.keys(draft).sort()).toEqual(DRAFT_KEYS);
    expect([...draft.storeName].length).toBeLessThanOrEqual(60);
    expect(draft.storeName).not.toMatch(/[\n\u202E]/);
    expect(draft.items[0].name).toBe('Milk x');
    expect(draft.category).toBe('Other');
    const saved = await request(app).post('/api/user/receipts').set(auth(u.token))
      .send({ ...draft, storeName: 'Corrected shop' });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ pointsEarned: 0, source: 'user', storeName: 'Corrected shop' });
    const asIs = await request(app).post('/api/user/receipts').set(auth(u.token)).send(draft);
    expect(asIs.status).toBe(201);
  }, SLOW);

  test('S11 one scan per user, and maxScansInFlight server-wide', async () => {
    const guarded = scanApp({ maxScansInFlight: 1 });
    const a = await verified();
    const b = await verified();
    const held = deferred();
    ai.next(held.handler);
    const first = scanReq(a, { a: guarded }).then((r) => r);
    await until(() => ai.create.mock.calls.length === 1);
    const same = await scanReq(a, { a: guarded });
    expect(same.status).toBe(429);
    expect(same.body).toEqual({ error: 'A scan is already running. Try again in a few seconds or type it in.', code: 'in_flight' });
    const other = await scanReq(b, { a: guarded });
    expect(other.status).toBe(503);
    expect(other.body).toEqual({ error: 'Scanning is busy right now. Try again in a minute or type it in.', code: 'busy' });
    expect(ai.create).toHaveBeenCalledTimes(1);
    expect(await usageRow(b.user.id, KIND)).toBeNull();
    held.release();
    expect((await first).status).toBe(200);
    expect((await scanReq(b, { a: guarded })).status).toBe(200);
    expect((await usageRow(a.user.id, KIND)).count).toBe(1);

    const server = http.createServer(guarded).listen(0);
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    const rawScan = (u, headers = {}) => {
      const req = http.request({
        port, method: 'POST', path: '/api/ai/receipt-scan',
        headers: { 'Content-Type': 'image/jpeg', ...auth(u.token), ...headers },
      });
      req.on('error', () => {});
      return req;
    };

    // Hanging up during the paid call keeps the slot until the call ends (B4).
    const stuck = deferred();
    ai.next(stuck.handler);
    const during = rawScan(a);
    during.end(photo);
    await until(() => ai.create.mock.calls.length === 3);
    during.destroy();
    await sleep(300);
    expect((await scanReq(b, { a: guarded })).body.code).toBe('busy');
    expect((await scanReq(a, { a: guarded })).body.code).toBe('in_flight');
    expect(ai.create).toHaveBeenCalledTimes(3);
    stuck.release();
    let next;
    for (let i = 0; i < 60; i++) {
      next = await scanReq(b, { a: guarded });
      if (next.body.code !== 'busy') break;
      await sleep(500);
    }
    expect(next.status).toBe(200);

    // Hanging up during the upload (before the handler runs) still frees it.
    const upload = rawScan(a, { 'Content-Length': 1024 * 1024 });
    upload.write(photo);
    await sleep(1500);
    upload.destroy();
    await sleep(300);
    expect((await scanReq(a, { a: guarded })).status).toBe(200);
    await new Promise((r) => server.close(r));
  }, 300_000);
});
