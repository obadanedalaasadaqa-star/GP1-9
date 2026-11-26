// The two languages the API speaks (Phase 14). This is the only file in src/
// that reads the Accept-Language header (A2): everything else gets one of the
// two constants from reqLang(), never header text.

const LANGS = Object.freeze(['en', 'ar']);

/** 'en' or 'ar' for a string that is exactly one of them (trimmed, any case), else null. */
function normalizeLang(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return LANGS.includes(s) ? s : null;
}

/**
 * The request's language (A1). Only the first comma-separated tag counts, cut
 * to 64 characters and without any ";q=…". 'ar' only for exactly "ar" or a
 * tag starting with "ar-"; everything else (and a missing or odd header) is 'en'.
 */
function reqLang(req) {
  const raw = req && typeof req.get === 'function' ? req.get('accept-language') : undefined;
  if (typeof raw !== 'string') return 'en';
  const tag = raw.split(',', 1)[0].slice(0, 64).split(';', 1)[0].trim().toLowerCase();
  return tag === 'ar' || tag.startsWith('ar-') ? 'ar' : 'en';
}

/** Marks a reply as depending on the request language (B6), for any cache. */
function varyOnLanguage(res) {
  res.vary('Accept-Language');
}

module.exports = { LANGS, normalizeLang, reqLang, varyOnLanguage };
