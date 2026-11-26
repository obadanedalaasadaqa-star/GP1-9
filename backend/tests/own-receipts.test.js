// Phase 13: receipts the user adds himself (POST/PATCH/DELETE /api/user/receipts).
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const http = require('http');
const request = require('supertest');
const { io: connectClient } = require('socket.io-client');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { ensureSchema } = require('../src/lib/schema');
const { initRealtime, closeRealtime } = require('../src/lib/realtime');
const { budgetChecksIdle } = require('../src/lib/budgetAlerts');
const { ar: emailAr } = require('../src/lib/i18n/emailText');
const mailer = require('./mailerMock');
const { makeFakeAi, reply, text, toolUse } = require('./fakeAi');
const { registerUser, verifyUser, createTestStore, cleanup } = require('./helpers');

const SLOW = 120_000;
const DAY = 24 * 60 * 60 * 1000;
const GONE = 'This receipt is gone. It may have been deleted on another device.';
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ai = makeFakeAi();
let server, url, app, store;
const sockets = [];

const bill = (extra = {}) => ({ kind: 'amount', storeName: 'Electricity', category: 'Bills', totalAmount: 23.4, ...extra });
const itemised = (extra = {}) => ({
  kind: 'items', storeName: 'Repair shop', category: 'Services', totalAmount: 7.5,
  items: [{ name: 'Screen', qty: 1, unitPrice: 5 }, { name: 'Screws', qty: 2, unitPrice: 0.5 }, { name: 'Labour', qty: 1, unitPrice: 1.5 }],
  ...extra,
});
const post = (u, body, a = app, lang = 'en') =>
  request(a).post('/api/user/receipts').set(auth(u.token)).set('Accept-Language', lang).send(body);
const patch = (u, id, body, a = app) => request(a).patch(`/api/user/receipts/${id}`).set(auth(u.token)).send(body);
const del = (u, id, a = app, lang = 'en') =>
  request(a).delete(`/api/user/receipts/${id}`).set(auth(u.token)).set('Accept-Language', lang);
const points = async (u) => (await prisma.user.findUnique({ where: { id: u.user.id } })).loyaltyPoints;
const buyAtStore = async (u, amount = 12) => {
  const res = await request(app).post('/api/store/receipts').set('X-Store-Key', store.key)
    .send({ customerSerial: u.user.serialNumber, items: [{ name: 'Milk', qty: 1, unitPrice: amount }], totalAmount: amount });
  expect(res.status).toBe(201);
  await budgetChecksIdle();
  return res.body.receiptId;
};
const settle = async () => { await budgetChecksIdle(); await sleep(150); };

async function verified() {
  const u = await registerUser(app);
  await verifyUser(u.user.id);
  return u;
}

