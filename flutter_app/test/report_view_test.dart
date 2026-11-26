import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexus_app/core/ai_models.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/constants.dart';
import 'package:nexus_app/core/offline_cache.dart';
import 'package:nexus_app/core/report_pdf_file.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/core/token_store.dart';
import 'package:nexus_app/core/user_model.dart';
import 'package:nexus_app/widgets/report_pdf.dart';
import 'package:nexus_app/widgets/report_view.dart';
import 'package:provider/provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fixtures/report_json.dart';

Map<String, dynamic> userJson({bool verified = true}) => {
  'id': 'u1', 'email': 'u1@nexus.test', 'name': 'Sim Tester', 'firstName': 'Sim', 'lastName': 'Tester',
  'emailVerified': verified, 'serialNumber': 'NXS-AAAAA-BBBBB', 'loyaltyPoints': 1,
  'createdAt': '2026-01-01T00:00:00.000Z',
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));

  final requests = <http.Request>[];
  late Future<http.Response> Function(http.Request) report;
  // The email route's answer (200 unless a test says otherwise).
  http.Response? Function(http.Request)? emailAnswer;
  var verified = true;
  Future<http.Response> handler(http.Request req) async {
    requests.add(req);
    if (req.url.path.endsWith('/user/me')) return http.Response(jsonEncode(userJson(verified: verified)), 200);
    if (req.url.path.endsWith('/ai/report/email')) {
      final answer = emailAnswer?.call(req);
      if (answer != null) return answer;
      return http.Response(jsonEncode({'message': 'Report sent to u1@nexus.test.'}), 200);
    }
    if (req.url.path.endsWith('/ai/report')) return report(req);
    return http.Response('{"error":"not here"}', 404);
  }

  Future<void> run(Future<void> Function() body) => http.runWithClient(body, () => MockClient(handler));

  // Widget tests can't rasterise, so the PDF maker is a fake: these bytes,
  // or whatever a test sets.
  final fakePdf = Uint8List.fromList('%PDF-1.4\n%%EOF\n'.codeUnits);
  late ReportPdfMaker makePdf;
  setUp(() {
    requests.clear();
    verified = true;
    emailAnswer = null;
    report = (_) async => utf8Json(reportJson());
    makePdf = (context, report, {required cacheKey, maxBytes, now}) async => fakePdf;
    ReportView.makePdf = (context, report, {required cacheKey, maxBytes, now}) =>
        makePdf(context, report, cacheKey: cacheKey, maxBytes: maxBytes, now: now);
  });

  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 20; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> pumpView(WidgetTester tester, {bool reduceMotion = false, bool wait = true, bool dark = false}) async {
    tester.view.physicalSize = const Size(700, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final auth = AuthProvider();
    for (var i = 0; i < 20 && auth.loading; i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    auth.updateUser(User.fromJson(userJson(verified: verified)));
    await tester.pumpWidget(MultiProvider(
      providers: [
        ChangeNotifierProvider(create: (_) => ThemeProvider()),
        ChangeNotifierProvider.value(value: auth),
      ],
      child: MaterialApp(theme: dark ? ThemeData.dark() : null, home: Builder(builder: (context) => MediaQuery(
        data: MediaQuery.of(context).copyWith(disableAnimations: reduceMotion),
        child: const Scaffold(body: ReportView()),
      ))),
    ));
    if (wait) await settle(tester);
  }

  List<String?> periodsAsked() => requests
      .where((r) => r.url.path.endsWith('/ai/report'))
      .map((r) => r.url.queryParameters['period'])
      .toList();

  testWidgets('first open asks 1m; "3 months" asks 3m; amounts via formatJd; AI text', (tester) async {
    await run(() async {
      await pumpView(tester);
      expect(periodsAsked(), ['1m']);
      expect(find.text('287.99 JD'), findsNWidgets(2)); // total and the month row
      expect(find.text('31%'), findsOneWidget);
      expect(find.text('0.00 JD'), findsOneWidget); // previous total
      expect(find.text('New'), findsOneWidget);
      expect(find.text('7 receipts · average 41.14 JD'), findsOneWidget);
      expect(find.text('November 2026 (so far)'), findsOneWidget);
      expect(find.text('You spent 287.99 JD so far.'), findsOneWidget);
      expect(find.text('Electronics was the biggest category at 89.99 JD.'), findsOneWidget);
      expect(find.text('Plan big purchases.'), findsOneWidget);
      await tester.tap(find.text('3 months'));
      await settle(tester);
    });
    expect(periodsAsked(), ['1m', '3m']);
  });

  testWidgets('visual report: cards, comparison wording, donut centre, compare labels', (tester) async {
    await run(() => pumpView(tester));
    for (final k in ['report-compare', 'report-donut', 'report-months', 'report-stores', 'report-receipts']) {
      expect(find.byKey(ValueKey(k)), findsOneWidget);
    }
    expect(find.text('compared with 1 – 11 Oct 2026 (same days last month)'), findsOneWidget);
    expect(find.text('This period vs before'), findsOneWidget);
    expect(find.text('Compared with 1 – 11 Oct 2026'), findsNothing); // the dates show once
    expect(find.text('Compared with the previous period'), findsNothing);
    expect(find.text('2 categories'), findsOneWidget);
    expect(find.text('This period'), findsOneWidget);
    expect(find.text('Before'), findsOneWidget);
    expect(find.text('288'), findsOneWidget); // the month column, whole JD
    expect(find.text('Nov'), findsOneWidget);
    expect(find.text('7 receipts · average 41.14 JD'), findsOneWidget);
  });

  testWidgets('the total counts up, and ends exactly on the server number', (tester) async {
    await run(() => pumpView(tester, wait: false));
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('287.99 JD'), findsOneWidget); // only the month row so far
    await settle(tester);
    expect(find.text('287.99 JD'), findsNWidgets(2));
  });

  testWidgets('reduce motion: the final total right away', (tester) async {
    await run(() async {
      await pumpView(tester, reduceMotion: true, wait: false);
      await tester.pump(const Duration(milliseconds: 50)); // the report request
    });
    await tester.pump();
    expect(find.text('287.99 JD'), findsNWidgets(2)); // total and the month row
  });

  testWidgets('AI unavailable: muted error, numbers still shown', (tester) async {
    report = (_) async => utf8Json(reportJson(ai: {'status': 'unavailable', 'error': 'AI summary is not set up on this server.'}));
    await run(() => pumpView(tester));
    expect(find.text('AI summary is not set up on this server.'), findsOneWidget);
    expect(find.text('287.99 JD'), findsNWidgets(2)); // total and the month row
  });

  testWidgets('not enough data and no receipts', (tester) async {
    report = (_) async => utf8Json(reportJson(
        receipts: 0, ai: {'status': 'not_enough_data', 'receiptCount': 0, 'minReceipts': 3}));
    await run(() => pumpView(tester));
    expect(find.text('The AI summary appears after 3 receipts in this period.'), findsOneWidget);
    expect(find.text('No receipts in this period.'), findsOneWidget);
    expect(find.text('By category'), findsNothing);
  });

  testWidgets('verified: email sends the same period and shows the SnackBar', (tester) async {
    await run(() async {
      await pumpView(tester);
      await tester.tap(find.text('Email me this report'));
      await settle(tester);
    });
    final email = requests.singleWhere((r) => r.url.path.endsWith('/ai/report/email'));
    expect((jsonDecode(email.body) as Map)['period'], '1m');
    // The PDF of the report on screen goes with it, as base64.
    expect((jsonDecode(email.body) as Map)['pdf'], base64Encode(fakePdf));
    expect(find.text('Report sent to u1@nexus.test.'), findsOneWidget);
    await tester.pumpAndSettle(const Duration(seconds: 5));
  });

  // ── Phase 14 add-on: report as PDF ──────────────────────────────────────
  String? emailedPdf() {
    final email = requests.where((r) => r.url.path.endsWith('/ai/report/email')).toList();
    return email.isEmpty ? null : (jsonDecode(email.single.body) as Map)['pdf'] as String?;
  }

  testWidgets('email: the PDF is asked for under the 3 MiB cap, for the period on screen', (tester) async {
    int? cap;
    String? key;
    makePdf = (context, r, {required cacheKey, maxBytes, now}) async {
      cap = maxBytes;
      key = cacheKey;
      return fakePdf;
    };
    await run(() async {
      await pumpView(tester);
      await tester.tap(find.text('Email me this report'));
      await settle(tester);
    });
    expect(cap, 3 * 1024 * 1024);
    expect(key, '1m');
    expect(emailedPdf(), isNotNull);
    await tester.pumpAndSettle(const Duration(seconds: 5));
  });

  for (final failure in ['throws', 'too big']) {
    testWidgets('email: PDF $failure → sent without it, "without the PDF"', (tester) async {
      makePdf = (context, r, {required cacheKey, maxBytes, now}) async =>
          failure == 'throws' ? throw StateError('raster failed') : null;
      await run(() async {
        await pumpView(tester);
        await tester.tap(find.text('Email me this report'));
        await settle(tester);
      });
      expect(requests.where((r) => r.url.path.endsWith('/ai/report/email')), hasLength(1));
      expect(emailedPdf(), isNull);
      expect(find.text('Report sent to u1@nexus.test, without the PDF.'), findsOneWidget);
      await tester.pumpAndSettle(const Duration(seconds: 5));
    });
  }

  List<String?> emailedPdfs() => [
    for (final r in requests.where((r) => r.url.path.endsWith('/ai/report/email')))
      (jsonDecode(r.body) as Map)['pdf'] as String?,
  ];

  for (final status in [400, 413]) {
    testWidgets('email: the server refuses the PDF ($status) → sent once more without it', (tester) async {
      emailAnswer = (req) => (jsonDecode(req.body) as Map).containsKey('pdf')
          ? http.Response(jsonEncode({'error': status == 413 ? 'The PDF is too large.' : 'The PDF could not be read.'}), status)
          : null;
      await run(() async {
        await pumpView(tester);
        await tester.tap(find.text('Email me this report'));
        await settle(tester);
      });
      expect(emailedPdfs(), [base64Encode(fakePdf), null]);
      expect(find.text('Report sent to u1@nexus.test, without the PDF.'), findsOneWidget);
      await tester.pumpAndSettle(const Duration(seconds: 5));
    });
  }

  testWidgets('email: no retry for other errors, or when no PDF was sent', (tester) async {
    // A 429 (limit) with the PDF: shown as is, not sent again.
    emailAnswer = (req) => http.Response(jsonEncode({'error': 'Too many report emails.'}), 429);
    await run(() async {
      await pumpView(tester);
      await tester.tap(find.text('Email me this report'));
      await settle(tester);
    });
    expect(emailedPdfs(), hasLength(1));
    expect(find.text('Too many report emails.'), findsOneWidget);
    await tester.pumpAndSettle(const Duration(seconds: 5));

    // A 400 to an email that had no PDF (it couldn't be made): not sent again.
    requests.clear();
    makePdf = (context, r, {required cacheKey, maxBytes, now}) async => null;
    emailAnswer = (req) => http.Response(jsonEncode({'error': 'Bad period.'}), 400);
    await run(() async {
      await tester.tap(find.text('Email me this report'));
      await settle(tester);
    });
    expect(emailedPdfs(), [null]);
    expect(find.text('Bad period.'), findsOneWidget);
    await tester.pumpAndSettle(const Duration(seconds: 5));
  });

  testWidgets('S17: the session changes while the PDF is made → no email is sent', (tester) async {
    makePdf = (context, r, {required cacheKey, maxBytes, now}) async {
      await TokenStore.saveSession('another-account'); // signed out and back in as someone else
      return fakePdf;
    };
    await run(() async {
      await pumpView(tester);
      await tester.tap(find.text('Email me this report'));
      await settle(tester);
    });
    expect(requests.where((r) => r.url.path.endsWith('/ai/report/email')), isEmpty);
    expect(find.textContaining('Report sent'), findsNothing);
    // Both buttons are back.
    expect(tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Download PDF')).onPressed, isNotNull);
  });

  testWidgets('S16: the PDF never lands in the offline cache or prefs', (tester) async {
    await run(() async {
      await pumpView(tester);
      await tester.tap(find.text('Email me this report'));
      await settle(tester);
    });
    expect(emailedPdf(), base64Encode(fakePdf));
    final prefs = await SharedPreferences.getInstance();
    for (final k in prefs.getKeys()) {
      final v = '${prefs.get(k)}';
      expect(v.contains(base64Encode(fakePdf)) || v.contains('JVBERi0') || v.contains('%PDF'), isFalse, reason: k);
    }
    await tester.pumpAndSettle(const Duration(seconds: 5));
  });

  testWidgets('Download PDF: under the email button, outlined, 54 high', (tester) async {
    await run(() => pumpView(tester));
    final download = find.widgetWithText(OutlinedButton, 'Download PDF');
    final email = find.widgetWithText(ElevatedButton, 'Email me this report');
    expect(download, findsOneWidget);
    expect(email, findsOneWidget);
    expect(tester.getTopLeft(download).dy - tester.getBottomLeft(email).dy, 10);
    expect(tester.getSize(download).height, 54);
    expect(tester.getSize(download).width, tester.getSize(email).width);
    expect(find.byIcon(Icons.download_rounded), findsOneWidget);
  });

  testWidgets('Download PDF: busy state, both off, then the share sheet; the file is gone after', (tester) async {
    final dir = Directory.systemTemp.createTempSync('nexus_report_view');
    addTearDown(() => dir.deleteSync(recursive: true));
    ReportPdfFile.tempDir = () async => dir;
    final shared = <ShareParams>[];
    ReportPdfFile.shareSheet = (params) async {
      shared.add(params);
      return const ShareResult('', ShareResultStatus.dismissed); // cancelled: no message
    };
    final gate = Completer<Uint8List?>();
    makePdf = (context, r, {required cacheKey, maxBytes, now}) {
      expect(maxBytes, isNull); // a download has no cap
      return gate.future;
    };
    await run(() => pumpView(tester));
    await tester.tap(find.text('Download PDF'));
    await tester.pump();
    expect(find.text('Making PDF…'), findsOneWidget);
    expect(find.text('Download PDF'), findsNothing);
    expect(tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Making PDF…')).onPressed, isNull);
    expect(tester.widget<ElevatedButton>(find.widgetWithText(ElevatedButton, 'Email me this report')).onPressed, isNull);
    final spinner = tester.widget<CircularProgressIndicator>(find.descendant(
        of: find.widgetWithText(OutlinedButton, 'Making PDF…'), matching: find.byType(CircularProgressIndicator)));
    expect(spinner.color, AppColors.ink);

    gate.complete(fakePdf);
    // Real file IO: let it run until the sheet was shown, the file is gone
    // and the button is back (at most 5 s).
    for (var i = 0; i < 250; i++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
      await tester.pump();
      if (shared.isNotEmpty && dir.listSync().isEmpty && find.text('Download PDF').evaluate().isNotEmpty) break;
    }
    expect(shared, hasLength(1));
    expect(shared.single.files!.single.name, 'Nexus-report-2026-11-01-to-2026-11-11.pdf');
    expect(dir.listSync(), isEmpty);
    expect(find.text('Download PDF'), findsOneWidget);
    expect(find.byType(SnackBar), findsNothing);
  });

  testWidgets('Download PDF fails → "Couldn\'t make the PDF. Try again."', (tester) async {
    makePdf = (context, r, {required cacheKey, maxBytes, now}) async => throw StateError('raster failed');
    await run(() async {
      await pumpView(tester);
      await tester.tap(find.text('Download PDF'));
      await settle(tester);
    });
    expect(find.text("Couldn't make the PDF. Try again."), findsOneWidget);
    expect(find.text('Download PDF'), findsOneWidget);
    await tester.pumpAndSettle(const Duration(seconds: 5));
  });

  testWidgets('dark mode: the email spinner uses the button text colour (ink on lime)', (tester) async {
    final gate = Completer<Uint8List?>();
    makePdf = (context, r, {required cacheKey, maxBytes, now}) => gate.future;
    await run(() => pumpView(tester, dark: true));
    await tester.tap(find.text('Email me this report'));
    await tester.pump();
    final spinner = tester.widget<CircularProgressIndicator>(find.descendant(
        of: find.widgetWithText(ElevatedButton, 'Email me this report'), matching: find.byType(CircularProgressIndicator)));
    expect(spinner.color, AppColors.ink);
    expect(tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Download PDF')).onPressed, isNull);
    gate.complete(null);
    await run(() => settle(tester));
    await tester.pumpAndSettle(const Duration(seconds: 5));
  });

  testWidgets('unverified: the button asks to verify', (tester) async {
    verified = false;
    await run(() => pumpView(tester));
    expect(find.text('Verify your email to get reports by email'), findsOneWidget);
    expect(find.text('Email me this report'), findsNothing);
  });

  testWidgets('offline with a saved report for the same period: banner, email disabled', (tester) async {
    // Saved while this user was signed in (a cache without a profile is wiped).
    await OfflineCache.saveUser(User.fromJson(userJson()));
    await OfflineCache.saveReport('1m', SpendingReport.fromJson(reportJson()), generation: OfflineCache.generation);
    report = (_) async => throw const SocketException('down');
    await run(() => pumpView(tester));
    expect(find.textContaining('Showing report saved on this phone'), findsOneWidget);
    expect(find.text('287.99 JD'), findsNWidgets(2)); // total and the month row
    final button = tester.widget<ElevatedButton>(find.ancestor(
        of: find.text('Email me this report'), matching: find.byWidgetPredicate((w) => w is ElevatedButton)));
    expect(button.onPressed, isNull);
    // Download uses the report on screen, so it works offline.
    expect(tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Download PDF')).onPressed, isNotNull);
  });

  testWidgets('offline with nothing saved for this period: error and Try again', (tester) async {
    await OfflineCache.saveUser(User.fromJson(userJson()));
    await OfflineCache.saveReport('3m', SpendingReport.fromJson(reportJson()), generation: OfflineCache.generation);
    report = (_) async => throw const SocketException('down');
    await run(() => pumpView(tester));
    expect(find.text("Couldn't load the report."), findsOneWidget);
    expect(find.text('Try again'), findsOneWidget);
  });
}
