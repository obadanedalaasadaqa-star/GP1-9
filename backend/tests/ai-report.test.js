jest.mock('../src/lib/mailer', () => require('./mailerMock'));

const http = require('http');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const mailer = require('./mailerMock');
const { makeApp, registerUser, verifyUser, cleanup } = require('./helpers');
const { makeFakeAi, json, wait, defaultReport } = require('./fakeAi');
const { auth, seededUser, addReceipt, usageRow, TZ } = require('./aiHelpers');
const { todayLocal, addMonthsClamped, localDayToUtc } = require('../src/lib/aiDates');

const SLOW = 120_000;

const ai = makeFakeAi();
const app = makeApp({ aiClient: ai.client });
const getReport = (token, query = 'period=1m', a = app) =>
  request(a).get(`/api/ai/report?${query}&tzOffsetMinutes=180`).set(auth(token));
const emailReport = (token, body = { period: '1m', tzOffsetMinutes: 180 }, a = app) =>
  request(a).post('/api/ai/report/email').set(auth(token)).send(body);
const today = () => todayLocal(new Date(), TZ);
const reportRows = (userId) => prisma.aiReport.findMany({ where: { userId } });

afterAll(cleanup);
beforeEach(() => {
  ai.reset();
  mailer.sentReports.length = 0;
  mailer.sendReportEmail.mockClear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('GET /api/ai/report', () => {
  test('R-1 numbers for the demo data', async () => {
    const u = await seededUser(app);
    const res = await getReport(u.token);
    expect(res.status).toBe(200);
    const b = res.body;
    expect(b.range).toMatchObject({ period: '1m', from: `${today().slice(0, 8)}01`, to: today() });
    expect(b.totals).toEqual({ total: 287.99, receipts: 7, average: 41.141 });
    expect(b.byCategory.map((c) => [c.category, c.total, c.sharePercent])).toEqual([
      ['Electronics', 89.99, 31], ['Supermarket', 76.75, 27], ['Clothing', 67, 23], ['Food', 31.25, 11], ['Pharmacy', 23, 8],
    ]);
    expect(b.topStores[0]).toEqual({ storeName: 'iStore', total: 89.99, receipts: 1 });
    expect(b.biggestReceipts.map((r) => r.total)).toEqual([89.99, 67, 45.5, 31.25, 23]);
    expect(b.byMonth).toHaveLength(1);
    expect(b.byMonth[0]).toMatchObject({ total: 287.99, receipts: 7 });
    expect(b.comparison.isNew).toBe(true);
    expect(b.ai).toMatchObject({ status: 'ready', cached: false, headline: 'You spent 287.99 JD in this period.' });
    expect(JSON.stringify(b)).not.toMatch(/"id"|userId/);
  }, SLOW);

  test('R-2 numbers equal Trends (/stats) for the same month', async () => {
    const u = await seededUser(app);
    const first = `${today().slice(0, 8)}01`;
    const bounds = [localDayToUtc(first, TZ), localDayToUtc(addMonthsClamped(first, 1), TZ)].map((d) => d.toISOString());
    const stats = await request(app).get('/api/user/stats').set(auth(u.token)).query({ bounds: bounds.join(',') });
    const rep = await getReport(u.token);
    const p = stats.body.periods[0];
    expect(rep.body.totals.total).toBe(p.total);
    expect(rep.body.byCategory.map((c) => c.total)).toEqual(p.byCategory.map((c) => c.total));
  }, SLOW);

  test('R-3 the AI text is cached; a new receipt writes it again', async () => {
    const u = await seededUser(app);
    const first = await getReport(u.token);
    const second = await getReport(u.token);
    expect(second.body.ai.cached).toBe(true);
    expect(second.body.totals).toEqual(first.body.totals);
    expect(ai.create).toHaveBeenCalledTimes(1);
    await addReceipt(app, u.token, 'Shop', 'Food', 5);
    const third = await getReport(u.token);
    expect(third.body.ai.cached).toBe(false);
    expect(third.body.totals.total).toBe(292.99);
  }, SLOW);

  test('R-4 previous period', async () => {
    const u = await seededUser(app);
    const lastMonthFirst = addMonthsClamped(`${today().slice(0, 8)}01`, -1);
    await prisma.receipt.create({
      data: {
        userId: u.user.id, storeName: 'KFC', category: 'Food', totalAmount: 50, items: ['x'],
        createdAt: new Date(localDayToUtc(lastMonthFirst, TZ).getTime() + 12 * 3600_000),
      },
    });
    const res = await getReport(u.token);
    expect(res.body.comparison).toMatchObject({ previousTotal: 50, changePercent: 476, isNew: false });
    expect(res.body.byCategory.find((c) => c.category === 'Food').previousTotal).toBe(50);
  }, SLOW);

  test('R-5 custom ranges and validation', async () => {
    const u = await registerUser(app);
    const ok = await getReport(u.token, 'period=custom&from=2026-01-01&to=2026-01-31');
    expect(ok.status).toBe(200);
    expect(ok.body.range.label).toBe('1 – 31 Jan 2026');
    const cases = [
      ['period=2m', 'period must be 1m, 3m, 6m, 1y or custom.'],
      ['period=custom&from=abc&to=2026-01-02', 'from and to must be dates (YYYY-MM-DD).'],
      ['period=custom&from=2026-01-05&to=2026-01-02', 'from must be on or before to.'],
      ['period=custom&from=2026-01-05&to=2099-01-02', "The report can't end in the future."],
      ['period=custom&from=2023-01-01&to=2025-06-01', 'Reports can cover at most 2 years.'],
      ['period=custom&from=2019-12-01&to=2020-01-02', 'Reports start from 2020.'],
    ];
    for (const [q, error] of cases) {
      const res = await getReport(u.token, q);
      expect([res.status, res.body]).toEqual([400, { error }]);
    }
    const tz = await request(app).get('/api/ai/report?period=1m&tzOffsetMinutes=abc').set(auth(u.token));
    expect(tz.status).toBe(400);
    expect((await getReport(u.token, 'period=3m&from=junk&to=junk')).status).toBe(200);
  }, SLOW);

  test('R-6 AI failing never hides numbers; tokens still recorded', async () => {
    const u = await seededUser(app);
    ai.next(() => json({ headline: 'You spent 999.99 JD.', narrative: 'x', tips: ['y'] }));
    const res = await getReport(u.token);
    expect(res.status).toBe(200);
    expect(res.body.totals.total).toBe(287.99);
    expect(res.body.ai).toEqual({ status: 'unavailable', error: 'AI summary is not available right now.' });
    expect(await reportRows(u.user.id)).toHaveLength(0);
    expect(await usageRow(u.user.id, 'report')).toEqual({ count: 1, inputTokens: 700, outputTokens: 400 });

    const off = await getReport(u.token, 'period=1m', makeApp({ aiClient: null }));
    expect(off.body.ai).toEqual({ status: 'unavailable', error: 'AI summary is not set up on this server.' });
    expect(off.body.totals.total).toBe(287.99);

    const few = await registerUser(app);
    await addReceipt(app, few.token, 'A', 'Food', 1);
    expect((await getReport(few.token)).body.ai).toEqual({ status: 'not_enough_data', receiptCount: 1, minReceipts: 3 });
  }, SLOW);

  test('R-7 daily AI report cap', async () => {
    const capped = makeApp({ aiClient: ai.client, aiCaps: { reportPerDay: 1 } });
    const u = await seededUser(app);
    expect((await getReport(u.token, 'period=1m', capped)).body.ai.status).toBe('ready');
    const other = await getReport(u.token, 'period=3m', capped);
    expect(other.status).toBe(200);
    expect(other.body.totals.total).toBe(287.99);
    expect(other.body.ai).toEqual({
      status: 'unavailable', error: "You've reached today's limit of AI report summaries. The numbers are still up to date.",
    });
    const again = await getReport(u.token, 'period=1m', capped);
    expect(again.body.ai).toMatchObject({ status: 'ready', cached: true });
  }, SLOW);

  test('R-8 privacy', async () => {
    const u = await seededUser(app);
    await getReport(u.token);
    const sent = JSON.stringify(ai.seen);
    for (const bad of [u.email, u.user.serialNumber, u.user.id]) expect(sent).not.toContain(bad);
    expect(ai.seen[0].messages[0].content).not.toMatch(/"id"|userId/);
  }, SLOW);

  test('R-9 Express 4 survival: a failed save still returns the numbers', async () => {
    const u = await seededUser(app);
    const spy = jest.spyOn(prisma.aiReport, 'upsert').mockRejectedValueOnce(new Error('db'));
    const res = await getReport(u.token);
    expect(res.status).toBe(200);
    expect(res.body.totals.total).toBe(287.99);
    expect(res.body.ai).toEqual({ status: 'unavailable', error: 'Could not write the AI summary this time.' });
    expect(spy).toHaveBeenCalled();
    expect(await reportRows(u.user.id)).toHaveLength(0);
    expect((await request(app).get('/api/health')).status).toBe(200);

    const raw = jest.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('db'));
    const failed = await getReport(u.token);
    expect([failed.status, failed.body]).toEqual([500, { error: 'Failed to build report.' }]);
    expect(raw).toHaveBeenCalled();
    expect((await getReport(u.token)).status).toBe(200);
  }, SLOW);

  test('R-10 one slot per shared call; a rejected shared promise is handled', async () => {
    const u = await seededUser(app);
    ai.next(async (req) => { await wait(300); return defaultReport(req); });
    const [a, b] = await Promise.all([getReport(u.token), getReport(u.token)]);
    expect(a.body.ai.status).toBe('ready');
    expect(b.body.ai.status).toBe('ready');
    expect(a.body.ai.createdAt).toBe(b.body.ai.createdAt);
    expect(ai.create).toHaveBeenCalledTimes(1);
    expect((await usageRow(u.user.id, 'report')).count).toBe(1);

    // (2) The re-read inside the shared promise rejects: 500, no unhandled
    // rejection (jest-circus would fail this test), and the next GET works.
    const spy = jest.spyOn(prisma.aiReport, 'findUnique')
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('db'));
    const res = await getReport(u.token, 'period=3m');
    expect([res.status, res.body]).toEqual([500, { error: 'Failed to build report.' }]);
    await new Promise((r) => setImmediate(r));
    expect(spy).toHaveBeenCalledTimes(2);
    expect((await getReport(u.token, 'period=3m')).status).toBe(200);
  }, SLOW);

  test('R-11 the saved row is read again inside the shared promise', async () => {
    const u = await seededUser(app);
    expect((await getReport(u.token)).body.ai.cached).toBe(false);
    const spy = jest.spyOn(prisma.aiReport, 'findUnique').mockResolvedValueOnce(null);
    const res = await getReport(u.token);
    expect(res.body.ai).toMatchObject({ status: 'ready', cached: true });
    expect(ai.create).toHaveBeenCalledTimes(1);
    expect((await usageRow(u.user.id, 'report')).count).toBe(1);
    expect(spy).toHaveBeenCalled();
  }, SLOW);
});

