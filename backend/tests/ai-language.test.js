// T-B8 (Phase 14, E3/E4/D5/P1): the AI in Arabic. Fake AI only, mail mock.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const request = require('supertest');
const prisma = require('../src/lib/prisma');
const mailer = require('./mailerMock');
const { makeApp, registerUser, verifyUser, cleanup } = require('./helpers');
const { makeFakeAi, wait, defaultReport } = require('./fakeAi');
const { auth, jordanBounds, seededUser } = require('./aiHelpers');
const { translateError } = require('../src/lib/i18n/localizeErrors');
const { NO_RECEIPTS_ANSWER_AR } = require('../src/lib/i18n/aiLang');
const { NO_RECEIPTS_ANSWER } = require('../src/routes/ai');

const SLOW = 120_000;
const ai = makeFakeAi();
const app = makeApp({ aiClient: ai.client });
const BOUNDS = jordanBounds();
const insight = (token, lang, a = app) => request(a).get('/api/ai/insight').set(auth(token))
  .set(lang ? { 'Accept-Language': lang } : {}).query({ bounds: BOUNDS.join(',') });
const report = (token, lang, a = app) => request(a).get('/api/ai/report').set(auth(token))
  .set(lang ? { 'Accept-Language': lang } : {}).query({ period: '1m', tzOffsetMinutes: 180 });

beforeEach(() => ai.reset());
afterAll(cleanup);

test('E3: ar-JO then ar-EG share one AI call; en makes a second; the Arabic prompt is used', async () => {
  const u = await seededUser(app);
  expect((await insight(u.token, 'ar-JO')).status).toBe(200);
  expect((await insight(u.token, 'ar-EG')).body.cached).toBe(true);
  expect(ai.create).toHaveBeenCalledTimes(1);
  expect(ai.seen[0].system).toContain('Modern Standard Arabic');
  expect(JSON.stringify(ai.seen[0])).not.toMatch(/accept-language|@nexus\.test/i); // E5
  expect((await insight(u.token)).status).toBe(200);
  expect(ai.create).toHaveBeenCalledTimes(2);
  expect(ai.seen[1].system).not.toContain('Arabic');
}, SLOW);

test('E4: with insightPerDay 1, en then ar is a 429 with the Arabic cap text; one AI call', async () => {
  const capped = makeApp({ aiClient: ai.client, aiCaps: { insightPerDay: 1 } });
  const u = await seededUser(capped);
  expect((await insight(u.token, undefined, capped)).status).toBe(200);
  const res = await insight(u.token, 'ar', capped);
  expect(res.status).toBe(429);
  expect(res.body.error).toBe(translateError("You've reached today's limit of new insights. Try again tomorrow."));
  expect(ai.create).toHaveBeenCalledTimes(1);
}, SLOW);

test('D5: emailing in ar when only an en report is saved: 200, no AI call, ar email without AI text', async () => {
  const u = await seededUser(app);
  expect((await report(u.token)).body.ai.status).toBe('ready'); // en saved
  ai.reset();
  mailer.sendReportEmail.mockClear();
  const res = await request(app).post('/api/ai/report/email').set(auth(u.token)).set({ 'Accept-Language': 'ar' })
    .send({ period: '1m', tzOffsetMinutes: 180 });
  expect(res.status).toBe(200);
  expect(ai.create).not.toHaveBeenCalled();
  const sent = mailer.sentReports.at(-1);
  expect(sent.lang).toBe('ar');
  expect(sent.report.ai.status).toBe('unavailable');
}, SLOW);

test('P1: report ai.error in Arabic (not set up, and the cap); labels stay English; en unchanged', async () => {
  const u = await seededUser(app);
  const off = makeApp({ aiClient: null });
  const en = await report(u.token, undefined, off);
  const ar = await report(u.token, 'ar', off);
  expect(en.body.ai.error).toBe('AI summary is not set up on this server.');
  expect(ar.body.ai.error).toBe(translateError('AI summary is not set up on this server.'));
  expect(ar.body.range.label).toBe(en.body.range.label);
  expect(ar.body.byMonth.map((m) => m.label)).toEqual(en.body.byMonth.map((m) => m.label));

  // One report a day: the English one uses it, so the Arabic one (a new
  // hash, E3/E4) is capped.
  const capped = makeApp({ aiClient: ai.client, aiCaps: { reportPerDay: 1 } });
  expect((await report(u.token, undefined, capped)).body.ai.status).toBe('ready');
  const c = await report(u.token, 'ar', capped);
  expect(c.body.ai.error).toBe(translateError(
    "You've reached today's limit of AI report summaries. The numbers are still up to date."));
}, SLOW);

test('P1: two parallel ar requests both get Arabic; the saved row stays as written', async () => {
  const u = await seededUser(app);
  ai.always(async (req) => { await wait(300); return defaultReport(req); });
  const [a, b] = await Promise.all([report(u.token, 'ar'), report(u.token, 'ar')]);
  expect(a.status).toBe(200);
  expect(b.status).toBe(200);
  expect(ai.create).toHaveBeenCalledTimes(1);
  expect(a.body.ai.status).toBe('ready');
  const row = await prisma.aiReport.findFirst({ where: { userId: u.user.id } });
  expect(row.headline).toBe(a.body.ai.headline);
}, SLOW);

test('chat with no receipts: the Arabic fixed answer, no AI call; English unchanged', async () => {
  const u = await registerUser(app);
  await verifyUser(u.user.id);
  const send = (lang) => request(app).post('/api/ai/chat').set(auth(u.token)).set(lang ? { 'Accept-Language': lang } : {})
    .send({ question: 'كم أنفقت؟', history: [], tzOffsetMinutes: 180 });
  const ar = await send('ar');
  expect(ar.status).toBe(200);
  expect(ar.body.answer).toBe(NO_RECEIPTS_ANSWER_AR);
  expect((await send()).body.answer).toBe(NO_RECEIPTS_ANSWER);
  expect(ai.create).not.toHaveBeenCalled();
}, SLOW);
