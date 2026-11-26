// Phase 14 (Q11): Gregorian Arabic month names and the Arabic date labels.
const fs = require('fs');
const path = require('path');
const {
  MONTHS_AR, monthLabelAr, monthSpanLabelAr, rangeLabelAr, dateTimeAr, categoryAr,
} = require('../../src/lib/i18n/months');
const { rangeLabel, MONTHS_LONG } = require('../../src/lib/aiDates');

const GREGORIAN = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const LEVANTINE = /كانون|شباط|آذار|نيسان|أيار|حزيران|تموز|أيلول|تشرين/;

test('MONTHS_AR is exactly the Gregorian list, one word each', () => {
  expect([...MONTHS_AR]).toEqual(GREGORIAN);
  for (const m of MONTHS_AR) expect(m).not.toMatch(/\s/);
});

test('monthLabelAr', () => {
  expect(monthLabelAr('2026-11')).toBe('نوفمبر 2026');
  expect(monthLabelAr('2027-01')).toBe('يناير 2027');
  expect(monthLabelAr('nope')).toBe('nope');
});

test('monthSpanLabelAr: one year, across years, one month', () => {
  expect(monthSpanLabelAr('2026-06', '2026-11')).toBe('يونيو – نوفمبر 2026');
  expect(monthSpanLabelAr('2025-12', '2026-05')).toBe('ديسمبر 2025 – مايو 2026');
  expect(monthSpanLabelAr('2026-11', '2026-11')).toBe('نوفمبر 2026');
});

test('rangeLabelAr: the four shapes', () => {
  expect(rangeLabelAr('2026-11-08', '2026-11-08')).toBe('8 نوفمبر 2026');
  expect(rangeLabelAr('2026-11-01', '2026-11-11')).toBe('1 – 11 نوفمبر 2026');
  expect(rangeLabelAr('2026-11-29', '2026-12-05')).toBe('29 نوفمبر – 5 ديسمبر 2026');
  expect(rangeLabelAr('2025-12-28', '2026-01-03')).toBe('28 ديسمبر 2025 – 3 يناير 2026');
});

test('dateTimeAr for a fixed UTC instant', () => {
  // Friday 20 November 2026, 10:00 UTC.
  expect(dateTimeAr('2026-11-20T10:00:00.000Z')).toBe('الجمعة، 20 نوفمبر 2026 · 10:00 UTC');
});

test('the five known categories in Arabic, others as sent', () => {
  expect(categoryAr('Food')).toBe('طعام');
  // Phase 13 (U13): the three new categories
  expect(categoryAr('Services')).toBe('خدمات');
  expect(categoryAr('Bills')).toBe('فواتير');
  expect(categoryAr('Other')).toBe('أخرى');
  expect(categoryAr('Toys')).toBe('Toys');
  expect(categoryAr('constructor')).toBe('constructor');
});

test('no file in src/lib/i18n uses a Levantine month name', () => {
  const dir = path.join(__dirname, '..', '..', 'src', 'lib', 'i18n');
  for (const f of fs.readdirSync(dir)) {
    expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toMatch(LEVANTINE);
  }
});

test('the English helpers are unchanged', () => {
  expect(rangeLabel('2026-11-01', '2026-11-11')).toBe('1 – 11 Nov 2026');
  expect(MONTHS_LONG[10]).toBe('November');
});
