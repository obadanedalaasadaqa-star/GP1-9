// Text rules for what users type into their own receipts (Phase 13). Pure.

// C0 and C1 control characters, newline and tab included.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
// Invisible bidi and format characters: U+061C, U+200B-U+200F, U+202A-U+202E,
// U+2066-U+2069. bidi.js BIDI_CONTROLS plus the zero-width U+200B-U+200D.
// The app's kInvisibleChars (core/own_receipt_form.dart) is the same set.
const INVISIBLE_RE = /[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069]/;

// Length in code points, so an emoji counts as 1 (an Arabic letter with a
// harakah counts as 2).
const codePoints = (s) => [...s].length;

const isCleanText = (s) => !CONTROL_RE.test(s) && !INVISIBLE_RE.test(s);

// "1 receipt", "3,000 receipts" (English only; errorsAr.js words the Arabic).
const countText = (n, noun) => `${n.toLocaleString('en-US')} ${n === 1 ? noun : `${noun}s`}`;

module.exports = { CONTROL_RE, INVISIBLE_RE, codePoints, isCleanText, countText };
