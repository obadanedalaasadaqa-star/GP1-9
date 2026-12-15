import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/report_pdf_file.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:provider/provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as harness show pumpScreen;
import 'support/l10n_harness.dart' show arStrings, enStrings;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({}));

  Future<void> pump(WidgetTester tester, Receipt r) async {
    tester.view.physicalSize = const Size(600, 2000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ChangeNotifierProvider(
      create: (_) => ThemeProvider(),
      child: MaterialApp(home: ReceiptDetailScreen(receipt: r)),
    ));
  }

  final storeReceipt = Receipt.fromJson({
    'id': 'ab12cd34-0000-0000-0000-000000000000',
    'storeName': 'Carrefour', 'category': 'Supermarket', 'totalAmount': 10.995,
    'items': ['Rice 2kg', 'Milk x2', 'Bread'],
    'lineItems': [
      {'name': 'Rice 2kg', 'qty': 1, 'unitPrice': 7.995},
      {'name': 'Milk', 'qty': 2, 'unitPrice': 1.25},
      {'name': 'Bread', 'qty': 1, 'unitPrice': 0.5},
    ],
    'pointsEarned': 10, 'createdAt': '2026-11-08T20:39:00.000Z',
    'storePoints': {'earned': 10, 'spent': 0, 'refunded': 0, 'balance': 140},
  });

  test('lineItems survive the JSON round trip (offline cache)', () {
    final back = Receipt.fromJson(storeReceipt.toJson());
    expect(back.lineItems!.map((l) => [l.name, l.qty, l.unitPrice]).toList(), [
      ['Rice 2kg', 1, 7.995], ['Milk', 2, 1.25], ['Bread', 1, 0.5],
    ]);
    expect(Receipt.fromJson({...storeReceipt.toJson()}..remove('lineItems')).lineItems, isNull);
  });

  test('line totals are summed in fils', () {
    expect(const LineItem(name: 'x', qty: 3, unitPrice: 0.1).lineTotal, 0.3);
    expect(ReceiptDetailScreen.formatUnitPrice(7.995), '7.995');
    expect(ReceiptDetailScreen.formatUnitPrice(1.25), '1.25');
  });

  testWidgets('store receipt: every line with qty × price and line total, then the total', (tester) async {
    await pump(tester, storeReceipt);
    expect(find.text('Carrefour'), findsOneWidget);
    expect(find.text('Receipt #AB12CD34'), findsOneWidget);
    expect(find.text('Rice 2kg'), findsOneWidget);
    expect(find.text('1 × 7.995 JD'), findsOneWidget);
    expect(find.text('8.00 JD'), findsOneWidget);   // 7.995 → 8.00 (fils first)
    expect(find.text('Milk'), findsOneWidget);
    expect(find.text('2 × 1.25 JD'), findsOneWidget);
    expect(find.text('2.50 JD'), findsOneWidget);
    expect(find.text('1 × 0.50 JD'), findsOneWidget);
    expect(find.text('4 items'), findsOneWidget);   // 1 + 2 + 1
    final total = tester.widget<Text>(find.byKey(const ValueKey('receipt-total')));
    expect(total.data, '11.00 JD');                 // 10.995 → 11.00
    expect(find.text('+10'), findsOneWidget);       // the points stamp
    expect(find.text('POINTS'), findsOneWidget);
    expect(find.textContaining('not saved'), findsNothing);
  });

  testWidgets('older receipt without prices: item names and a note', (tester) async {
    await pump(tester, Receipt(
      id: 'r2', storeName: 'Zara', category: 'Clothing', totalAmount: 80,
      items: const ['Jacket', 'Socks x2'], date: DateTime(2026, 10, 10, 14, 5)));
    expect(find.text('Jacket'), findsOneWidget);
    expect(find.text('Socks x2'), findsOneWidget);
    expect(find.text('Item prices were not saved for this receipt.'), findsOneWidget);
    expect(find.text('Sat, 10 Oct 2026 · 14:05'), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const ValueKey('receipt-total'))).data, '80.00 JD');
    expect(find.text('POINTS'), findsNothing);      // no points stamp
  });

  Receipt withPoints(Map<String, int>? p, {String? note, String source = 'store'}) => Receipt.fromJson({
    ...storeReceipt.toJson(),
    'pointsEarned': 999, // the lifetime number: never shown on a receipt
    'storePoints': p,
    'source': source,
    'note': note,
  });

  group('store points (#4, #5)', () {
    testWidgets('the card has earned, used, refund and the balance now; the stamp uses store points, not lifetime', (tester) async {
      await pump(tester, withPoints({'earned': 12, 'spent': 50, 'refunded': -6, 'balance': 140}));
      expect(find.text('+12 points at this store'), findsOneWidget);
      expect(find.text('50 points used'), findsOneWidget);
      expect(find.text('\u22126 points after refund'), findsOneWidget);
      expect(find.text('Balance now: 140'), findsOneWidget);
      expect(find.text('+12'), findsOneWidget); // the stamp
      expect(find.textContaining('999'), findsNothing);
    });

    testWidgets('a refund that returns points reads +50; no earned line when 0; nothing at all when null', (tester) async {
      await pump(tester, withPoints({'earned': 0, 'spent': 0, 'refunded': 50, 'balance': 60}));
      expect(find.text('+50 points after refund'), findsOneWidget);
      expect(find.textContaining('at this store'), findsNothing);
      expect(find.text('POINTS'), findsNothing);
    });

    testWidgets('no store points: no card and no stamp (999 lifetime points never make one)', (tester) async {
      await pump(tester, withPoints(null));
      expect(find.byKey(const ValueKey('receipt-points-card')), findsNothing);
      expect(find.text('POINTS'), findsNothing);
      expect(find.textContaining('999'), findsNothing);
    });

    for (final lang in ['en', 'ar']) {
      testWidgets('the card in $lang, at 320 wide, has no overflow', (tester) async {
        final s = lang == 'en' ? enStrings : arStrings;
        await harness.pumpScreen(tester, ReceiptDetailScreen(receipt: withPoints({'earned': 12, 'spent': 50, 'refunded': -6, 'balance': 1234567})),
            lang: lang, size: const Size(320, 640));
        await tester.scrollUntilVisible(find.byKey(const ValueKey('receipt-points-card')), 200,
            scrollable: find.byType(Scrollable).first);
        expect(find.textContaining(s.pointsBalanceNow('').replaceAll(RegExp(r'\s+$'), '')), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  });

  group('share a receipt (#24)', () {
    late Directory dir;
    final shared = <ShareParams>[];
    final filesDuring = <bool>[];

    setUp(() async {
      dir = await Directory.systemTemp.createTemp('nexus_share_test');
      ReportPdfFile.tempDir = () async => dir;
      shared.clear();
      filesDuring.clear();
      ReportPdfFile.shareSheet = (params) async {
        shared.add(params);
        filesDuring.add(File(params.files!.single.path).existsSync());
        return const ShareResult('', ShareResultStatus.success);
      };
    });
    tearDown(() async {
      if (await dir.exists()) await dir.delete(recursive: true);
    });

    // The picture and the file are real async work; their continuations only run when the fake clock pumps.
    Future<void> settleShare(WidgetTester tester, {int min = 3}) async {
      // Real work (toImage, file IO) under a fake clock: poll until the spinner is gone (at most ~4 s).
      for (var i = 0; i < 100; i++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 40)));
        await tester.pump();
        if (i >= min && find.byType(CircularProgressIndicator).evaluate().isEmpty) break;
      }
    }

    // google_fonts reports a failed font fetch from a real-async turn; that is not what these tests check.
    void shareTest(String name, Future<void> Function(WidgetTester tester) body) => testWidgets(name, (tester) {
      final done = Completer<void>();
      runZonedGuarded(() async {
        await body(tester);
        if (!done.isCompleted) done.complete();
      }, (e, st) {
        if ('$e'.contains('allowRuntimeFetching')) return;
        if (!done.isCompleted) done.completeError(e, st);
      });
      return done.future;
    });

    Future<void> tapShare(WidgetTester tester) async {
      await tester.tap(find.byKey(const ValueKey('receipt-share')));
      await settleShare(tester);
    }

    shareTest('shares a PNG named by date only; the file is gone afterwards', (tester) async {
      await pump(tester, withPoints({'earned': 12, 'spent': 0, 'refunded': 0, 'balance': 140}));
      await tapShare(tester);
      expect(shared, hasLength(1));
      final f = shared.single.files!.single;
      expect(f.mimeType, 'image/png');
      expect(f.name, matches(RegExp(r'^Nexus-receipt-\d{4}-\d{2}-\d{2}\.png$')));
      expect(f.name, isNot(contains('Carrefour')));
      expect(filesDuring, [true]);
      expect(dir.listSync(), isEmpty);
    });

    shareTest('in Arabic the file name still has digits 0-9 only', (tester) async {
      await harness.pumpScreen(tester, ReceiptDetailScreen(receipt: withPoints(null)), lang: 'ar', size: const Size(600, 2000));
      await tapShare(tester);
      expect(shared.single.files!.single.name, matches(RegExp(r'^Nexus-receipt-[0-9]{4}-[0-9]{2}-[0-9]{2}\.png$')));
    });

    shareTest('a failure shows the fixed text, never the exception or the path; the button works again', (tester) async {
      ReportPdfFile.shareSheet = (params) async => throw StateError('boom ${params.files!.single.path}');
      await pump(tester, withPoints(null));
      await tapShare(tester);
      expect(find.text("Couldn't make the picture. Try again."), findsOneWidget);
      expect(find.textContaining('boom'), findsNothing);
      expect(find.textContaining(dir.path), findsNothing);
      expect(dir.listSync(), isEmpty);
      expect(find.byType(CircularProgressIndicator), findsNothing);
    });

    shareTest('S127: leaving the screen while the picture is made never opens the share sheet', (tester) async {
      await pump(tester, withPoints(null));
      await tester.tap(find.byKey(const ValueKey('receipt-share')));
      await tester.pumpWidget(const SizedBox()); // the session ended / the screen was removed
      await settleShare(tester, min: 15);
      expect(shared, isEmpty);
    });

    testWidgets('S126: the picture holds the slip and the user\'s note, never the balance, points used, refund or lifetime points', (tester) async {
      await pump(tester, withPoints({'earned': 12, 'spent': 50, 'refunded': -6, 'balance': 140}, note: 'Birthday gift', source: 'user'));
      final boundary = find.ancestor(of: find.byKey(const ValueKey('receipt-total')), matching: find.byType(RepaintBoundary)).first;
      for (final f in [find.textContaining('Balance now'), find.textContaining('points used'), find.textContaining('after refund'),
          find.textContaining('at this store'), find.textContaining('999'), find.textContaining('NXS-')]) {
        expect(find.descendant(of: boundary, matching: f), findsNothing);
      }
      expect(find.descendant(of: boundary, matching: find.text('Birthday gift')), findsOneWidget);
      expect(find.descendant(of: boundary, matching: find.text('Carrefour')), findsOneWidget);
    });

    testWidgets('S126 on a store receipt with points: only the slip is in the picture', (tester) async {
      SharedPreferences.setMockInitialValues({'nexus_token': 't'}); // signed in through pumpScreen's fake server
      final r = Receipt.fromJson({
        'id': 'ab12cd34-0000-4000-8000-000000000000', 'storeName': 'Shop', 'category': 'Supermarket', 'totalAmount': 12.0,
        'items': ['x'], 'pointsEarned': 999, 'createdAt': '2026-11-08T20:39:00.000Z', 'source': 'store',
        'storePoints': {'earned': 12, 'spent': 50, 'refunded': -6, 'balance': 140},
      });
      await harness.pumpScreen(tester, ReceiptDetailScreen(receipt: r), lang: 'en', size: const Size(600, 2000));
      final u = tester.element(find.byType(ReceiptDetailScreen)).read<AuthProvider>().user!;
      expect(find.byKey(const ValueKey('receipt-points-card')), findsOneWidget); // the card really is on screen
      final b = find.ancestor(of: find.byKey(const ValueKey('receipt-total')), matching: find.byType(RepaintBoundary)).first;
      for (final t in ['Balance now', 'points used', 'after refund', 'at this store', '999', 'NXS-', u.email, u.firstName, u.lastName, u.serialNumber]) {
        expect(find.descendant(of: b, matching: find.textContaining(t)), findsNothing);
      }
      expect(find.descendant(of: b, matching: find.text('+12')), findsOneWidget); // the earned stamp is allowed
    });
  });
}
