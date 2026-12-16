import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDayRange as range, formatWhen } from '../src/lib/when.js';

// Intl puts thin or no-break spaces around the dash; compare with plain spaces.
const formatDayRange = (...a) => range(...a).replace(/[\u2009\u202f\u00a0]/g, ' ');

test('a same-month range in English', () => {
  assert.equal(formatDayRange('2026-12-01', '2026-12-10', 'en'), '1–10 Dec 2026');
});

test('a range that crosses a month', () => {
  assert.equal(formatDayRange('2026-11-28', '2026-12-10', 'en'), '28 Nov – 10 Dec 2026');
});

test('Arabic month names with Latin digits', () => {
  const s = formatDayRange('2026-12-01', '2026-12-10', 'ar');
  assert.match(s, /^[0-9–—   ‏؜٫]*[^\x00-\x7f]/);
  assert.match(s, /1.*10/);
  assert.doesNotMatch(s, /[٠-٩]/);
});

test('dates are read as UTC: no shift in any runner time zone (run with TZ=America/New_York too)', () => {
  assert.equal(formatDayRange('2026-03-01', '2026-03-01', 'en'), '1 Mar 2026');
});

test('December is ديسمبر, never the Levant كانون, in both formatters', () => {
  const r = formatDayRange('2026-12-01', '2026-12-10', 'ar');
  assert.match(r, /ديسمبر/);
  assert.doesNotMatch(r, /كانون/);
  globalThis.document = { documentElement: { lang: 'ar' } }; // lang() reads the page's language
  try {
    const w = formatWhen('2026-12-04T12:05:00Z');
    assert.match(w, /ديسمبر/);
    assert.doesNotMatch(w, /كانون/);
  } finally { delete globalThis.document; }
});
