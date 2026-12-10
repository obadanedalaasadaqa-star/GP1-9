// Phase 22: POST /api/pos/ai/chat (D2 to D5, S88, S89, S91). fakeAi only: no real model call.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const Anthropic = require('@anthropic-ai/sdk');
const prisma = require('../src/lib/prisma');
const { createApp } = require('../src/app');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { sell, line, payBody, restock } = require('./posBillHelpers');
const L = require('./loyaltyHelpers');
const { makeFakeAi, reply, text, toolUse } = require('./fakeAi');
const { NO_BILLS_ANSWER } = require('../src/lib/businessAi');
const { NO_BILLS_ANSWER_AR } = require('../src/lib/i18n/aiLang');
const businessAiQueries = require('../src/lib/businessAiQueries');
const spendingQueries = require('../src/lib/spendingQueries');

jest.setTimeout(180_000);
const ai = makeFakeAi();
const app = createApp({ rateLimit: false, aiClient: ai.client });
const QUESTION = 'What is my net this month?';
const ask = (who, body = { question: QUESTION }, a = app, headers = {}) =>
  request(a).post('/api/pos/ai/chat').set(P.bearer(who.token)).set(headers).send(body);
const usage = (bid) => prisma.$queryRaw`SELECT kind, count, "inputTokens", "outputTokens" FROM nexus_business_ai_usage WHERE "businessId" = ${bid}`;
const sdkError = (status) => Anthropic.APIError.generate(status, { error: { type: 'x', message: 'm' } }, 'm', new Headers());
const todayOf = (req) => /\((\d{4}-\d{2}-\d{2})\)/.exec(req.system[1].text)[1];
const sale = (shop, item = shop.item, qty = 2) => sell(app, shop.till, payBody([line(item, qty)]));

// Calls every tool once, then quotes the summary's net.
function allTools(req) {
  const last = req.messages.at(-1);
  const results = Array.isArray(last.content) ? last.content.filter((b) => b.type === 'tool_result') : [];
  if (results.length) {
    let s = {};
    try { s = JSON.parse(results[0].content); } catch { /* an is_error text */ }
    return reply([text(s.net ? `Net sales were ${s.net} JD.` : 'I could not load that.')]);
  }
  const to = todayOf(req);
  const from = `${to.slice(0, 8)}01`;
  return reply([
    toolUse('t1', 'get_sales_summary', { from, to }),
    toolUse('t2', 'compare_periods', { a_from: from, a_to: to, b_from: '2020-01-01', b_to: '2020-01-02' }),
    toolUse('t3', 'get_sales_trend', { from, to, by: 'day' }),
    toolUse('t4', 'get_item_sales', { from, to }),
    toolUse('t5', 'get_stock', {}),
  ], { stop_reason: 'tool_use' });
}

let A; let B; let cust;
beforeAll(async () => {
  A = await L.shop(app);
  B = await L.shop(app);
  await prisma.businessStaff.update({ where: { id: A.till.staff.id }, data: { lastName: 'Lastmarker' } });
  const zz = await P.addItem(app, B.biz, { name: 'ZZ-B-ONLY', priceFils: 7000 });
  await restock(app, B.biz, zz, 10);
  await sale(B, zz, 3);
  await sale(A, A.item, 2); // 16.000 JD
  cust = await L.customer(app);
  await L.givePoints(A.bid, cust.user.id, 10);
});
afterAll(async () => { await P.cleanupPos(); await cleanup(); });
beforeEach(() => {
  ai.reset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('D2 happy path: the answer quotes the tool net, one slot and tokens recorded for the business', async () => {
  ai.always(allTools);
  const res = await ask(A.biz);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    answer: 'Net sales were 16.000 JD.', toolsUsed: ['get_sales_summary', 'compare_periods', 'get_sales_trend', 'get_item_sales', 'get_stock'],
    remainingToday: 29,
  });
  const [row] = (await usage(A.bid)).filter((r) => r.kind === 'biz_chat');
  expect(Number(row.count)).toBeGreaterThanOrEqual(1);
  expect(row.inputTokens).toBeGreaterThan(0);
  expect(JSON.stringify(console.log.mock.calls)).not.toContain(QUESTION);
});

test('D2 follow-up: a valid history goes to the model as earlier messages', async () => {
  ai.always(allTools);
  const history = [{ role: 'user', text: 'Hello there' }, { role: 'assistant', text: 'Hi, ask me about sales.' }];
  expect((await ask(A.biz, { question: QUESTION, history })).status).toBe(200);
  expect(ai.seen[0].messages.slice(0, 2).map((m) => m.content)).toEqual(['Hello there', 'Hi, ask me about sales.']);
});

test('D3 isolation: B\'s names and totals never reach the model or the answer', async () => {
  ai.always(allTools);
  const res = await ask(A.biz);
  const dump = JSON.stringify(ai.seen);
  expect(dump).toContain('Dog food');
  expect(dump).not.toContain('ZZ-B-ONLY');
  expect(dump).not.toContain('21.000'); // B's 3 x 7.000
  expect(res.body.answer).not.toContain('ZZ-B-ONLY');
});

test('D3 forged input: an extra businessId is an is_error tool result and no B data appears', async () => {
  ai.next((req) => reply([toolUse('f1', 'get_sales_summary', { from: '2026-01-01', to: '2026-01-02', businessId: B.bid })], { stop_reason: 'tool_use' }));
  ai.next(() => reply([text('I could not load that.')]));
  const res = await ask(A.biz);
  expect(res.status).toBe(200);
  const result = ai.seen[1].messages.at(-1).content[0];
  expect(result.is_error).toBe(true);
  expect(result.content).toBe('Unknown field: businessId.'); // the model's own forged id is only echoed back by name
  expect(JSON.stringify(ai.seen)).not.toContain('ZZ-B-ONLY');
});

