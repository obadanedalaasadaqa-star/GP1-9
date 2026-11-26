// U11 (Phase 13): text rules for own receipts.
const { CONTROL_RE, INVISIBLE_RE, codePoints, isCleanText, countText } = require('../../src/lib/textRules');

test('CONTROL_RE matches C0/C1 controls, newline and tab', () => {
  for (const c of ['\u0000', '\n', '\t', '\r', '\u001f', '\u007f', '\u0085', '\u009f']) expect(CONTROL_RE.test(`a${c}b`)).toBe(true);
  expect(CONTROL_RE.test('a b')).toBe(false);
});

test('INVISIBLE_RE boundaries (the same set as the app\'s kInvisibleChars)', () => {
  for (const c of ['\u061C', '\u200B', '\u200F', '\u202A', '\u202E', '\u2066', '\u2069']) {
    expect(INVISIBLE_RE.test(`a${c}b`)).toBe(true);
  }
  for (const c of [' ', '‐', '؛', ' ', '⁥', '⁪', ' ']) {
    expect(INVISIBLE_RE.test(`a${c}b`)).toBe(false);
  }
});

test('codePoints and isCleanText', () => {
  expect(codePoints('🍔ab')).toBe(3);
  expect(codePoints('مخبز')).toBe(4);
  expect(isCleanText('مخبز السلام')).toBe(true);
  expect(isCleanText('Shop\u202Eabc')).toBe(false);
  expect(isCleanText('a\nb')).toBe(false);
});

test('countText', () => {
  expect(countText(1, 'receipt')).toBe('1 receipt');
  expect(countText(30, 'receipt')).toBe('30 receipts');
  expect(countText(3000, 'receipt')).toBe('3,000 receipts');
  expect(countText(1, 'receipt scan')).toBe('1 receipt scan');
  expect(countText(20, 'receipt scan')).toBe('20 receipt scans');
});
