// Phase 14 add-on: the report as an A4 PDF made from the report widgets.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/ai_models.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/widgets/charts/column_chart.dart';
import 'package:nexus_app/widgets/charts/count_up_text.dart';
import 'package:nexus_app/widgets/report_pdf.dart';
import 'package:nexus_app/widgets/report_sections.dart';
import 'package:provider/provider.dart';

import 'fixtures/report_json.dart';
import 'support/l10n_harness.dart';

/// A 12-month report: the tallest months card the app can show.
Map<String, dynamic> yearJson() {
  final j = reportJson();
  j['range'] = {'period': '1y', 'from': '2025-12-01', 'to': '2026-11-26', 'label': '1 Dec 2025 – 26 Nov 2026', 'days': 361};
  j['byMonth'] = [
    for (var i = 0; i < 12; i++)
      {
        'month': '${i == 0 ? 2025 : 2026}-${(i == 0 ? 12 : i).toString().padLeft(2, '0')}',
        'label': 'Month $i', 'total': 20.5 + i, 'receipts': 3, 'partial': i == 11,
      },
  ];
  j['byCategory'] = [
    for (final c in ['Supermarket', 'Food', 'Pharmacy', 'Clothing', 'Electronics'])
      {'category': c, 'total': 50.0, 'receipts': 4, 'sharePercent': 20, 'previousTotal': 0},
  ];
  j['topStores'] = [for (var i = 0; i < 5; i++) {'storeName': 'Store $i', 'total': 40.0 - i, 'receipts': 2}];
  j['biggestReceipts'] = [
    for (var i = 0; i < 5; i++)
      {'date': '2026-0${i + 1}-03T09:12:00.000Z', 'storeName': 'Store $i', 'category': 'Food', 'total': 30.0 - i},
  ];
  return j;
}

/// Mirrors the server's check (backend/src/lib/reportPdf.js): no long
/// active-content name anywhere, no `%` comment naming `stream`, no object
/// header inside stream data, and no active content named outside it.
bool hasActiveContent(Uint8List bytes) {
  final all = latin1.decode(bytes);
  if (RegExp(r'/(?:JavaScript|OpenAction|Launch|EmbeddedFiles?|ObjStm|RichMedia|AcroForm)(?![A-Za-z0-9])').hasMatch(all)) {
    return true;
  }
  if (RegExp(r'%[^\r\n]*stream').hasMatch(all)) return true;
  final stream = RegExp(r'>>\s*stream\r?\n[\s\S]*?endstream');
  final objHeader = RegExp(r'\d+[\x00\t\n\f\r ]+\d+[\x00\t\n\f\r ]+obj(?![A-Za-z0-9])');
  if (stream.allMatches(all).any((m) => objHeader.hasMatch(m[0]!))) return true;
  final text = all.replaceAll(stream, '>>');
  return RegExp(r'/(?:JavaScript|JS|Launch|EmbeddedFiles?|OpenAction|ObjStm)(?![A-Za-z0-9])'
          r'|/[^\s/<>\[\]()%{}]*#[0-9A-Fa-f]{2}')
      .hasMatch(text);
}

int pageCount(Uint8List bytes) => RegExp(r'/Type\s*/Page(?![s])').allMatches(latin1.decode(bytes)).length;

