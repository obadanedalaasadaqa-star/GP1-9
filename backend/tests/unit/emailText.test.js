// T-B5 (Phase 14, D2–D4): the Arabic emails, and the bidi rule in both
// languages. The real mailer with fetch (Brevo) mocked; nothing is sent.
jest.mock('nodemailer');

const MAIL_VARS = ['BREVO_API_KEY', 'MAIL_FROM', 'MAIL_FROM_NAME', 'GMAIL_USER', 'GMAIL_APP_PASSWORD'];
const saved = {};
let realFetch;

function loadMailer() {
  for (const name of MAIL_VARS) process.env[name] = '';
  Object.assign(process.env, { BREVO_API_KEY: 'test-brevo-key', MAIL_FROM: 'sender@example.com' });
  jest.resetModules();
  require('nodemailer').createTransport.mockReturnValue({ sendMail: jest.fn(async () => ({})) });
  return require('../../src/lib/mailer');
}
const lastBody = () => JSON.parse(global.fetch.mock.calls.at(-1)[1].body);

beforeAll(() => {
  for (const name of MAIL_VARS) saved[name] = process.env[name];
  realFetch = global.fetch;
});
afterAll(() => {
  for (const name of MAIL_VARS) process.env[name] = saved[name] ?? '';
  global.fetch = realFetch;
});
beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, status: 201, statusText: 'Created', json: async () => ({}) }));
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const BIDI = /[؜‎‏‪-‮⁦-⁩]/;
const ARABIC_DIGITS_OR_MARKS = /[٠-٩۰-۹‎‏‪-‮⁦-⁩؜]/;
const ENGLISH_MONTH = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b/;
const LEVANTINE = /كانون|شباط|آذار|نيسان|أيار|حزيران|تموز|أيلول|تشرين/;
const parts = (b) => [b.subject, b.textContent, b.htmlContent];

describe('D2: Arabic code emails', () => {
  test.each([
    ['sendVerificationEmail'], ['sendLoginCodeEmail'], ['sendPasswordResetEmail'],
  ])('%s: subject is the code and fixed words; HTML is RTL with the code in an LTR span', async (fn) => {
    const mailer = loadMailer();
    await mailer[fn]('a@example.com', 'Sara', '123456', 'ar');
    const b = lastBody();
    expect(b.subject).toMatch(/(^|[^0-9])[0-9]{6}([^0-9]|$)/);
    expect(b.subject).not.toMatch(ARABIC_DIGITS_OR_MARKS);
    expect(b.subject).not.toContain('Sara');
    expect(b.htmlContent).toContain('dir="rtl"');
    expect(b.htmlContent).toContain('<span dir="ltr">123456</span>');
    expect(b.textContent).toContain('123456');
  });
});

describe('D3: user and store values', () => {
  test.each(['ar', 'en'])('receipt email (%s): no bidi controls, no raw <b>, the amount exact', async (lang) => {
    const mailer = loadMailer();
    await mailer.sendReceiptEmail('a@example.com', '<b>‮', {
      storeName: 'A⁩‮evil', items: ['Milk‮ x2'], totalAmount: 12.5, pointsEarned: 12,
      createdAt: '2026-11-20T10:00:00.000Z',
    }, lang);
    const b = lastBody();
    for (const p of parts(b)) expect(p).not.toMatch(BIDI);
    expect(b.htmlContent).not.toContain('<b>');
    const total = lang === 'ar' ? '12.50 د.أ' : '12.50 JD';
    expect(b.htmlContent).toContain(total);
    expect(b.textContent).toContain('Aevil');
    if (lang === 'ar') expect(b.htmlContent).toContain('<bdi>Aevil</bdi>');
  });
});

describe('D3: AI text in the report email', () => {
  const report = () => ({
    range: { period: '1m', from: '2026-11-01', to: '2026-11-11', label: '1 – 11 Nov 2026', days: 11 },
    previous: { from: '2026-10-01', to: '2026-10-31', label: '1 – 31 Oct 2026' },
    totals: { total: 287.99, receipts: 7, average: 41.141 },
    comparison: { previousTotal: 100, previousReceipts: 2, difference: 187.99, changePercent: 188, isNew: false },
    byCategory: [{ category: 'Electronics', total: 89.99, receipts: 1, sharePercent: 31, previousTotal: 0 }],
    byMonth: [{ month: '2026-10', label: 'October 2026', total: 100, receipts: 2, partial: false },
      { month: '2026-11', label: 'November 2026', total: 287.99, receipts: 7, partial: true }],
    topStores: [{ storeName: 'Carre⁩‮four', total: 89.99, receipts: 1 }],
    biggestReceipts: [{ date: '2026-11-03T09:12:00.000Z', storeName: 'iStore', category: 'Elec⁩‮tronics', total: 89.99 }],
    ai: {
      status: 'ready',
      headline: 'Spending⁦ up',
      narrative: 'You spent⁩‮ 12.50 JD at A <b>x</b>',
      tips: ['Cook‏ at home', 'Shop⁧ less‬'],
    },
  });

  test.each(['ar', 'en'])('%s: no bidi control in subject, text or HTML; words survive; HTML escaped', async (lang) => {
    const mailer = loadMailer();
    const r = report();
    const before = JSON.stringify(r);
    await mailer.sendReportEmail('a@example.com', 'Sara', r, 0, lang);
    const b = lastBody();
    for (const p of parts(b)) expect(p).not.toMatch(BIDI);
    expect(b.textContent).toContain('You spent 12.50 JD at A');
    expect(b.textContent).toContain('- Cook at home');
    expect(b.textContent).toContain('- Shop less');
    expect(b.htmlContent).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(JSON.stringify(r)).toBe(before); // the shared report is never changed
  });
});