test('D3 gates: nothing reaches the model', async () => {
  const pending = await P.ownerReady(app);
  const suspended = await L.shop(app);
  await P.setStatus(suspended.bid, 'suspended');
  const unverified = await P.registerBusiness(app);
  expect((await ask(A.till)).body).toMatchObject({ code: 'owner_only' });
  expect((await ask(A.till)).status).toBe(403);
  const p = await ask(pending);
  expect(p.status).toBe(403);
  expect(p.body).toEqual({ error: 'Ask AI opens once Nexus approves this business.', code: 'not_active' });
  expect((await ask(suspended.biz)).body.code).toBe('suspended');
  expect((await ask(unverified)).body.code).toBe('unverified');
  expect((await request(app).post('/api/pos/ai/chat').send({ question: QUESTION })).status).toBe(401);
  expect(ai.create).not.toHaveBeenCalled();
});

describe('D4 cost bounds', () => {
  test('no AI key: 503 before anything else', async () => {
    const off = createApp({ rateLimit: false, aiClient: null });
    const res = await ask(A.biz, { question: QUESTION }, off);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('Ask AI is not set up on this server.');
  });

  test('no sales at all: the fixed answer, no model call, no usage row (Arabic too)', async () => {
    const empty = await L.shop(app);
    const en = await ask(empty.biz);
    expect(en.body).toEqual({ answer: NO_BILLS_ANSWER, toolsUsed: [], remainingToday: null });
    expect((await ask(empty.biz, { question: QUESTION }, app, { 'Accept-Language': 'ar' })).body.answer).toBe(NO_BILLS_ANSWER_AR);
    expect(ai.create).not.toHaveBeenCalled();
    expect(await usage(empty.bid)).toHaveLength(0);
  });

  test('the per-business daily cap: the 3rd question is 429', async () => {
    const shop = await L.shop(app);
    await sale(shop);
    const capped = createApp({ rateLimit: false, aiClient: ai.client, aiCaps: { business: { chatPerDay: 2 } } });
    ai.always(allTools);
    expect((await ask(shop.biz, { question: QUESTION }, capped)).status).toBe(200);
    expect((await ask(shop.biz, { question: QUESTION }, capped)).status).toBe(200);
    const third = await ask(shop.biz, { question: QUESTION }, capped);
    expect(third.status).toBe(429);
    expect(third.body.error).toBe("You've reached today's limit of 2 questions. Try again tomorrow.");
  });

  test('a model error is 502 and the tokens are still recorded; an unmapped error is 500 and records too (S91)', async () => {
    const shop = await L.shop(app);
    await sale(shop);
    ai.always(() => { throw sdkError(500); });
    expect((await ask(shop.biz)).status).toBe(502);
    ai.reset();
    ai.always(() => { throw new TypeError('boom'); });
    const res = await ask(shop.biz);
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Failed to answer.');
    expect(JSON.stringify(console.error.mock.calls)).not.toContain('boom');
    // an invented number twice: 502, and the paid calls count
    ai.reset();
    ai.always(() => reply([text('You sold 777 JD.')]));
    expect((await ask(shop.biz)).status).toBe(502);
    const [row] = await usage(shop.bid);
    expect(row.inputTokens).toBeGreaterThan(0);
    expect(ai.create).toHaveBeenCalledTimes(2);
  });
});

test('validation: bad question, history and time zone are 400', async () => {
  for (const body of [{ question: '' }, { question: 'x'.repeat(501) }, { question: QUESTION, history: [{ role: 'assistant', text: 'a' }] },
    { question: QUESTION, history: Array.from({ length: 11 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: 't' })) },
    { question: QUESTION, history: [{ role: 'user', text: 'a', extra: 1 }, { role: 'assistant', text: 'b' }] },
    { question: QUESTION, tzOffsetMinutes: 'abc' }]) {
    expect((await ask(A.biz, body)).status).toBe(400);
  }
  expect(ai.create).not.toHaveBeenCalled();
});

test('D5: Arabic requests send the Arabic prompt', async () => {
  ai.always(allTools);
  await ask(A.biz, { question: QUESTION }, app, { 'Accept-Language': 'ar' });
  expect(ai.seen[0].system[0].text).toContain('"د.أ" after amounts');
});

test('S88: the model sees exactly the 5 business tools, and an app tool name is refused with no query', async () => {
  const spies = [jest.spyOn(businessAiQueries, 'salesTrend'), jest.spyOn(spendingQueries, 'queryRange'), jest.spyOn(spendingQueries, 'queryReceipts')];
  ai.next(() => reply([toolUse('x1', 'get_spending_summary', { from: '2026-01-01', to: '2026-01-02' })], { stop_reason: 'tool_use' }));
  ai.next(() => reply([text('I could not load that.')]));
  await ask(A.biz);
  expect(ai.seen[0].tools.map((t) => t.name)).toEqual(['get_sales_summary', 'compare_periods', 'get_sales_trend', 'get_item_sales', 'get_stock']);
  expect(ai.seen[1].messages.at(-1).content[0].is_error).toBe(true);
  for (const s of spies) expect(s).not.toHaveBeenCalled();
});

test('S89: first names only; no ids, code, storeId or customer data reach the provider', async () => {
  ai.always(allTools);
  await ask(A.biz);
  const dump = JSON.stringify(ai.seen);
  expect(dump).toContain('Sami');
  const store = await prisma.business.findUnique({ where: { id: A.bid }, select: { storeId: true } });
  for (const secret of ['Lastmarker', A.bid, A.biz.business.code, store.storeId, A.till.staff.id, A.biz.staff.id, A.item.id, cust.user.id, cust.user.email]) {
    expect(dump).not.toContain(secret);
  }
});