// A socket that records every receipt:new and budget:alert.
async function listen(token) {
  const socket = connectClient(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(socket);
  const events = [];
  socket.on('receipt:new', () => events.push('receipt:new'));
  socket.on('budget:alert', () => events.push('budget:alert'));
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  return events;
}

beforeAll(async () => {
  app = createApp({ rateLimit: false, testRoutes: true, aiClient: ai.client });
  server = http.createServer(app);
  initRealtime(server);
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}`;
  store = await createTestStore('Food');
}, SLOW);

afterAll(async () => {
  await budgetChecksIdle();
  for (const s of sockets) s.disconnect();
  await closeRealtime();
  await new Promise((r) => server.close(r));
  await cleanup();
});

beforeEach(() => {
  ai.reset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('POST', () => {
  test('B1 a bill by amount: 0 points, no receipt email, no receipt:new (A11)', async () => {
    const u = await verified();
    const events = await listen(u.token);
    const before = await points(u);
    mailer.sendReceiptEmail.mockClear();
    const res = await post(u, bill());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      source: 'user', pointsEarned: 0, lineItems: null, items: [], storeName: 'Electricity', category: 'Bills', note: null,
    });
    expect(res.body.addedAt).toBeTruthy();
    expect(res.body).not.toHaveProperty('userId');
    expect(await points(u)).toBe(before);
    const patched = await patch(u, res.body.id, bill({ totalAmount: 30 }));
    expect(patched.status).toBe(200);
    await settle();
    expect(mailer.sendReceiptEmail).not.toHaveBeenCalled();
    expect(events).not.toContain('receipt:new');
  }, SLOW);

  test('B2 itemised with 3 lines; B3 trusted fields in the body are ignored', async () => {
    const u = await verified();
    const res = await post(u, itemised({ pointsEarned: 500, source: 'store', storeId: 'x', userId: 'y' }));
    expect(res.status).toBe(201);
    expect(res.body.items).toEqual(['Screen', 'Screws x2', 'Labour']);
    expect(res.body.lineItems).toHaveLength(3);
    expect(res.body).toMatchObject({ totalAmount: 7.5, pointsEarned: 0, source: 'user' });
    const row = await prisma.receipt.findUnique({ where: { id: res.body.id } });
    expect(row).toMatchObject({ userId: u.user.id, storeId: null, pointsEarned: 0, source: 'user' });
    expect(await points(u)).toBe(0);
  }, SLOW);

  test('B9 401 without a token; 400 texts', async () => {
    expect((await request(app).post('/api/user/receipts').send(bill())).status).toBe(401);
    expect((await request(app).patch('/api/user/receipts/x').send(bill())).status).toBe(401);
    expect((await request(app).delete('/api/user/receipts/x')).status).toBe(401);
    const u = await registerUser(app);
    expect((await post(u, bill({ storeName: '' }))).body).toEqual({ error: 'Enter where you paid (1 to 60 characters).' });
    expect((await post(u, bill({ category: 'Toys' }))).body).toEqual({ error: 'Pick a category.' });
    expect((await post(u, bill({ totalAmount: 0 }))).status).toBe(400);
  }, SLOW);

  test('B9 the ownReceipts limiter: 429 with its text and no code', async () => {
    const limited = createApp({ rateLimit: { ownReceipts: { limit: 1 } } });
    const u = await registerUser(app);
    expect((await post(u, bill(), limited)).status).toBe(201);
    const res = await post(u, bill(), limited);
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'Too many changes. Try again in a few minutes.' });
  }, SLOW);

  test('B14 control and invisible characters → 400; B14b the cleaned payload → 201', async () => {
    const u = await registerUser(app);
    const item = (name) => itemised({ items: [{ name, qty: 1, unitPrice: 7.5 }] });
    for (const name of ['Sc\u0000reen', 'a\nb', 'Shop\u202Eabc']) {
      expect((await post(u, item(name))).body.error).toMatch(/^Check item 1:/);
    }
    for (const storeName of ['Shop\u202Eabc', '\u061CShop']) {
      expect((await post(u, bill({ storeName }))).body.error).toBe('Enter where you paid (1 to 60 characters).');
    }
    // What the app's formatters make of '\u200FShop' and 'a\nb\tc'.
    const clean = { ...item('Screen'), storeName: 'Shop', note: 'a b c' };
    expect((await post(u, clean)).status).toBe(201);
    expect((await post(u, { ...clean, storeName: '\u200FShop' })).status).toBe(400);
  }, SLOW);
});

describe('caps (B13)', () => {
  test('per day, total and unverified caps with exact codes and texts', async () => {
    const capped = createApp({ rateLimit: false, ownReceiptCaps: { perDay: 2, total: 3, unverifiedTotal: 1 } });
    const u = await verified();
    await buyAtStore(u); // store receipts never count
    expect((await post(u, bill(), capped)).status).toBe(201);
    const second = await post(u, bill(), capped);
    expect(second.status).toBe(201);
    expect((await post(u, bill(), capped)).body).toEqual({
      error: "You've added 2 receipts today, the most for one day. Try again tomorrow.", code: 'cap_day',
    });
    expect((await patch(u, second.body.id, bill({ totalAmount: 1 }), capped)).status).toBe(200);
    // Deleting frees a total slot, not a daily one.
    expect((await del(u, second.body.id, capped)).status).toBe(204);
    expect((await post(u, bill(), capped)).body.code).toBe('cap_day');
    // Total cap (a roomier day, same total): 1 kept + 2 more = 3.
    const roomy = createApp({ rateLimit: false, ownReceiptCaps: { perDay: 50, total: 3, unverifiedTotal: 1 } });
    expect((await post(u, bill(), roomy)).status).toBe(201);
    expect((await post(u, bill(), roomy)).status).toBe(201);
    expect((await post(u, bill(), roomy)).body).toEqual({
      error: "You've added 3 receipts, the most Nexus keeps. Delete some old ones to add more.", code: 'cap_total',
    });

    const unverified = await registerUser(app);
    expect((await post(unverified, bill(), capped)).status).toBe(201);
    expect((await post(unverified, bill(), capped)).body).toEqual({
      error: "You've added 1 receipt. Verify your email to add more.", code: 'cap_unverified',
    });
    // B16: the Arabic keeps the code
    const arRes = await post(unverified, bill(), capped, 'ar');
    expect(arRes.status).toBe(429);
    expect(arRes.body).toEqual({
      error: 'بلغت حد الإيصالات قبل تأكيد البريد (1). يلزم تأكيد البريد لإضافة المزيد.', code: 'cap_unverified',
    });
    expect(arRes.headers.vary).toMatch(/Accept-Language/);
  }, SLOW);
});

describe('GET (B4, B5, B11)', () => {
  test('own receipts show in the list with source, note, addedAt, and in stats', async () => {
    const u = await verified();
    await buyAtStore(u, 4);
    await post(u, bill({ note: 'November bill' }));
    const list = await request(app).get('/api/user/receipts').set(auth(u.token));
    expect(list.status).toBe(200);
    const own = list.body.find((r) => r.source === 'user');
    expect(own).toMatchObject({ note: 'November bill', storeName: 'Electricity' });
    expect(own.addedAt).toBeTruthy();
    expect(list.body.find((r) => r.source === 'store')).toBeTruthy();
    // still user.js: a range query works as before
    const from = new Date(Date.now() - DAY).toISOString();
    const to = new Date(Date.now() + DAY).toISOString();
    const ranged = await request(app).get(`/api/user/receipts?from=${from}&to=${to}`).set(auth(u.token));
    expect(ranged.status).toBe(200);
    expect(ranged.body).toHaveLength(2);

    const stats = await request(app).get(`/api/user/stats?bounds=${from},${to}`).set(auth(u.token));
    expect(stats.status).toBe(200);
    expect(JSON.stringify(stats.body)).toContain('Bills');
    expect(stats.body.periods[0].total).toBeCloseTo(27.4, 3);
  }, SLOW);
});

describe('PATCH and DELETE', () => {
  test('B6 PATCH own → 200; the caller\'s store receipt → 403', async () => {
    const u = await verified();
    const own = (await post(u, bill())).body;
    const res = await patch(u, own.id, itemised({ note: 'fixed' }));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: own.id, storeName: 'Repair shop', note: 'fixed', pointsEarned: 0, source: 'user' });
    const storeId = await buyAtStore(u, 9);
    const forbidden = await patch(u, storeId, bill());
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({ error: "Receipts from Nexus stores can't be changed." });
    expect((await prisma.receipt.findUnique({ where: { id: storeId } })).totalAmount).toBe(9);
  }, SLOW);

  test('B3b PATCH ignores userId, source, pointsEarned, storeId and id in the body', async () => {
    const u = await verified();
    const other = await registerUser(app);
    const own = (await post(u, bill())).body;
    const res = await patch(u, own.id, bill({ userId: other.user.id, source: 'store', pointsEarned: 500, storeId: 'x', id: 'y' }));
    expect(res.status).toBe(200);
    const row = await prisma.receipt.findUnique({ where: { id: own.id } });
    expect(row).toMatchObject({ userId: u.user.id, source: 'user', pointsEarned: 0, storeId: null });
  }, SLOW);

  test('B6b another user\'s receipts and malformed ids: one identical 404', async () => {
    const a = await verified();
    const b = await verified();
    const bOwn = (await post(b, bill())).body;
    const bStore = await buyAtStore(b, 3);
    const bodies = [];
    for (const id of [bOwn.id, bStore, 'not-an-id', '%E0%A4']) {
      const p = await patch(a, id, bill());
      const d = await del(a, id);
      for (const res of [p, d]) {
        if (id === '%E0%A4') continue; // a broken path never reaches the router
        expect(res.status).toBe(404);
        bodies.push(JSON.stringify(res.body));
      }
    }
    expect(new Set(bodies)).toEqual(new Set([JSON.stringify({ error: GONE })]));
    expect(await prisma.receipt.findUnique({ where: { id: bOwn.id } })).toMatchObject({ totalAmount: 23.4 });
    expect(await prisma.receipt.findUnique({ where: { id: bStore } })).toBeTruthy();
  }, SLOW);

  test('B6c PATCH keeps an unchanged date older than 12 months', async () => {
    const u = await verified();
    const own = (await post(u, bill())).body;
    const old = new Date(Date.now() - 400 * DAY);
    await prisma.receipt.update({ where: { id: own.id }, data: { createdAt: old } });
    const res = await patch(u, own.id, bill({ date: old.toISOString(), totalAmount: 5 }));
    expect(res.status).toBe(200);
    expect(new Date(res.body.createdAt).getTime()).toBe(old.getTime());
    expect((await patch(u, own.id, bill({ date: new Date(old.getTime() - DAY).toISOString() }))).status).toBe(400);
  }, SLOW);

  test('B7 DELETE own → 204; store → 403; again → 404 in English and Arabic (B16)', async () => {
    const u = await verified();
    const own = (await post(u, bill())).body;
    expect((await del(u, own.id)).status).toBe(204);
    expect(await prisma.receipt.findUnique({ where: { id: own.id } })).toBeNull();
    const again = await del(u, own.id);
    expect(again.status).toBe(404);
    expect(again.body).toEqual({ error: GONE });
    expect((await del(u, own.id, app, 'ar')).body).toEqual({ error: 'هذا الإيصال لم يعد موجودًا. ربما حُذف من جهاز آخر.' });
    const storeId = await buyAtStore(u, 2);
    expect((await del(u, storeId)).status).toBe(403);
  }, SLOW);

  test('B7b loyalty points stay the same across own POST, PATCH and DELETE', async () => {
    const u = await verified();
    await buyAtStore(u, 15);
    const before = await points(u);
    expect(before).toBe(15);
    const own = (await post(u, itemised())).body;
    await patch(u, own.id, bill({ totalAmount: 99 }));
    await del(u, own.id);
    expect(await points(u)).toBe(before);
  }, SLOW);
});

describe('budget alerts (A7)', () => {
  const setBudget = (u, category, limit) =>
    request(app).put('/api/budgets').set(auth(u.token)).send({ category, limit });
  const alertsFor = (u) => mailer.sentBudgetAlerts.filter((m) => m.to === u.user.email);

  test('B8 this month alerts once and mails; back-dated or moved to last month never alerts', async () => {
    const u = await verified();
    expect((await setBudget(u, 'Bills', 10)).status).toBe(200);
    const events = await listen(u.token);
    const lastMonth = new Date(Date.now() - 40 * DAY).toISOString();

    await post(u, bill({ totalAmount: 9, date: lastMonth }));
    await settle();
    expect(await prisma.budgetAlert.count({ where: { userId: u.user.id } })).toBe(0);
    expect(alertsFor(u)).toHaveLength(0);

    const own = (await post(u, bill({ totalAmount: 5 }))).body;
    await settle();
    // Move it into last month: still nothing.
    await patch(u, own.id, bill({ totalAmount: 9, date: lastMonth }));
    await settle();
    expect(await prisma.budgetAlert.count({ where: { userId: u.user.id } })).toBe(0);

    await post(u, bill({ totalAmount: 8.5 }));
    await settle();
    expect(await prisma.budgetAlert.count({ where: { userId: u.user.id } })).toBe(1);
    expect(alertsFor(u)).toHaveLength(1);
    expect(events).toEqual(['budget:alert']);
  }, SLOW);

  test('B8b create → delete → create again: one mail per level', async () => {
    const u = await verified();
    await setBudget(u, 'Bills', 10);
    const first = (await post(u, bill({ totalAmount: 8.5 }))).body;
    await settle();
    await del(u, first.id);
    await post(u, bill({ totalAmount: 8.5 }));
    await settle();
    expect(alertsFor(u)).toHaveLength(1);
  }, SLOW);

  test('B8c Arabic user: the alert mail is in Arabic and names «فواتير»', async () => {
    const u = await verified();
    await prisma.user.update({ where: { id: u.user.id }, data: { language: 'ar' } });
    await setBudget(u, 'Bills', 10);
    await post(u, bill({ totalAmount: 9 }));
    await settle();
    const [mail] = alertsFor(u);
    expect(mail.lang).toBe('ar');
    const { subject, text: body } = emailAr.budgetAlert({ firstName: 'Test', alert: mail.alert });
    expect(`${subject}${body}`).toContain('فواتير');
    expect(`${subject}${body}`).not.toContain('Bills');
  }, SLOW);
});

describe('B12 note never reaches AI or the report (A8)', () => {
  test.each(['en', 'ar'])('%s', async (lang) => {
    const u = await verified();
    for (let i = 0; i < 3; i++) await post(u, bill({ note: 'NOTE-MARKER-1', totalAmount: 5 + i }));
    const today = new Date().toISOString().slice(0, 10);
    ai.next(() => reply([toolUse('l1', 'list_receipts', { from: `${today.slice(0, 8)}01`, to: today, limit: 20 })], { stop_reason: 'tool_use' }));
    ai.next(() => reply([text('Here are your receipts.')]));
    const chat = await request(app).post('/api/ai/chat').set(auth(u.token)).set('Accept-Language', lang)
      .send({ question: 'List my receipts', tzOffsetMinutes: 180 });
    expect(chat.status).toBe(200);
    const report = await request(app).get('/api/ai/report?period=1m&tzOffsetMinutes=180')
      .set(auth(u.token)).set('Accept-Language', lang);
    expect(report.status).toBe(200);
    expect(ai.seen.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(ai.seen)).toContain('Electricity');
    expect(JSON.stringify(ai.seen)).not.toContain('NOTE-MARKER-1');
    expect(JSON.stringify(report.body)).not.toContain('NOTE-MARKER-1');
  }, SLOW);
});

describe('B16 Arabic replies', () => {
  test('a 400 rule-3 and the limiter 429 come back in Arabic', async () => {
    const u = await registerUser(app);
    const res = await post(u, bill({ storeName: '' }), app, 'ar');
    expect(res.body).toEqual({ error: 'يلزم إدخال مكان الدفع (من 1 إلى 60 حرفًا).' });
    expect(res.headers.vary).toMatch(/Accept-Language/);
    const limited = createApp({ rateLimit: { ownReceipts: { limit: 0 } } });
    const blocked = await post(u, bill(), limited, 'ar');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: 'تغييرات كثيرة. يمكنك المحاولة بعد دقائق.' });
  }, SLOW);
});

describe('B10 schema', () => {
  test('ensureSchema runs twice; old rows read store; the CHECK refuses other values', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    await ensureSchema();
    const u = await registerUser(app);
    const id = await buyAtStore(u, 1);
    const row = await prisma.receipt.findUnique({ where: { id } });
    expect(row.source).toBe('store');
    expect(row.addedAt).toBeInstanceOf(Date);
    await expect(prisma.$executeRaw`UPDATE nexus_receipts SET source = 'x' WHERE id = ${id}`).rejects.toThrow();
  }, SLOW);
});
