// T-B3 (Phase 14, B1, R7): every user-facing error text has an Arabic entry,
// and translateError / localizeReportAi stay pure and safe.
const fs = require('fs');
const path = require('path');
const { scanLiterals, unescape, sentenceLike } = require('./support/literalScan');
const { EXACT, PATTERNS } = require('../../src/lib/i18n/errorsAr');
const { translateError, localizeReportAi } = require('../../src/lib/i18n/localizeErrors');
const { TEXTS } = require('../../src/lib/ai');
const { REPORT_AI_ERRORS } = require('../../src/routes/ai');
const { MIN_LIMIT, MAX_LIMIT } = require('../../src/lib/budgets');
const { MAX_BOUNDS } = require('../../src/lib/stats');
const { MAX_NAME } = require('../../src/lib/names');

const SRC = path.join(__dirname, '..', '..', 'src');

// The files that produce user-facing error texts (plan 6.1). store.js and
// receipts.js are left out (store-only, Q5; test-only); so are storeAuth.js,
// storeReceipt.js, startupChecks.js, mailer.js and the prompt files (store,
// logs, email, prompts). A new lib file that returns user-facing error text
// must be added here.
const FILES = [
  'app.js', 'middleware/auth.js',
  ...fs.readdirSync(path.join(SRC, 'routes'))
    .filter((f) => f.endsWith('.js') && !['store.js', 'receipts.js'].includes(f))
    .map((f) => `routes/${f}`),
  ...['ai.js', 'aiDates.js', 'budgets.js', 'email.js', 'loginTwoFactor.js', 'names.js', 'ownReceipt.js', 'password.js',
    'claimCode.js', 'passwordReset.js', 'posBill.js', 'posItems.js', 'posRefund.js', 'loyalty.js', 'loyaltyQueries.js', 'rateLimit.js', 'report.js', 'reportPdf.js', 'scanGuard.js', 'stats.js', 'verification.js',
  ].map((f) => `lib/${f}`),
];

// Texts with no end mark that the user still sees.
const NAMED_INCLUDES = ['Internal server error', 'Unauthorized — no token', 'Unauthorized — invalid token'];

// Template literal source → runtime samples (each must match the template).
const TEMPLATE_SAMPLES = {
  'Please wait ${waitSeconds}s before requesting a new code.': ['Please wait 45s before requesting a new code.'],
  'Please wait ${result.waitSeconds}s before requesting a new code.': ['Please wait 1s before requesting a new code.'],
  "Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.":
    ['Incorrect code. 1 attempt left.', 'Incorrect code. 4 attempts left.'],
  "You've reached today's limit of ${caps.chatPerDay} questions. Try again tomorrow.":
    ["You've reached today's limit of 30 questions. Try again tomorrow."],
  "You've reached today's limit of ${caps.emailPerDay} report emails. Try again tomorrow.":
    ["You've reached today's limit of 5 report emails. Try again tomorrow."],
  'You can have up to ${MAX_BUDGETS} budgets.': ['You can have up to 20 budgets.'],
  '${key} must be true or false.': ['budgetAlertEmails must be true or false.', 'weeklySummaryEmails must be true or false.'],
  'Budget must be a number between ${MIN_LIMIT} and ${MAX_LIMIT} JD.':
    [`Budget must be a number between ${MIN_LIMIT} and ${MAX_LIMIT} JD.`],
  'bounds must have 2 to ${MAX_BOUNDS} dates.': [`bounds must have 2 to ${MAX_BOUNDS} dates.`],
  'First and last name must be at most ${MAX_NAME} characters.':
    [`First and last name must be at most ${MAX_NAME} characters.`],
  // Phase 13
  'Check item ${n}: it needs a name, a quantity from 1 to 999 and a price.':
    ['Check item 2: it needs a name, a quantity from 1 to 999 and a price.'],
  "You've added ${countText(caps.perDay, 'receipt')} today, the most for one day. Try again tomorrow.": [
    "You've added 1 receipt today, the most for one day. Try again tomorrow.",
    "You've added 100 receipts today, the most for one day. Try again tomorrow.",
  ],
  "You've added ${countText(caps.total, 'receipt')}, the most Nexus keeps. Delete some old ones to add more.": [
    "You've added 1 receipt, the most Nexus keeps. Delete some old ones to add more.",
    "You've added 3,000 receipts, the most Nexus keeps. Delete some old ones to add more.",
  ],
  "You've added ${countText(caps.unverifiedTotal, 'receipt')}. Verify your email to add more.": [
    "You've added 1 receipt. Verify your email to add more.",
    "You've added 30 receipts. Verify your email to add more.",
  ],
  "You've used today's ${countText(caps.scanPerDay, 'receipt scan')}. You can still type it in.": [
    "You've used today's 1 receipt scan. You can still type it in.",
    "You've used today's 20 receipt scans. You can still type it in.",
  ],
  'Password must contain ${list}.': [
    'Password must contain a number.',
    'Password must contain an uppercase letter and a special character.',
    'Password must contain at least 8 characters, an uppercase letter, a lowercase letter, a number and a special character.',
  ],
};

