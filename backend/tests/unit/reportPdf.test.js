// Phase 14 add-on: the optional `pdf` field of POST /api/ai/report/email.
const fs = require('fs');
const path = require('path');
const {
  checkReportPdf, reportPdfName, hasActiveContent, MAX_PDF_BYTES, MAX_PDF_BASE64, PDF_UNREADABLE, PDF_TOO_LARGE,
} = require('../../src/lib/reportPdf');
const { translateError } = require('../../src/lib/i18n/localizeErrors');

const fixture = (name) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name));
const pdf = (middle = '') => Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${middle}%%EOF\n`, 'latin1');
const b64 = (buf) => buf.toString('base64');

describe('checkReportPdf', () => {
  test('absent → no attachment', () => {
    expect(checkReportPdf(undefined)).toEqual({ pdf: null });
  });

  test('a valid PDF → its decoded bytes', () => {
    const buf = pdf();
    const out = checkReportPdf(b64(buf));
    expect(Buffer.isBuffer(out.pdf)).toBe(true);
    expect(out.pdf.equals(buf)).toBe(true);
  });

  test.each([
    ['a number', 123], ['null', null], ['empty', ''], ['an array', []], ['an object', {}], ['true', true],
    ['a bad character', 'JVBE*i0x'], ['whitespace', 'JVBE Ri0x'], ['a data URL', 'data:application/pdf;base64,JVBERi0='],
    ['length not a multiple of 4', 'JVBERi0'], ['padding in the middle', 'JV==Ri0x'],
    ['not a PDF', b64(Buffer.from('<html>not a pdf</html>'))],
    ['no %%EOF', b64(Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n'))],
    ['%%EOF only before the last 1024 bytes', b64(Buffer.concat([pdf(), Buffer.alloc(1100, 0x20)]))],
  ])('400 for %s', (_name, value) => {
    expect(checkReportPdf(value)).toEqual({ status: 400, error: PDF_UNREADABLE });
  });

  test('413: base64 over 4,194,304 characters, checked before decoding', () => {
    expect(MAX_PDF_BASE64).toBe(4_194_304);
    expect(checkReportPdf('A'.repeat(MAX_PDF_BASE64 + 1))).toEqual({ status: 413, error: PDF_TOO_LARGE });
    expect(checkReportPdf('*'.repeat(MAX_PDF_BASE64 + 4))).toEqual({ status: 413, error: PDF_TOO_LARGE });
  });

  test('413: decoded 3 MiB + 1 byte; exactly 3 MiB is fine', () => {
    expect(MAX_PDF_BYTES).toBe(3 * 1024 * 1024);
    const exact = Buffer.alloc(MAX_PDF_BYTES, 0x20);
    exact.write('%PDF-', 0, 'latin1');
    exact.write('%%EOF\n', exact.length - 6, 'latin1');
    expect(checkReportPdf(b64(exact)).pdf.length).toBe(MAX_PDF_BYTES);
    const over = Buffer.concat([exact, Buffer.from(' ')]);
    expect(checkReportPdf(b64(over))).toEqual({ status: 413, error: PDF_TOO_LARGE });
  });

  test('the two texts have Arabic', () => {
    expect(translateError(PDF_UNREADABLE)).toBe('تعذّرت قراءة ملف PDF.');
    expect(translateError(PDF_TOO_LARGE)).toBe('ملف PDF كبير جدًا.');
  });
});

describe('active content (security note 7)', () => {
  test.each([
    '<< /S /JavaScript /JS (app.alert(1)) >>',
    '<< /JS 5 0 R >>',
    '<< /S /Launch /F (calc.exe) >>',
    '<< /Type /EmbeddedFile >>',
    '<< /Names << /EmbeddedFiles 3 0 R >> >>',
    '<< /Type /Catalog /OpenAction 4 0 R >>',
    '<< /Type /ObjStm /N 3 >>',
    '<< /S /J#61vaScript >>',
    '<< /J#53 (x) >>',
  ])('refused outside a stream: %s', (dict) => {
    const buf = pdf(`2 0 obj\n${dict}\nendobj\n`);
    expect(hasActiveContent(buf)).toBe(true);
    expect(checkReportPdf(b64(buf))).toEqual({ status: 400, error: PDF_UNREADABLE });
  });

  test('short names and #-escapes inside stream data are fine (images are binary)', () => {
    const data = '/JS /J#53 /A#42 %JS';
    for (const sep of ['>>\nstream\n', '>>stream\n', '>> stream\r\n']) {
      const buf = pdf(`2 0 obj\n<< /Length ${data.length} ${sep}${data}\nendstream\nendobj\n`);
      expect(hasActiveContent(buf)).toBe(false);
      expect(checkReportPdf(b64(buf)).pdf).toBeTruthy();
    }
  });

  test.each(['/JavaScript', '/OpenAction', '/Launch', '/EmbeddedFile', '/ObjStm', '/RichMedia', '/AcroForm'])(
    'the long name %s is refused even inside stream data', (name) => {
      const data = `xx ${name} yy`;
      const buf = pdf(`2 0 obj\n<< /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`);
      expect(hasActiveContent(buf)).toBe(true);
      expect(checkReportPdf(b64(buf))).toEqual({ status: 400, error: PDF_UNREADABLE });
    },
  );

  // Security review finding 1: a fake ">>stream ... endstream" pair in
  // comments or string literals hid real objects from the outside-stream scan.
  const hidden = (open, close) => Buffer.from([
    '%PDF-1.4', open,
    '1 0 obj << /Type /Catalog /Pages 2 0 R /OpenAction 3 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj',
    '3 0 obj << /S /JavaScript /JS (app.alert\\(1\\)) >> endobj',
    close, 'trailer << /Root 1 0 R >>', '%%EOF', '',
  ].join('\n'), 'latin1');

  test.each([
    ['in % comments', '% >>stream', '% endstream'],
    ['in string literals', '(>>stream\n)', '(endstream)'],
  ])('a fake stream %s no longer hides /OpenAction and /JavaScript', (_name, open, close) => {
    const buf = hidden(open, close);
    expect(hasActiveContent(buf)).toBe(true);
    expect(checkReportPdf(b64(buf)).status).toBe(400);
  });

  test('a comment that names "stream" is refused; the dart_pdf header comments are fine', () => {
    expect(hasActiveContent(pdf('% >>stream\n'))).toBe(true);
    expect(hasActiveContent(pdf('2 0 obj << >> % endstream\nendobj\n'))).toBe(true);
    expect(hasActiveContent(Buffer.from('%PDF-1.5\n%\xc2\xa5\xc2\xb1\xc3\xab\n% https://github.com/DavBfr/dart_pdf\n%%EOF\n', 'latin1')))
      .toBe(false);
  });

  // Security review round 2, R2-1: readers find objects by the xref offsets,
  // so an object inside a real stream's data was never scanned.
  const inRealStream = (objects) => {
    const data = objects.join('\n');
    return pdf(`2 0 obj\n<< /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`);
  };

  test.each([
    ['/AA + /Rendition /JS', [
      '1 0 obj << /Type /Page /AA << /O 3 0 R >> >> endobj',
      '3 0 obj << /S /Rendition /JS (x) >> endobj',
    ]],
    ['#-escaped names', [
      '1 0 obj << /Type /Catalog /Open#41ction 3 0 R >> endobj',
      '3 0 obj << /S /J#61vaScript /JS (x) >> endobj',
    ]],
  ])('an object hidden in real stream data is refused: %s', (_name, objects) => {
    const buf = inRealStream(objects);
    expect(hasActiveContent(buf)).toBe(true);
    expect(checkReportPdf(b64(buf))).toEqual({ status: 400, error: PDF_UNREADABLE });
  });

  test('numbers and words in stream data that are not an object header are fine', () => {
    for (const data of ['1 0 0 1 20 30 cm', '12 0 objects', '1 0 R 2 0 R', '/XFA 4 0 R']) {
      expect(hasActiveContent(inRealStream([data]))).toBe(false);
    }
  });

  test('names that only start like one are fine', () => {
    expect(hasActiveContent(pdf('<< /JSON 1 /Launcher 2 /JavaScripts 3 >>'))).toBe(false);
  });

  // Made with the app's Dart `pdf` package: the first two by the same calls
  // as lib/widgets/report_pdf.dart, with image pixels that spell those names
  // (ASCII85 and Flate streams); the third is a real ReportPdf.build output
  // from flutter_app/test/report_pdf_test.dart.
  test("the app's own PDFs (Dart pdf package) pass", () => {
    for (const name of ['dart-pdf-plain.pdf', 'dart-pdf-deflate.pdf', 'dart-pdf-app-report.pdf']) {
      const buf = fixture(name);
      expect(checkReportPdf(b64(buf)).pdf.equals(buf)).toBe(true);
    }
  });
});

describe('reportPdfName', () => {
  test('dated from the checked period; one day; else the preset', () => {
    expect(reportPdfName({ period: '1m', from: '2026-11-01', to: '2026-11-26' })).toBe('Nexus-report-2026-11-01-to-2026-11-26.pdf');
    expect(reportPdfName({ period: 'custom', from: '2026-11-26', to: '2026-11-26' })).toBe('Nexus-report-2026-11-26.pdf');
    expect(reportPdfName({ period: '1y' })).toBe('Nexus-report-1y.pdf');
    expect(reportPdfName({ period: '1m', from: '../../x', to: '2026-11-26' })).toBe('Nexus-report-1m.pdf');
  });
});
