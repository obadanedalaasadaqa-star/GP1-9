// Arabic error replies (Phase 14, Q1). Mounted in app.js on LOCALIZED_MOUNTS,
// before express.json, so the global error handler's replies on those paths
// are covered too (B5). Never on /api/store (Q5, B4).
const { EXACT, PATTERNS } = require('./errorsAr');
const { reqLang, varyOnLanguage } = require('../lang');

const LOCALIZED_MOUNTS = Object.freeze(['/api/auth', '/api/user', '/api/ai', '/api/budgets', '/api/pos', '/api/admin']);

/**
 * The Arabic of an English error text (B1). Pure: the text is its only input.
 * EXACT first, then the anchored PATTERNS; anything else comes back unchanged.
 * Never throws.
 */
function translateError(text) {
  if (typeof text !== 'string') return text;
  if (Object.hasOwn(EXACT, text)) return EXACT[text];
  for (const p of PATTERNS) {
    const m = p.re.exec(text);
    if (m) return p.ar(m);
  }
  return text;
}

/**
 * The report's nested `ai` with its error in Arabic (P1). Pure: for 'en', or
 * when there is no string error, the same object comes back; otherwise a new
 * object. The input (shared between parallel requests) is never changed.
 */
function localizeReportAi(ai, lang) {
  if (lang !== 'ar' || !ai || typeof ai.error !== 'string') return ai;
  return { ...ai, error: translateError(ai.error) };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && Object.getPrototypeOf(v) === Object.prototype;

/**
 * Sets the Vary header for the language (B6). In Arabic, wraps res.json once so that a
 * plain-object body with a string top-level `error` is sent as a copy with
 * that error translated. Nothing else changes: not the status, not `code`,
 * `waitSeconds`, `email`, `message` or any nested field (B2).
 */
function localizeErrors(req, res, next) {
  varyOnLanguage(res);
  if (reqLang(req) === 'ar' && !res.locals.nexusLocalized) {
    res.locals.nexusLocalized = true;
    const json = res.json.bind(res);
    res.json = (body) => {
      if (isPlainObject(body) && typeof body.error === 'string') {
        return json({ ...body, error: translateError(body.error) });
      }
      return json(body);
    };
  }
  next();
}

module.exports = { translateError, localizeReportAi, localizeErrors, LOCALIZED_MOUNTS };