describe('POST /api/ai/report/email', () => {
  test('E-1 unverified: 403, nothing sent, no slot', async () => {
    const u = await seededUser(app, { verified: false });
    const res = await emailReport(u.token);
    expect([res.status, res.body]).toEqual([403, { error: 'Verify your email first to get reports by email.' }]);
    expect(mailer.sentReports).toHaveLength(0);
    expect(await usageRow(u.user.id, 'report_email')).toBeNull();
  }, SLOW);

  test('E-2 verified: sent to their address; a viewed report is reused', async () => {
    const u = await seededUser(app);
    await verifyUser(u.user.id);
    await getReport(u.token);
    expect(ai.create).toHaveBeenCalledTimes(1);
    const res = await emailReport(u.token);
    expect([res.status, res.body]).toEqual([200, { message: `Report sent to ${u.email}.` }]);
    expect(mailer.sentReports).toHaveLength(1);
    expect(mailer.sentReports[0].to).toBe(u.email);
    expect(mailer.sentReports[0].report.totals.total).toBe(287.99);
    expect(mailer.sentReports[0].report.ai.cached).toBe(true);
    expect(ai.create).toHaveBeenCalledTimes(1);
  }, SLOW);

  test('E-8 no saved AI text: sent without a new Claude call; tz passed on', async () => {
    const u = await seededUser(app);
    await verifyUser(u.user.id);
    const res = await emailReport(u.token);
    expect(res.status).toBe(200);
    expect(ai.create).not.toHaveBeenCalled();
    expect(mailer.sentReports[0].report.ai.status).toBe('unavailable');
    expect(mailer.sentReports[0].report.totals.total).toBe(287.99);
    expect(mailer.sentReports[0].tz).toBe(180);
    expect(await usageRow(u.user.id, 'report')).toBeNull();
  }, SLOW);

  test('E-3 no key: still sent, AI unavailable', async () => {
    const u = await seededUser(app);
    await verifyUser(u.user.id);
    const res = await emailReport(u.token, undefined, makeApp({ aiClient: null }));
    expect(res.status).toBe(200);
    expect(mailer.sentReports[0].report.ai.status).toBe('unavailable');
  }, SLOW);

  test('E-4 burst limit and daily cap', async () => {
    const u = await seededUser(app);
    await verifyUser(u.user.id);
    const burst = makeApp({ aiClient: ai.client, rateLimit: { aiReportEmail: { limit: 1 } } });
    expect((await emailReport(u.token, undefined, burst)).status).toBe(200);
    const second = await emailReport(u.token, undefined, burst);
    expect([second.status, second.body]).toEqual([429, { error: 'Too many report emails. Try again later.' }]);
    // E-7: the burst rejection used no daily slot.
    expect((await usageRow(u.user.id, 'report_email')).count).toBe(1);

    const v = await seededUser(app);
    await verifyUser(v.user.id);
    const capped = makeApp({ aiClient: ai.client, aiCaps: { emailPerDay: 1 } });
    expect((await emailReport(v.token, undefined, capped)).status).toBe(200);
    const over = await emailReport(v.token, undefined, capped);
    expect([over.status, over.body]).toEqual([429, { error: "You've reached today's limit of 1 report emails. Try again tomorrow." }]);
  }, SLOW);

  test('E-5 mailer failure: 502', async () => {
    const u = await seededUser(app);
    await verifyUser(u.user.id);
    mailer.sendReportEmail.mockRejectedValueOnce(new Error('smtp down'));
    const res = await emailReport(u.token);
    expect([res.status, res.body]).toEqual([502, { error: 'Could not send the email. Try again later.' }]);
  }, SLOW);

  test('E-6 validation and auth', async () => {
    const u = await registerUser(app);
    const res = await emailReport(u.token, { period: 'week' });
    expect([res.status, res.body]).toEqual([400, { error: 'period must be 1m, 3m, 6m, 1y or custom.' }]);
    expect((await request(app).post('/api/ai/report/email').send({ period: '1m' })).status).toBe(401);
  }, SLOW);
});

