// A single-pass, left-to-right lexer that finds string literals in a JS file
// (Phase 14, T-B3). It tracks which quote opened the literal, backslash
// escapes, `${…}` nesting in template literals (with strings and nested
// templates inside), and skips // and /* */ comments only outside a literal.
// Regex literals are not recognised (a known gap, see decisions.md); the
// scanned files have none that contain a quote.

/** Every literal in [src]: { quote, raw (the source text between the quotes), line, start }. */
function scanLiterals(src) {
  const out = [];
  let i = 0;
  let line = 1;
  const n = src.length;

  function readQuoted(q) {
    const startLine = line;
    const start = i;
    i++; // opening quote
    let raw = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') { raw += c + (src[i + 1] ?? ''); if (src[i + 1] === '\n') line++; i += 2; continue; }
      if (c === '\n') line++;
      if (c === q) { i++; break; }
      raw += c;
      i++;
    }
    out.push({ quote: q, raw, line: startLine, start });
  }

  // Reads a template literal from the backtick at i; nested ${…} may hold
  // anything (strings, templates, braces), which is scanned too.
  function readTemplate() {
    const startLine = line;
    const start = i;
    i++; // backtick
    let raw = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') { raw += c + (src[i + 1] ?? ''); i += 2; continue; }
      if (c === '\n') line++;
      if (c === '`') { i++; break; }
      if (c === '$' && src[i + 1] === '{') {
        const exprStart = i;
        i += 2;
        let depth = 1;
        while (i < n && depth > 0) {
          const d = src[i];
          if (d === "'" || d === '"') { readQuoted(d); continue; }
          if (d === '`') { readTemplate(); continue; }
          if (d === '{') depth++;
          else if (d === '}') depth--;
          else if (d === '\n') line++;
          i++;
        }
        raw += src.slice(exprStart, i);
        continue;
      }
      raw += c;
      i++;
    }
    out.push({ quote: '`', raw, line: startLine, start });
  }

  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') { readQuoted(c); continue; }
    if (c === '`') { readTemplate(); continue; }
    i++;
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Unescapes a plain quoted literal's source text (\' \" \\ \n). */
function unescape(raw) {
  return raw.replace(/\\(.)/g, (_m, ch) => (ch === 'n' ? '\n' : ch));
}

const FIELD_WORDS = ['bounds', 'tzOffsetMinutes', 'period', 'from', 'loginTwoFactor'];

/** Starts with a capital, `${` or a request-field word, and ends with . ? or ! */
function sentenceLike(text) {
  const starts = /^[A-Z]/.test(text) || text.startsWith('${') ||
    FIELD_WORDS.some((w) => text.startsWith(`${w} `));
  return starts && /[.?!]$/.test(text);
}

module.exports = { scanLiterals, unescape, sentenceLike };
