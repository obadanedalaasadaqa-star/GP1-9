// Arabic dates (Phase 14, Q11 answered: the Gregorian month names). English
// labels stay in aiDates.js and insight.js; these build the Arabic ones from
// the machine fields ('YYYY-MM', 'YYYY-MM-DD', a Date), never from English text.

const MONTHS_AR = Object.freeze([
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
]);

// Sunday first, like Date.getUTCDay().
const WEEKDAYS_AR = Object.freeze([
  'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت',
]);

// The eight known categories (design 6.2, Phase 13); others are shown as sent.
const CATEGORIES_AR = Object.freeze({
  Supermarket: 'سوبرماركت',
  Food: 'طعام',
  Pharmacy: 'صيدلية',
  Clothing: 'ملابس',
  Electronics: 'إلكترونيات',
  Services: 'خدمات',
  Bills: 'فواتير',
  Other: 'أخرى',
});

function categoryAr(category) {
  return Object.hasOwn(CATEGORIES_AR, category) ? CATEGORIES_AR[category] : category;
}

function ym(key) {
  const m = /^(\d{4})-(\d{2})/.exec(String(key));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return mo >= 1 && mo <= 12 ? { y, m: mo } : null;
}

function ymd(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key));
  if (!m) return null;
  const v = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  return v.m >= 1 && v.m <= 12 ? v : null;
}

/** '2026-11' → «نوفمبر 2026». Unknown text comes back unchanged. */
function monthLabelAr(key) {
  const v = ym(key);
  return v ? `${MONTHS_AR[v.m - 1]} ${v.y}` : String(key);
}

/** The Ask AI chart title span: «يونيو – نوفمبر 2026», «ديسمبر 2025 – مايو 2026», «نوفمبر 2026». */
function monthSpanLabelAr(fromMonth, toMonth) {
  const a = ym(fromMonth);
  const b = ym(toMonth);
  if (!a || !b) return monthLabelAr(fromMonth);
  if (a.y === b.y && a.m === b.m) return monthLabelAr(fromMonth);
  if (a.y === b.y) return `${MONTHS_AR[a.m - 1]} – ${MONTHS_AR[b.m - 1]} ${b.y}`;
  return `${MONTHS_AR[a.m - 1]} ${a.y} – ${MONTHS_AR[b.m - 1]} ${b.y}`;
}

/**
 * The same four shapes as aiDates.rangeLabel, with the full Arabic month:
 * «8 نوفمبر 2026», «1 – 11 نوفمبر 2026», «29 نوفمبر – 5 ديسمبر 2026»,
 * «28 ديسمبر 2025 – 3 يناير 2026».
 */
function rangeLabelAr(from, to) {
  const a = ymd(from);
  const b = ymd(to);
  if (!a || !b) return `${from} – ${to}`;
  const short = (x) => `${x.d} ${MONTHS_AR[x.m - 1]}`;
  if (from === to) return `${short(a)} ${a.y}`;
  if (a.y !== b.y) return `${short(a)} ${a.y} – ${short(b)} ${b.y}`;
  if (a.m !== b.m) return `${short(a)} – ${short(b)} ${b.y}`;
  return `${a.d} – ${short(b)} ${b.y}`;
}

/** The receipt email date in UTC: «الجمعة، 20 نوفمبر 2026 · 10:00 UTC». */
function dateTimeAr(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${WEEKDAYS_AR[d.getUTCDay()]}، ${d.getUTCDate()} ${MONTHS_AR[d.getUTCMonth()]} ${d.getUTCFullYear()} · ${hh}:${mm} UTC`;
}

module.exports = {
  MONTHS_AR, WEEKDAYS_AR, CATEGORIES_AR, categoryAr,
  monthLabelAr, monthSpanLabelAr, rangeLabelAr, dateTimeAr,
};
