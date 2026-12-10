// The fixed pieces of the AI prompts for each language (Phase 14, E2). An
// Arabic prompt is the English one with ONLY these changes: the output-
// language line, the unit word (JD → د.أ, Q2b) and one added constant
// glossary line. The instructions and every guard line stay in English, word
// for word, and nothing personal is added (E5).
const { MONTHS_AR, CATEGORIES_AR } = require('./months');

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

// Phrase swaps, English → Arabic (each must appear in the English prompt).
const SWAPS = Object.freeze([
  ['Plain text in English.', 'Plain text in Modern Standard Arabic.'],
  ['Reply in plain English,', 'Reply in plain Modern Standard Arabic,'],
  ['"JD" after amounts', '"د.أ" after amounts'],
]);

// The one added line: the Arabic names to use for the five categories and the
// twelve Gregorian months (Q11). The facts keep their English labels.
const GLOSSARY_AR = 'Use these Arabic names: categories ' +
  Object.entries(CATEGORIES_AR).map(([en, ar]) => `${en} = ${ar}`).join(', ') +
  '; months ' + MONTHS_EN.map((m, i) => `${m} = ${MONTHS_AR[i]}`).join(', ') + '.';

/**
 * The system prompt for [lang]. 'en' (or anything else) returns [english]
 * unchanged, byte for byte. 'ar' swaps the phrases above and adds the
 * glossary line at the end.
 */
function localizePrompt(english, lang) {
  if (lang !== 'ar') return english;
  let out = english;
  for (const [en, ar] of SWAPS) out = out.split(en).join(ar);
  return `${out}\n${GLOSSARY_AR}`;
}

// The fixed chat answers shown to the user (E6). REPAIR_TEXT, which goes to
// the model, stays English.
const REFUSAL_TEXT_AR = 'يمكنني المساعدة فقط في الأسئلة عن إنفاقك في Nexus.';
const NO_RECEIPTS_ANSWER_AR = 'لا إيصالات لك في Nexus بعد. بعد مسح رمزك عند الكاشير في أحد المتاجر أو إضافة إيصال، يمكنك السؤال مرة أخرى.';
// Business AI in the POS (Phase 22): the fixed answers, Arabic drafts for Obada's sign-off.
const NO_BILLS_ANSWER_AR = 'لا مبيعات لهذا النشاط في Nexus POS بعد. بعد تسجيل بعض الفواتير يمكنك السؤال مرة أخرى.';
const BIZ_REFUSAL_TEXT_AR = 'يمكنني المساعدة فقط في الأسئلة عن هذا النشاط في Nexus POS.';

module.exports = {
  SWAPS, GLOSSARY_AR, localizePrompt, REFUSAL_TEXT_AR, NO_RECEIPTS_ANSWER_AR, NO_BILLS_ANSWER_AR, BIZ_REFUSAL_TEXT_AR,
};
