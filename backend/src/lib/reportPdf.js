// The optional `pdf` field of POST /api/ai/report/email (Phase 14 add-on).
// The app makes the PDF, so these are untrusted bytes that Nexus mails from
// its own sender: checked here before the limiter and the daily quota, so a
// bad file never uses up a slot. Nothing in this file logs.

const PDF_UNREADABLE = 'The PDF could not be read.';
const PDF_TOO_LARGE = 'The PDF is too large.';

const MAX_PDF_BYTES = 3 * 1024 * 1024; // 3 MiB decoded
const MAX_PDF_BASE64 = (MAX_PDF_BYTES / 3) * 4; // 4,194,304 characters
// The bigger JSON body limit of this one route (app.js): the base64 plus room
// for the report fields. Every other route keeps the 100 kb default.
const PDF_BODY_LIMIT = '4608kb';

// Strict base64, checked before decoding: Buffer.from(s, 'base64') silently
// skips characters that don't belong.
// No backtracking: a greedy match over 4 MiB can overflow V8's regexp stack.
const NOT_BASE64 = /[^A-Za-z0-9+/]/;

// Names that make a PDF do something when it is opened (scripts, launching
// files, attached files, an action on open), plus object streams and
// #-escaped names, which could hide them from this scan. The app's own PDFs
// (Dart `pdf` package, images only) never write any of these outside a stream.
const ACTIVE = /\/(?:JavaScript|JS|Launch|EmbeddedFiles?|OpenAction|ObjStm)(?![A-Za-z0-9])|\/[^\s/<>[\]()%{}]*#[0-9A-Fa-f]{2}/;
// Stream data (compressed images) is binary, so "/JS" can turn up there by
// chance. Only the object structure between streams is scanned for these.
const STREAM = />>\s*stream\r?\n[\s\S]*?endstream/g;
// A fake ">>stream ... endstream" pair inside comments or strings would hide
// real objects from that scan (security review, finding 1). So the long
// names are looked for in the whole file, streams included: a chance hit of
// one of them in compressed image data is practically impossible. And a
// comment naming "stream" is refused: the app's PDFs only have the header
// comments (%PDF-, the binary marker, the dart_pdf line) and %%EOF.
// /AcroForm rather than /XFA: XFA always sits under an AcroForm, and four
// bytes could turn up in a large image by chance (review round 2).
const ACTIVE_ANYWHERE = /\/(?:JavaScript|OpenAction|Launch|EmbeddedFiles?|ObjStm|RichMedia|AcroForm)(?![A-Za-z0-9])/;
const COMMENT_STREAM = /%[^\r\n]*stream/;
// Readers find objects by the xref offsets, so an object can sit inside a
// real stream's bytes, where the outside-stream scan never looks (review
// round 2, R2-1). The app's PDFs never put an object header in stream data,
// and a chance hit needs at least 7 exact bytes. PDF whitespace only.
const OBJ_HEADER = /\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+obj(?![A-Za-z0-9])/;

const fail = (status, error) => ({ status, error });

/**
 * True when the PDF names active content: a long name anywhere, a comment
 * that names "stream", an object header inside stream data, or any listed
 * name or #-escape outside stream data. Best effort, not a parser: a
 * #-escaped long name in a comment or string can still pass (accepted,
 * decisions.md: the file only goes to the sender's own inbox).
 */
function hasActiveContent(buf) {
  const all = buf.toString('latin1');
  if (ACTIVE_ANYWHERE.test(all) || COMMENT_STREAM.test(all)) return true;
  for (const m of all.matchAll(STREAM)) {
    if (OBJ_HEADER.test(m[0])) return true;
  }
  return ACTIVE.test(all.replace(STREAM, '>>'));
}

/**
 * Checks the `pdf` body field.
 *   undefined           → { pdf: null } (no attachment, the old app)
 *   a checked PDF       → { pdf: Buffer }
 *   anything else       → { status: 400 | 413, error }
 */
function checkReportPdf(value) {
  if (value === undefined) return { pdf: null };
  if (typeof value !== 'string' || value.length === 0) return fail(400, PDF_UNREADABLE);
  if (value.length > MAX_PDF_BASE64) return fail(413, PDF_TOO_LARGE);
  if (value.length % 4 !== 0 || NOT_BASE64.test(value.replace(/={1,2}$/, ''))) return fail(400, PDF_UNREADABLE);
  const buf = Buffer.from(value, 'base64');
  if (buf.length > MAX_PDF_BYTES) return fail(413, PDF_TOO_LARGE);
  if (buf.length < 5 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') return fail(400, PDF_UNREADABLE);
  if (!buf.subarray(Math.max(0, buf.length - 1024)).toString('latin1').includes('%%EOF')) {
    return fail(400, PDF_UNREADABLE);
  }
  if (hasActiveContent(buf)) return fail(400, PDF_UNREADABLE);
  return { pdf: buf };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The attachment's file name, built only from the server's checked period
 * (resolvePeriod): `Nexus-report-<from>-to-<to>.pdf`, one day
 * `Nexus-report-<day>.pdf`, else `Nexus-report-<period>.pdf`. ASCII only;
 * never any client text, name or email.
 */
function reportPdfName(r) {
  if (ISO_DAY.test(r.from) && ISO_DAY.test(r.to)) {
    return r.from === r.to ? `Nexus-report-${r.from}.pdf` : `Nexus-report-${r.from}-to-${r.to}.pdf`;
  }
  return `Nexus-report-${r.period}.pdf`;
}

module.exports = {
  checkReportPdf, reportPdfName, hasActiveContent,
  PDF_UNREADABLE, PDF_TOO_LARGE, MAX_PDF_BYTES, MAX_PDF_BASE64, PDF_BODY_LIMIT,
};