describe('D3: the weekly email (top store)', () => {
  const summary = () => ({
    label: '29 Nov – 5 Dec 2026', from: '2026-11-29', to: '2026-12-05',
    total: 75, receipts: 6, average: 12.5, previousTotal: 50, difference: 25, changePercent: 50,
    topCategories: [{ category: 'Food‮', total: 40, count: 3 }],
    topStore: { storeName: 'A⁩‮evil', total: 12.5, count: 2 },
    budgets: [{ category: 'Food', limit: 50, spent: 42.5, percent: 85, level: 'warning' }],
    month: 'December 2026',
    monthKey: '2026-12',
  });

  test.each(['ar', 'en'])('%s: no bidi controls; the amount unchanged; the name stripped', async (lang) => {
    const mailer = loadMailer();
    await mailer.sendWeeklySummaryEmail('a@example.com', 'Sara', summary(), lang);
    const b = lastBody();
    for (const p of parts(b)) expect(p).not.toMatch(BIDI);
    const amount = lang === 'ar' ? '12.50 د.أ' : '12.50 JD';
    expect(b.textContent).toContain(amount);
    expect(b.htmlContent).toContain(amount);
    expect(b.textContent).toContain('Aevil');
    if (lang === 'ar') expect(b.htmlContent).toContain('<bdi>Aevil</bdi>');
  });
});

describe('Arabic dates (Q11): rebuilt from the machine fields', () => {
  test('report: «1 – 11 نوفمبر 2026» and «أكتوبر 2026»; no English or Levantine month', async () => {
    const mailer = loadMailer();
    await mailer.sendReportEmail('a@example.com', 'Sara', {
      range: { period: '1m', from: '2026-11-01', to: '2026-11-11', label: '1 – 11 Nov 2026', days: 11 },
      previous: { from: '2026-10-01', to: '2026-10-11', label: '1 – 11 Oct 2026' },
      totals: { total: 10, receipts: 1, average: 10 },
      comparison: { previousTotal: 0, previousReceipts: 0, difference: 10, changePercent: null, isNew: true },
      byCategory: [], byMonth: [{ month: '2026-10', label: 'October 2026', total: 0, receipts: 0, partial: false }],
      topStores: [], biggestReceipts: [], ai: { status: 'unavailable', error: 'x' },
    }, 0, 'ar');
    const b = lastBody();
    expect(b.subject).toContain('1 – 11 نوفمبر 2026');
    expect(b.textContent).toContain('أكتوبر 2026');
    for (const p of parts(b)) {
      expect(p).not.toMatch(ENGLISH_MONTH);
      expect(p).not.toMatch(LEVANTINE);
    }
  });

  test('weekly: «29 نوفمبر – 5 ديسمبر 2026» and «ديسمبر 2026»', async () => {
    const mailer = loadMailer();
    await mailer.sendWeeklySummaryEmail('a@example.com', 'Sara', {
      label: '29 Nov – 5 Dec 2026', from: '2026-11-29', to: '2026-12-05',
      total: 75, receipts: 6, average: 12.5, previousTotal: 50, difference: 25, changePercent: 50,
      topCategories: [{ category: 'Food', total: 40, count: 3 }], topStore: null,
      budgets: [{ category: 'Food', limit: 50, spent: 42.5, percent: 85, level: 'warning' }],
      month: 'December 2026', monthKey: '2026-12',
    }, 'ar');
    const b = lastBody();
    expect(b.subject).toContain('29 نوفمبر – 5 ديسمبر 2026');
    expect(b.textContent).toContain('ديسمبر 2026');
    for (const p of parts(b)) {
      expect(p).not.toMatch(ENGLISH_MONTH);
      expect(p).not.toMatch(LEVANTINE);
    }
  });

  test('budget alert: «نوفمبر 2026» from the machine month', async () => {
    const mailer = loadMailer();
    await mailer.sendBudgetAlertEmail('a@example.com', 'Sara', {
      category: 'Food', level: 100, percent: 105, spent: 52.5, limit: 50, remaining: 0, overBy: 2.5,
      month: '2026-11', monthLabel: 'November 2026',
    }, 'ar');
    const b = lastBody();
    expect(b.subject).toContain('نوفمبر 2026');
    for (const p of parts(b)) expect(p).not.toMatch(ENGLISH_MONTH);
  });

  test('receipt: the dateTimeAr string, not toUTCString()', async () => {
    const mailer = loadMailer();
    await mailer.sendReceiptEmail('a@example.com', 'Sara', {
      storeName: 'KFC', items: [], totalAmount: 3, pointsEarned: 3, createdAt: '2026-11-20T10:00:00.000Z',
    }, 'ar');
    const b = lastBody();
    expect(b.textContent).toContain('الجمعة، 20 نوفمبر 2026 · 10:00 UTC');
    expect(b.htmlContent).not.toContain('GMT');
  });
});

describe('D4: Arabic security notices', () => {
  test('password changed and Google connected: non-empty, same values, no link, keep "if this wasn\'t you"', async () => {
    const mailer = loadMailer();
    await mailer.sendPasswordChangedEmail('a@example.com', 'Sara', 'ar');
    const changed = lastBody();
    await mailer.sendProviderLinkedEmail('a@example.com', 'Sara', 'Google', 'ar');
    const linked = lastBody();
    for (const b of [changed, linked]) {
      expect(b.textContent.trim()).not.toBe('');
      expect(b.textContent).toContain('Sara');
      expect(b.textContent).toContain('إن لم يكن هذا أنت');
      for (const p of parts(b)) expect(p).not.toMatch(/http/);
    }
    expect(linked.textContent).toContain('Google');
  });
});
