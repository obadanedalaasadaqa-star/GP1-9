// T-B1 (Phase 14, A1/A2): the request language and the header rule.
const fs = require('fs');
const path = require('path');
const { reqLang, normalizeLang, LANGS } = require('../../src/lib/lang');

const reqWith = (value) => ({ get: (name) => (name.toLowerCase() === 'accept-language' ? value : undefined) });

describe('reqLang', () => {
  test.each(['ar', 'ar-JO', 'AR', 'ar;q=0.9,en', 'ar-', ' ar-EG , en'])('%p → ar', (v) => {
    expect(reqLang(reqWith(v))).toBe('ar');
  });

  test.each(['en-US', 'fr', 'arn', 'arz', 'ar_JO', '', 'en,ar', '*', '\u0000ar', 'xx-ar'])('%p → en', (v) => {
    expect(reqLang(reqWith(v))).toBe('en');
  });

  test('missing header, an array value, a non-request → en', () => {
    expect(reqLang(reqWith(undefined))).toBe('en');
    expect(reqLang(reqWith(['ar']))).toBe('en');
    expect(reqLang({})).toBe('en');
    expect(reqLang(undefined)).toBe('en');
  });

  test('only the first 64 characters of the first tag count; a 5 KB header is fast', () => {
    const long = `ar-${'x'.repeat(5000)}`;
    const started = process.hrtime.bigint();
    expect(reqLang(reqWith(long))).toBe('ar');
    expect(reqLang(reqWith('a'.repeat(5000)))).toBe('en');
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(5);
  });

  test('returns one of the two constants, never header text', () => {
    for (const v of ['ar-JO;q=1', 'EN-gb', 'garbage']) expect(LANGS).toContain(reqLang(reqWith(v)));
  });
});

describe('normalizeLang', () => {
  test('only en/ar strings', () => {
    expect(normalizeLang('ar')).toBe('ar');
    expect(normalizeLang(' EN ')).toBe('en');
    for (const v of ['fr', '', 1, null, undefined, ['ar'], { a: 1 }]) expect(normalizeLang(v)).toBeNull();
  });
});

describe('A2: the header is read only in lib/lang.js', () => {
  const src = path.join(__dirname, '..', '..', 'src');
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.js')) files.push(p);
    }
  };
  walk(src);

  test('accept-language (any case) appears only in src/lib/lang.js', () => {
    const hits = files.filter((f) => /accept-language/i.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(src, f));
    expect(hits).toEqual([path.join('lib', 'lang.js')]);
  });
});