// Sentence-like literals that are not error texts, each with its reason.
const SKIP = {
  'Too many wrong store keys. Try again in a few minutes.': 'store-only limiter (Q5: store replies stay English)',
  'Too many receipts from this store. Try again in a minute.': 'store-only limiter (Q5)',
  'If an account uses that email, we sent it a code.': 'FORGOT_SENT is a message, not an error (Q-S1)',
  "You don't have any receipts in Nexus yet. Scan your QR code at a store or add a receipt, then ask me again.":
    'NO_RECEIPTS_ANSWER is a chat answer, translated by aiLang.js (T-B8)',
};
const isPromptLine = (t) => t.startsWith('You write the summary') || t.startsWith('Return a "headline"')
  || t.startsWith('Rules: use only numbers');

// A template's source as an anchored regex: every ${…} becomes .*? (zero or more).
function templateRegex(raw) {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '$' && raw[i + 1] === '{') {
      let depth = 0;
      let j = i + 1;
      for (; j < raw.length; j++) {
        if (raw[j] === '{') depth++;
        else if (raw[j] === '}' && --depth === 0) break;
      }
      out += '.*?';
      i = j + 1;
    } else {
      out += raw[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i++;
    }
  }
  return new RegExp(`^${out}$`);
}

// Is the literal at [start] the value of a `message:` key, or inside console.*?
function skippedByRule(src, start) {
  const before = src.slice(Math.max(0, start - 200), start);
  if (/message:\s*$/.test(before)) return 'message';
  const stmt = before.slice(Math.max(before.lastIndexOf(';'), before.lastIndexOf('{'), before.lastIndexOf('}')) + 1);
  if (/console\.\w+\(/.test(stmt)) return 'console';
  return null;
}

function scan() {
  const found = [];
  for (const rel of FILES) {
    const src = fs.readFileSync(path.join(SRC, rel), 'utf8');
    for (const lit of scanLiterals(src)) {
      const text = lit.quote === '`' ? lit.raw : unescape(lit.raw);
      if (!sentenceLike(text) && !NAMED_INCLUDES.includes(text)) continue;
      found.push({ file: rel, line: lit.line, quote: lit.quote, text, rule: skippedByRule(src, lit.start) });
    }
  }
  return found;
}

describe('T-B3(a) coverage scan', () => {
  const found = scan();

  test('the lexer handles mixed quotes, escapes, nested templates and comments', () => {
    const src = [
      `const a = "The report can't end in the future.";`,
      `const b = 'No active code. Tap "Resend code" to get a new one.';`,
      'const c = `You\'ve reached today\'s limit of ${n} questions. Try ${x ? `a` : \'b\'} again.`;',
      `const d = 'a // not a comment';`,
      `// it's a comment with a "quote"`,
      `/* and 'another' */ const e = 'End.';`,
    ].join('\n');
    const texts = scanLiterals(src).map((l) => (l.quote === '`' ? l.raw : unescape(l.raw)));
    expect(texts).toContain("The report can't end in the future.");
    expect(texts).toContain('No active code. Tap "Resend code" to get a new one.');
    expect(texts).toContain("You've reached today's limit of ${n} questions. Try ${x ? `a` : 'b'} again.");
    expect(texts).toContain('a // not a comment');
    expect(texts).toContain('End.');
    expect(texts).not.toContain('another');
    expect(texts.some((t) => t.includes('quote'))).toBe(false);
  });

  test('finds at least the day-one count, and every sentinel', () => {
    // Counted with this lexer on 2026-11-20 (Phase 14).
    expect(found.length).toBeGreaterThanOrEqual(140);
    const texts = new Set(found.map((f) => f.text));
    for (const s of [
      "Google sign-in didn't go through. Try again.",
      'That code is wrong or has expired. Check it, or send a new one.',
      'tzOffsetMinutes must be a whole number of minutes between -720 and 840.',
      'The AI service is busy. Try again later.',
      'Reports can cover at most 2 years.',
      'Enter a valid email.',
      'Password is required.',
      'First and last name are required.',
      'Invalid JSON body.',
      'Internal server error',
      'Pick English or Arabic.',
      'period must be 1m, 3m, 6m, 1y or custom.',
      "The report can't end in the future.",
      "You've reached today's limit of AI report summaries. The numbers are still up to date.",
      'No active code. Tap "Resend code" to get a new one.',
      'Unauthorized — no token',
    ]) expect(texts).toContain(s);
  });

  test('every SKIP entry is still in the source', () => {
    const texts = new Set(found.map((f) => f.text));
    for (const s of Object.keys(SKIP)) expect(texts).toContain(s);
  });

  test('every sentence-like literal has Arabic (or a rule, or a SKIP reason)', () => {
    const problems = [];
    for (const f of found) {
      if (f.rule || Object.hasOwn(SKIP, f.text) || isPromptLine(f.text)) continue;
      if (f.quote !== '`') {
        if (!Object.hasOwn(EXACT, f.text)) problems.push(`${f.file}:${f.line} ${f.text}`);
        continue;
      }
      const samples = TEMPLATE_SAMPLES[f.text];
      if (!samples) { problems.push(`${f.file}:${f.line} add samples: ${f.text}`); continue; }
      const re = templateRegex(f.text);
      for (const s of samples) {
        if (!re.test(s)) problems.push(`${f.file}:${f.line} sample does not match: ${s}`);
        if (translateError(s) === s) problems.push(`${f.file}:${f.line} no Arabic for sample: ${s}`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('the Arabic singular for "1 attempt left"', () => {
    expect(translateError('Incorrect code. 1 attempt left.')).toBe('الرمز غير صحيح. بقيت محاولة واحدة.');
    expect(translateError('Incorrect code. 4 attempts left.')).toBe('الرمز غير صحيح. بقيت 4 محاولات.');
  });

  test('password rules use the grammatical «تتضمّن» frame (design review #5)', () => {
    expect(translateError('Password must contain a number.')).toBe('يلزم أن تتضمّن كلمة المرور رقمًا.');
    expect(translateError('Password must contain an uppercase letter and a special character.'))
      .toBe('يلزم أن تتضمّن كلمة المرور حرفًا كبيرًا ورمزًا خاصًا.');
    expect(translateError('Password must contain at least 8 characters, an uppercase letter, a lowercase letter, a number and a special character.'))
      .toBe('يلزم أن تتضمّن كلمة المرور 8 أحرف على الأقل، حرفًا كبيرًا، حرفًا صغيرًا، رقمًا ورمزًا خاصًا.');
    for (const [en, ar] of Object.entries(EXACT)) {
      if (en.startsWith('Password must contain ')) expect(ar).not.toContain('تحتوي');
    }
  });

  test('no masculine «اضغط» imperative; the resend family is gender-neutral (design review #6)', () => {
    for (const ar of Object.values(EXACT)) expect(ar).not.toContain('اضغط');
    expect(translateError('This code has expired. Tap "Resend code" for a new one.'))
      .toBe('انتهت صلاحية هذا الرمز. يمكن طلب رمز جديد من «إعادة إرسال الرمز».');
    expect(translateError('No active code. Tap "Resend code" to get a new one.'))
      .toBe('لا يوجد رمز فعّال. يمكن طلب رمز جديد من «إعادة إرسال الرمز».');
  });
});

describe('T-B3(a2) runtime texts', () => {
  test('every TEXTS value has an EXACT entry', () => {
    for (const feature of Object.values(TEXTS)) {
      for (const text of Object.values(feature)) expect(Object.hasOwn(EXACT, text)).toBe(true);
    }
  });

  test('REPORT_AI_ERRORS: seven distinct texts, each with an EXACT entry', () => {
    expect(REPORT_AI_ERRORS).toHaveLength(7);
    expect(new Set(REPORT_AI_ERRORS).size).toBe(7);
    for (const t of REPORT_AI_ERRORS) expect(Object.hasOwn(EXACT, t)).toBe(true);
  });
});

describe('T-B3(b–f) the table and translateError', () => {
  const englishNumbers = (s) => (s.match(/\d+/g) ?? []);

  // Arabic says "two years" with the dual form (سنتين), not the digit.
  const DUAL = { 'Reports can cover at most 2 years.': '2' };

  test('(b) every Arabic value is non-empty, uses 0-9 and keeps the numbers of its English', () => {
    for (const [en, ar] of Object.entries(EXACT)) {
      expect(ar.trim()).not.toBe('');
      expect(ar).not.toMatch(/[٠-٩۰-۹]/);
      for (const n of englishNumbers(en)) {
        if (DUAL[en] === n) continue;
        expect(ar).toContain(n);
      }
    }
  });

  test('(c) every pattern is anchored and captures digits only', () => {
    for (const p of PATTERNS) {
      expect(p.re.source.startsWith('^')).toBe(true);
      expect(p.re.source.endsWith('$')).toBe(true);
      // A capture with one nested (?:…) group (Phase 13's N) is matched whole.
      const groups = p.re.source.match(/\((?!\?)(?:[^()]|\([^()]*\))*\)/g) ?? [];
      for (const g of groups) expect(['(\\d{1,9})', '(\\d{1,3})', '(\\d{1,3}(?:,\\d{3})*)']).toContain(g);
    }
  });

  test('(d) a 100 KB string is fast and comes back unchanged', () => {
    const big = `Please wait ${'9'.repeat(100 * 1024)}s before requesting a new code.`;
    const started = process.hrtime.bigint();
    expect(translateError(big)).toBe(big);
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(50);
  });

  test('(e) unknown text and non-strings pass through', () => {
    expect(translateError('Something new.')).toBe('Something new.');
    expect(translateError(undefined)).toBeUndefined();
  });

  test('(f) pure: the same input twice gives identical output', () => {
    for (const t of ['Invalid email or password.', 'You can have up to 20 budgets.']) {
      expect(translateError(t)).toBe(translateError(t));
    }
  });
});

describe('T-B3(g) localizeReportAi (P1)', () => {
  test.each(REPORT_AI_ERRORS)('%s: ar → a new object with the Arabic error', (t) => {
    const ai = Object.freeze({ status: 'unavailable', error: t });
    const out = localizeReportAi(ai, 'ar');
    expect(out).not.toBe(ai);
    expect(out.error).toBe(EXACT[t]);
    expect(out.error).not.toBe(t);
    expect(ai.error).toBe(t);
    expect(localizeReportAi(ai, 'en')).toBe(ai);
  });

  test('ready and not_enough_data come back as the same object', () => {
    const ready = Object.freeze({ status: 'ready', headline: 'h', narrative: 'n', tips: [] });
    const few = Object.freeze({ status: 'not_enough_data', receiptCount: 1, minReceipts: 3 });
    for (const lang of ['en', 'ar']) {
      expect(localizeReportAi(ready, lang)).toBe(ready);
      expect(localizeReportAi(few, lang)).toBe(few);
    }
  });
});

describe('U12 Phase 13 texts', () => {
  test('cap texts keep their number in brackets', () => {
    expect(translateError("You've added 1 receipt. Verify your email to add more."))
      .toBe('بلغت حد الإيصالات قبل تأكيد البريد (1). يلزم تأكيد البريد لإضافة المزيد.');
    expect(translateError("You've added 30 receipts today, the most for one day. Try again tomorrow."))
      .toBe('بلغت الحد اليومي لإضافة الإيصالات (30). يمكنك المحاولة غدًا.');
    expect(translateError("You've added 3,000 receipts, the most Nexus keeps. Delete some old ones to add more."))
      .toBe('بلغت أقصى عدد من الإيصالات يحفظه Nexus (3,000). يمكن حذف إيصالات قديمة لإضافة المزيد.');
    expect(translateError("You've used today's 1 receipt scan. You can still type it in."))
      .toBe('استخدمت كل عمليات المسح لهذا اليوم (1). يمكنك إدخال الإيصال يدويًا.');
  });

  test('"Check item n" (design 15.5 S2)', () => {
    expect(translateError('Check item 12: it needs a name, a quantity from 1 to 999 and a price.'))
      .toBe('الصنف 12 يحتاج إلى اسم، وكمية من 1 إلى 999، وسعر.');
  });

  test('a number with a letter in it comes back unchanged', () => {
    const t = "You've added 3x receipts today, the most for one day. Try again tomorrow.";
    expect(translateError(t)).toBe(t);
  });

  test('every pattern: a 100 KB number is fast and unchanged (A12)', () => {
    const bigs = [
      `Check item ${'9'.repeat(100 * 1024)}: it needs a name, a quantity from 1 to 999 and a price.`,
      `You've added ${'1,000'.repeat(20 * 1024)} receipts today, the most for one day. Try again tomorrow.`,
      `You've added ${'1,000'.repeat(20 * 1024)} receipts, the most Nexus keeps. Delete some old ones to add more.`,
      `You've added ${'1,000'.repeat(20 * 1024)}x receipts. Verify your email to add more.`,
      `You've used today's ${'1,000'.repeat(20 * 1024)}x receipt scans. You can still type it in.`,
    ];
    for (const big of bigs) {
      const started = process.hrtime.bigint();
      expect(translateError(big)).toBe(big);
      expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(50);
    }
  });
});
