// Bidi control characters (D3). A store name or a user's name could carry
// them to flip an amount or a code next to it inside an Arabic line, so every
// such value in an email goes through stripBidi.

// U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069.
const BIDI_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** [s] without bidi control characters; non-strings pass through unchanged. */
function stripBidi(s) {
  return typeof s === 'string' ? s.replace(BIDI_CONTROLS, '') : s;
}

module.exports = { stripBidi, BIDI_CONTROLS };
