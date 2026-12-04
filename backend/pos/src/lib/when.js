import { lang } from '../i18n/index.js';

// "04 Dec 2026, 14:05" in Latin digits, in the POS language's month names.
export const formatWhen = (iso) => new Intl.DateTimeFormat(lang() === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(iso));