// Audit L3: a new AI summary needs a verified email; the numbers do not.
describe('GET /api/ai/report: verified email', () => {
  test('R-12 unverified: 200 with the numbers, AI unavailable with the verify text, no Claude call', async () => {
    const u = await seededUser(app, { verified: false });
    const res = await getReport(u.token);
    expect(res.status).toBe(200);
    expect(res.body.totals).toEqual({ total: 287.99, receipts: 7, average: 41.141 });
    expect(res.body.ai).toEqual({ status: 'unavailable', error: 'Verify your email to get the AI summary.' });
    expect(ai.create).not.toHaveBeenCalled();
    expect(await usageRow(u.user.id, 'report')).toBeNull();
  }, SLOW);

  test('R-13 verified: the AI summary as before', async () => {
    const u = await seededUser(app);
    const res = await getReport(u.token);
    expect(res.body.ai.status).toBe('ready');
    expect(ai.create).toHaveBeenCalledTimes(1);
  }, SLOW);
});

// Phase 14 add-on: the PDF the app made, as an optional base64 `pdf` field.
describe('POST /api/ai/report/email: PDF attachment', () => {
  const pdfBuf = (middle = '') => Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n${middle}trailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  const b64 = (buf) => buf.toString('base64');
  const body = (pdf) => ({ period: '1m', tzOffsetMinutes: 180, pdf });
  const expectedName = () => {
    const from = `${today().slice(0, 8)}01`;
    const to = today();
    return from === to ? `Nexus-report-${to}.pdf` : `Nexus-report-${from}-to-${to}.pdf`;
  };
  const UNREADABLE = { error: 'The PDF could not be read.' };
  const TOO_LARGE = { error: 'The PDF is too large.' };

  test('P-1 a valid PDF: 200, attached under the server-built name to their own address', async () => {
    const u = await seededUser(app);
    const buf = pdfBuf();
    const res = await emailReport(u.token, { ...body(b64(buf)), to: 'someone@else.test', name: '../evil.exe' });
    expect([res.status, res.body]).toEqual([200, { message: `Report sent to ${u.email}.` }]);
    expect(mailer.sentReports).toHaveLength(1);
    const sent = mailer.sentReports[0];
    expect(sent.to).toBe(u.email);
    expect(sent.attachment.name).toBe(expectedName());
    expect(sent.attachment.name).toMatch(/^Nexus-report-[0-9-]+(-to-[0-9-]+)?\.pdf$/);
    expect(Buffer.isBuffer(sent.attachment.content)).toBe(true);
    expect(sent.attachment.content.equals(buf)).toBe(true);
  }, SLOW);

  test('P-2 no pdf (old app): 200 with no attachment', async () => {
    const u = await seededUser(app);
    const res = await emailReport(u.token);
    expect(res.status).toBe(200);
    expect(mailer.sentReports[0].attachment).toBeNull();
  }, SLOW);

  test('P-3 not a non-empty string, bad base64, not a PDF, no %%EOF: 400, nothing sent', async () => {
    const u = await seededUser(app);
    const noEof = Buffer.from('%PDF-1.4\n1 0 obj\n<< >>\nendobj\n', 'latin1');
    for (const pdf of [123, null, '', [], {}, true, `${b64(pdfBuf()).slice(0, -4)}*AAA`, b64(Buffer.from('hello world!')),
      b64(noEof), 'AAA']) {
      const res = await emailReport(u.token, body(pdf));
      expect([res.status, res.body]).toEqual([400, UNREADABLE]);
    }
    expect(mailer.sentReports).toHaveLength(0);
    expect(await usageRow(u.user.id, 'report_email')).toBeNull();
  }, SLOW);

  test('P-4 active content is refused; short names inside a stream are fine, long names and fake streams are not', async () => {
    const u = await seededUser(app);
    const js = pdfBuf('2 0 obj\n<< /S /JavaScript /JS (app.alert(1)) >>\nendobj\n');
    expect([(await emailReport(u.token, body(b64(js)))).status]).toEqual([400]);
    for (const name of ['/Launch', '/EmbeddedFile', '/OpenAction 2 0 R', '/J#53 (x)', '/ObjStm']) {
      const res = await emailReport(u.token, body(b64(pdfBuf(`2 0 obj\n<< ${name} >>\nendobj\n`))));
      expect([res.status, res.body]).toEqual([400, UNREADABLE]);
    }
    // Security review finding 1: long names count anywhere, and a comment
    // naming "stream" (a fake stream hiding the catalog) is refused.
    const longInStream = pdfBuf('2 0 obj\n<< /Length 30 >>\nstream\n/JS /JavaScript /OpenAction\nendstream\nendobj\n');
    expect([(await emailReport(u.token, body(b64(longInStream)))).status]).toEqual([400]);
    const fake = pdfBuf('% >>stream\n2 0 obj\n<< /Type /Catalog /OpenAction 3 0 R >>\nendobj\n% endstream\n');
    expect([(await emailReport(u.token, body(b64(fake)))).status]).toEqual([400]);
    expect(mailer.sentReports).toHaveLength(0);
    const inStream = pdfBuf('2 0 obj\n<< /Length 15 >>\nstream\n/JS /J#53 /A#42\nendstream\nendobj\n');
    expect((await emailReport(u.token, body(b64(inStream)))).status).toBe(200);
    expect(mailer.sentReports).toHaveLength(1);
  }, SLOW);

  test('P-5 size: decoded over 3 MiB, base64 over 4,194,304 chars, body over 4.5 MiB → 413', async () => {
    const u = await seededUser(app);
    const big = Buffer.alloc(3 * 1024 * 1024 + 1, 0x20);
    pdfBuf().copy(big, 0, 0, 5);
    big.write('%%EOF\n', big.length - 6, 'latin1');
    const over = await emailReport(u.token, body(b64(big)));
    expect([over.status, over.body]).toEqual([413, TOO_LARGE]);
    const long = await emailReport(u.token, body('A'.repeat(4_194_305)));
    expect([long.status, long.body]).toEqual([413, TOO_LARGE]);
    const huge = await emailReport(u.token, body('A'.repeat(4_800_000)));
    expect([huge.status, huge.body]).toEqual([413, { error: 'Request body is too large.' }]);
    expect(mailer.sentReports).toHaveLength(0);
    expect(await usageRow(u.user.id, 'report_email')).toBeNull();
  }, SLOW);

  test('P-6 bad PDFs never use up quota: 6 bad, then a good one still gets 200', async () => {
    const u = await seededUser(app);
    const capped = makeApp({ aiClient: ai.client, aiCaps: { emailPerDay: 5 } });
    for (let i = 0; i < 6; i++) {
      expect((await emailReport(u.token, body('not*base64'), capped)).status).toBe(400);
    }
    expect((await emailReport(u.token, body(b64(pdfBuf())), capped)).status).toBe(200);
    expect((await usageRow(u.user.id, 'report_email')).count).toBe(1);
  }, SLOW);

  // The server answers 401 before it reads the 4 MB, and may close the socket
  // while the client is still writing, so read the reply with plain http and
  // ignore the write error that can follow it.
  function postBig(headers, payload) {
    return new Promise((resolve, reject) => {
      const server = app.listen(0, () => {
        const req = http.request({
          port: server.address().port, method: 'POST', path: '/api/ai/report/email',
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

  test('P-7 no token + 4 MB body → 401; unverified with a valid PDF → 403', async () => {
    const big = JSON.stringify(body('A'.repeat(4_000_000)));
    expect(await postBig({}, big)).toEqual({ status: 401, body: { error: 'Unauthorized — no token' } });
    expect((await postBig(auth('not-a-token'), big)).status).toBe(401);
    const u = await seededUser(app, { verified: false });
    const un = await emailReport(u.token, body(b64(pdfBuf())));
    expect([un.status, un.body]).toEqual([403, { error: 'Verify your email first to get reports by email.' }]);
    expect(mailer.sentReports).toHaveLength(0);
  }, SLOW);

  test('P-8 the bigger limit is on this route only: 200 kb to PATCH /api/user/me → 413', async () => {
    const u = await registerUser(app);
    const res = await request(app).patch('/api/user/me').set(auth(u.token))
      .send({ firstName: 'A'.repeat(200 * 1024) });
    expect([res.status, res.body]).toEqual([413, { error: 'Request body is too large.' }]);
    // GET /report keeps the default parser (no body) and still works.
    expect((await request(app).get('/api/ai/report?period=1m').set(auth(u.token))).status).toBe(200);
  }, SLOW);

  test('P-9 Accept-Language: ar → the two Arabic texts, same status', async () => {
    const u = await seededUser(app);
    const ar = (pdf) => request(app).post('/api/ai/report/email').set(auth(u.token))
      .set('Accept-Language', 'ar').send(body(pdf));
    const r1 = await ar('');
    expect([r1.status, r1.body]).toEqual([400, { error: 'تعذّرت قراءة ملف PDF.' }]);
    const r2 = await ar('A'.repeat(4_194_305));
    expect([r2.status, r2.body]).toEqual([413, { error: 'ملف PDF كبير جدًا.' }]);
  }, SLOW);

  test('P-10 no log line holds the base64 or the bytes', async () => {
    const u = await seededUser(app);
    const buf = pdfBuf(`2 0 obj\n<< /Length 64 >>\nstream\n${'Q'.repeat(64)}\nendstream\nendobj\n`);
    const pdf = b64(buf);
    const res = await emailReport(u.token, body(pdf));
    expect(res.status).toBe(200);
    mailer.sendReportEmail.mockRejectedValueOnce(new Error('Brevo 400: bad'));
    expect((await emailReport(u.token, body(pdf))).status).toBe(502);
    const logged = [...console.log.mock.calls, ...console.error.mock.calls]
      .map((args) => args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(' ')).join('\n');
    expect(logged).toContain(`[ai/report-email] sent user=${u.user.id} period=1m pdf=${buf.length}`);
    for (let i = 0; i + 40 <= pdf.length; i += 20) expect(logged).not.toContain(pdf.slice(i, i + 40));
    expect(logged).not.toContain('Q'.repeat(40));
  }, SLOW);
});