/// Runs [body] for real (toImage needs it), ignoring google_fonts' "no
/// runtime fetching" errors: the Latin fonts can't be fetched in tests and
/// the bundled Plex stands in (l10n_harness.dart).
Future<T> withoutFontFetch<T>(Future<T> Function() body) {
  final done = Completer<T>();
  runZonedGuarded(() async {
    final value = await body();
    if (!done.isCompleted) done.complete(value);
  }, (e, s) {
    if ('$e'.contains('allowRuntimeFetching')) return;
    if (!done.isCompleted) done.completeError(e, s);
  });
  return done.future;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;

  group('paginate', () {
    test('greedy, a 16 gap between blocks, never splits a block', () {
      final p = ReportPdf.paginate([300, 200, 200, 100], 698);
      expect([for (final x in p) x.page], [0, 0, 1, 1]);
      expect(p[1].top, 316);
      expect(p[2].top, 0); // 316 + 200 + 16 + 200 > 698: starts page 2
      expect(p[3].top, 216);
      expect([for (final x in p) x.height], [300, 200, 200, 100]);
      // Exactly full still fits.
      expect([for (final x in ReportPdf.paginate([341, 341], 698)) x.page], [0, 0]);
    });

    test('a block taller than a page is scaled to fit, on its own page', () {
      final p = ReportPdf.paginate([100, 900, 50], 698);
      expect([for (final x in p) x.page], [0, 1, 2]);
      expect(p[1].height, 698);
      expect(p[1].top, 0);
    });

    test('the first block (title + AI card) is always on page 1 at the top', () {
      final p = ReportPdf.paginate([800], 698);
      expect(p.single.page, 0);
      expect(p.single.top, 0);
      expect(ReportPdf.paginate([], 698), isEmpty);
    });
  });

  // ── The blocks as drawn for print (design review findings 1-3, S3) ──
  Future<void> pumpSection(WidgetTester tester, Map<String, dynamic> json, ReportSectionKind kind,
      {bool forPrint = true, Locale locale = const Locale('ar')}) async {
    tester.view.physicalSize = const Size(ReportPdf.contentWidth, 1500);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ChangeNotifierProvider<ThemeProvider>.value(
      value: ThemeProvider.fixed(dark: false),
      child: localizedApp(Scaffold(body: SingleChildScrollView(child: ReportSection(
          report: SpendingReport.fromJson(json), kind: kind, cacheKey: 'k', forPrint: forPrint))),
        locale: locale),
    ));
    await tester.pumpAndSettle();
  }

  testWidgets('print: 12 Arabic months all fit, no scroll (December is not dropped)', (tester) async {
    await pumpSection(tester, yearJson(), ReportSectionKind.months);
    expect(find.byKey(const ValueKey('column-chart-scroll')), findsNothing);
    expect(find.byType(SingleChildScrollView), findsOneWidget); // only the test's own
    expect(tester.widget<ColumnChart>(find.byType(ColumnChart)).fitAll, isTrue);
    expect(find.descendant(of: find.byType(ColumnChart), matching: find.text('ديسمبر')), findsOneWidget);
    expect(find.descendant(of: find.byType(ColumnChart), matching: find.text('نوفمبر')), findsOneWidget);
    // The app (not print) still scrolls at this width.
    await pumpSection(tester, yearJson(), ReportSectionKind.months, forPrint: false);
    expect(find.byKey(const ValueKey('column-chart-scroll')), findsOneWidget);
  });

  testWidgets('the Arabic total ends in «د.أ», not JD', (tester) async {
    await pumpSection(tester, reportJson(), ReportSectionKind.totals, forPrint: false);
    final total = tester.widget<Text>(find.descendant(of: find.byType(CountUpText), matching: find.byType(Text))).data!;
    expect(total, endsWith(arStrings.unitSuffix));
    expect(total, contains('د.أ'));
    expect(find.textContaining('JD'), findsNothing);
  });

  testWidgets('print: the range is not repeated under the header; the caption stays', (tester) async {
    await pumpSection(tester, reportJson(), ReportSectionKind.title, locale: const Locale('en'));
    expect(find.text('1 – 11 Nov 2026'), findsNothing);
    expect(find.textContaining('compared with'), findsOneWidget);
    await pumpSection(tester, reportJson(), ReportSectionKind.title, locale: const Locale('en'), forPrint: false);
    expect(find.text('1 – 11 Nov 2026'), findsOneWidget);
  });

  testWidgets('print: the donut sits beside its legend; the app stacks them', (tester) async {
    await pumpSection(tester, yearJson(), ReportSectionKind.categories, locale: const Locale('en'));
    final donut = tester.getRect(find.byKey(const ValueKey('donut-k')));
    final legend = tester.getRect(find.text('Supermarket'));
    expect(legend.left, greaterThan(donut.right));
    expect(legend.top, lessThan(donut.bottom));
    await pumpSection(tester, yearJson(), ReportSectionKind.categories, locale: const Locale('en'), forPrint: false);
    expect(tester.getRect(find.text('Supermarket')).top,
        greaterThan(tester.getRect(find.byKey(const ValueKey('donut-k'))).bottom));
  });

  test('stores and biggest receipts are two blocks', () {
    expect(reportSectionKinds(SpendingReport.fromJson(reportJson())).skip(5),
        [ReportSectionKind.months, ReportSectionKind.stores, ReportSectionKind.receipts]);
  });

  Future<Uint8List?> make(WidgetTester tester, Map<String, dynamic> json,
      {Locale locale = const Locale('en'), ThemeMode theme = ThemeMode.light, int? maxBytes}) async {
    await loadTestFonts();
    late BuildContext ctx;
    await tester.pumpWidget(localizedApp(
      Scaffold(body: Builder(builder: (c) {
        ctx = c;
        return const SizedBox();
      })),
      locale: locale, themeMode: theme,
    ));
    final report = SpendingReport.fromJson(json);
    final bytes = await tester.runAsync(() => withoutFontFetch(() => ReportPdf.build(ctx, report,
        cacheKey: report.range.period, maxBytes: maxBytes, now: DateTime(2026, 11, 26))));
    await tester.pump(); // the off-screen trees are unmounted after the next frame
    final out = Platform.environment['NEXUS_PDF_OUT'];
    if (out != null && bytes != null) {
      File('$out/report-${locale.languageCode}-${report.range.period}.pdf').writeAsBytesSync(bytes);
    }
    return bytes;
  }

  void expectValid(Uint8List? bytes) {
    expect(bytes, isNotNull);
    expect(latin1.decode(bytes!.sublist(0, 5)), '%PDF-');
    expect(latin1.decode(bytes.sublist(bytes.length - 1024)), contains('%%EOF'));
    expect(hasActiveContent(bytes), isFalse, reason: 'the server would refuse it');
    expect(bytes.length, lessThan(ReportPdf.maxEmailBytes));
  }

  testWidgets('one month, English: a valid A4 PDF the server accepts', (tester) async {
    final bytes = await make(tester, reportJson());
    expectValid(bytes);
    expect(latin1.decode(bytes!), contains('/MediaBox[0 0 595 842]'));
    expect(pageCount(bytes), inInclusiveRange(1, 3)); // design target: 3
  });

  testWidgets('12 months, Arabic, dark app theme: valid, under the cap, more pages', (tester) async {
    final bytes = await make(tester, yearJson(), locale: const Locale('ar'), theme: ThemeMode.dark);
    expectValid(bytes);
    expect(pageCount(bytes!), inInclusiveRange(3, 4)); // design target: 4
  });

  testWidgets('no receipts: the AI card and the "No receipts" card, one page', (tester) async {
    final bytes = await make(tester,
        reportJson(receipts: 0, ai: {'status': 'not_enough_data', 'receiptCount': 0, 'minReceipts': 3}));
    expectValid(bytes);
    expect(pageCount(bytes!), 1);
  });

  testWidgets('over the cap at every scale: null (the email goes without it)', (tester) async {
    expect(await make(tester, reportJson(), maxBytes: 100), isNull);
  });
}
