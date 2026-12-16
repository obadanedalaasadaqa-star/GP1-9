import { lang } from '../i18n/index.js';

// "04 Dec 2026, 14:05" in Latin digits, in the POS language's month names. Plain 'ar' with the Gregorian
// calendar gives ديسمبر; 'ar-JO' would give the Levant names (كانون الأول).
export const formatWhen = (iso) => new Intl.DateTimeFormat(lang() === 'ar' ? 'ar-u-nu-latn-ca-gregory' : 'en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(iso));

// "1–10 Dec 2026" from two inclusive local dates ('YYYY-MM-DD', no time). Read as UTC midnights and
// formatted in UTC, so the runner's time zone never shifts a day.
export const formatDayRange = (from, to, l = lang()) => new Intl.DateTimeFormat(l === 'ar' ? 'ar-u-nu-latn-ca-gregory' : 'en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
}).formatRange(new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`));

// "14:32" in Latin digits.
export const formatTime = (iso) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
