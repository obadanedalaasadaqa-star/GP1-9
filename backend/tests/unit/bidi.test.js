// Phase 14 (D3): stripBidi removes the bidi controls and nothing else.
const { stripBidi } = require('../../src/lib/bidi');

const CONTROLS = [0x061C, 0x200E, 0x200F, 0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069];

test('each listed code point is removed', () => {
  for (const cp of CONTROLS) {
    expect(stripBidi(`a${String.fromCodePoint(cp)}b`)).toBe('ab');
  }
});

test('nothing else is removed (Arabic, Latin, digits, other format characters)', () => {
  const keep = 'نوفمبر Carrefour 12.50 ​‌‍   – ·';
  expect(stripBidi(keep)).toBe(keep);
});

test('non-strings pass through unchanged', () => {
  expect(stripBidi(5)).toBe(5);
  expect(stripBidi(null)).toBeNull();
  expect(stripBidi(undefined)).toBeUndefined();
});
