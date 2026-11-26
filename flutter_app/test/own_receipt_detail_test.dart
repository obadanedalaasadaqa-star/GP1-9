// Phase 13: "Added by you" in rows, the receipt detail for own receipts, and
// the right-to-left checks (plan 6.3 F16-F18c, F22, F21 form/detail parts).
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:nexus_app/core/constants.dart';
import 'package:nexus_app/core/design.dart';
import 'package:nexus_app/core/offline_cache.dart';
import 'package:nexus_app/core/realtime_service.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/screens/archive_screen.dart';
import 'package:nexus_app/screens/own_receipt_form_screen.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:nexus_app/widgets/add_receipt_sheet.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as harness show pumpScreen, run;
import 'arabic_screens_test.dart' show handler, fakeServer, receiptJson, expectArabicScreen;
import 'own_receipt_core_test.dart' show ownJson;
import 'support/l10n_harness.dart' show enStrings, arStrings, loadTestFonts;

Future<void> act(Future<void> Function() body) => harness.run(body);
Finder key(String k) => find.byKey(ValueKey(k));

final own = Receipt.fromJson(ownJson(note: 'Home internet, November'));
final ownItems = Receipt.fromJson(ownJson(id: 'o2', store: 'Repair shop', category: 'Services', total: 5.5,
    lines: [{'name': 'Screen', 'qty': 1, 'unitPrice': 5.0}, {'name': 'Screw', 'qty': 2, 'unitPrice': 0.25}]));

/// A page that opens the detail of [r]; the detail can then pop back to it.
Future<RealtimeService> openDetail(WidgetTester tester, Receipt r, {String lang = 'en'}) async {
  final rt = RealtimeService();
  addTearDown(rt.dispose);
  await harness.pumpScreen(tester, lang: lang, size: const Size(440, 1400), ChangeNotifierProvider.value(
    value: rt,
    child: Builder(builder: (ctx) => Scaffold(body: Center(child: ElevatedButton(
      key: const ValueKey('open'),
      onPressed: () => ReceiptDetailScreen.open(ctx, r),
      child: const SizedBox(),
    )))),
  ));
  await act(() async {
    await tester.tap(key('open'));
    await tester.pumpAndSettle();
  });
  return rt;
}

final deletes = <String>[];
http.Response? Function(http.Request)? deleteReply;
Future<http.Response> server(http.Request req) async {
  if (req.method == 'DELETE' && req.url.path.contains('/user/receipts/')) {
    deletes.add(req.url.path);
    return deleteReply?.call(req) ?? http.Response('', 204);
  }
  if (req.method == 'PATCH' && req.url.path.contains('/user/receipts/')) {
    final body = jsonDecode(req.body) as Map<String, dynamic>;
    return http.Response(jsonEncode(ownJson(store: body['storeName'] as String, total: 30, note: 'edited')), 200);
  }
  return fakeServer(req);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(loadTestFonts);
  setUp(() {
    SharedPreferences.setMockInitialValues({'nexus_token': 't'});
    deletes.clear();
    deleteReply = null;
  });

  testWidgets('F16 Archive: an own row shows the tag and no time, read as one node', (tester) async {
    final now = DateTime.now();
    await harness.pumpScreen(tester, const ArchiveScreen(), lang: 'en', settle: false);
    handler = (req) async => req.url.path.endsWith('/user/receipts')
        ? http.Response(jsonEncode([
            {...ownJson(note: 'Monthly line', at: now)},
            receiptJson('s1', 'Carrefour', 'Supermarket', 12.4, items: ['Milk x2'], at: now, points: 12),
          ]), 200)
        : fakeServer(req);
    await act(() async {
      await tester.tap(find.byTooltip(enStrings.refresh));
      await tester.pumpAndSettle();
    });
    expect(key('own-tag'), findsOneWidget);
    expect(find.text('Monthly line'), findsOneWidget);
    final time = '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}';
    expect(find.textContaining(time), findsOneWidget); // only the store row has a time
    final merged = tester.getSemantics(find.ancestor(of: key('own-tag'), matching: find.byType(MergeSemantics)).first);
    expect(merged.label, allOf(contains('Electricity'), contains(enStrings.ownTag), contains('23.40')));
  });

  testWidgets('F17 own detail: tag, note, amount only, footer; no barcode, time, stamp or Done', (tester) async {
    await openDetail(tester, own);
    expect(key('own-tag'), findsOneWidget);
    expect(find.text('Home internet, November'), findsOneWidget);
    expect(find.text(enStrings.ownAmountOnly), findsOneWidget);
    expect(find.text(enStrings.itemPricesNotSaved), findsNothing);
    expect(key('own-detail-footer'), findsOneWidget);
    expect(find.text(enStrings.receiptFooter), findsNothing);
    expect(find.text(enStrings.totalLabelPlain), findsOneWidget);
    expect(find.textContaining(':'), findsNothing); // no time of day
    expect(find.byType(NxStamp), findsNothing);
    expect(find.text(enStrings.done), findsNothing);
    expect(key('receipt-edit'), findsOneWidget);
    expect(key('receipt-delete'), findsOneWidget);
  });

  testWidgets('F17 Edit opens the form and shows the returned receipt', (tester) async {
    await openDetail(tester, own);
    handler = server;
    await act(() async {
      await tester.tap(key('receipt-edit'));
      await tester.pumpAndSettle();
    });
    expect(find.byType(OwnReceiptFormScreen), findsOneWidget);
    await act(() async {
      await tester.ensureVisible(key('own-form-save'));
      await tester.tap(key('own-form-save'));
      await tester.pumpAndSettle();
    });
    expect(find.byType(OwnReceiptFormScreen), findsNothing);
    expect(find.text('edited'), findsOneWidget);
  });

  testWidgets('F17 Delete: confirm, delete, drop from the cache, refresh, pop', (tester) async {
    final rt = await openDetail(tester, own);
    await tester.runAsync(() => OfflineCache.saveReceipts([own], generation: OfflineCache.generation));
    final before = rt.refreshTick.value;
    handler = server;
    await act(() async {
      await tester.tap(key('receipt-delete'));
      await tester.pumpAndSettle();
      await tester.tap(key('receipt-delete-confirm'));
      await tester.pumpAndSettle();
    });
    expect(deletes, ['/api/user/receipts/o1']);
    expect(find.byType(ReceiptDetailScreen), findsNothing);
    expect(rt.refreshTick.value, before + 1);
    expect((await OfflineCache.loadReceipts())!.where((r) => r.id == 'o1'), isEmpty);
    expect(find.text(enStrings.receiptDeleted), findsOneWidget);
  });

  for (final (name, reply, text) in [
    ('404', () => http.Response(jsonEncode({'error': 'This receipt is gone.'}), 404), 'This receipt is gone.'),
    ('500', () => http.Response(jsonEncode({'error': "Couldn't delete the receipt. Try again."}), 500),
        "Couldn't delete the receipt. Try again."),
    ('no connection', () => throw Exception('socket'), null),
  ]) {
    testWidgets('F17 a failed delete ($name) stays open; no cache removal, no refresh', (tester) async {
      final rt = await openDetail(tester, own);
      await tester.runAsync(() => OfflineCache.saveReceipts([own], generation: OfflineCache.generation));
      final before = rt.refreshTick.value;
      deleteReply = (_) => reply();
      handler = server;
      await act(() async {
        await tester.tap(key('receipt-delete'));
        await tester.pumpAndSettle();
        await tester.tap(key('receipt-delete-confirm'));
        await tester.pumpAndSettle();
      });
      expect(find.byType(ReceiptDetailScreen), findsOneWidget);
      expect(find.text(text ?? enStrings.apiUnreachable), findsOneWidget);
      expect(rt.refreshTick.value, before);
      expect((await OfflineCache.loadReceipts())!.map((r) => r.id), ['o1']);
    });
  }

  testWidgets('F18 / F18b store receipts (even with no storeId): no Edit, Delete or tag; Done', (tester) async {
    final store = Receipt.fromJson(receiptJson('s1', 'Carrefour', 'Food', 12, items: ['Milk']));
    expect(store.isOwn, isFalse);
    await openDetail(tester, store);
    expect(key('receipt-edit'), findsNothing);
    expect(key('receipt-delete'), findsNothing);
    expect(key('own-tag'), findsNothing);
    expect(find.text(enStrings.done), findsOneWidget);
  });

  testWidgets('F18c a Supermarket page uses white text and a light status bar', (tester) async {
    await openDetail(tester, Receipt.fromJson(receiptJson('s1', 'Carrefour', 'Supermarket', 12)));
    final title = tester.widget<Text>(find.text(enStrings.receiptTitle));
    expect(title.style!.color, Colors.white);
    final region = tester.widget<AnnotatedRegion<SystemUiOverlayStyle>>(
        find.byType(AnnotatedRegion<SystemUiOverlayStyle>).last);
    expect(region.value, SystemUiOverlayStyle.light);
  });

  group('F22 right to left', () {
    testWidgets('detail: Delete left of the title, back right of it', (tester) async {
      await openDetail(tester, own, lang: 'ar');
      final title = tester.getCenter(find.text(arStrings.receiptTitle)).dx;
      expect(tester.getCenter(key('receipt-delete')).dx, lessThan(title));
      expect(tester.getCenter(find.byType(NxBackButton)).dx, greaterThan(title));
    });

    testWidgets('chooser: the chevron mirrors', (tester) async {
      await harness.pumpScreen(tester, lang: 'ar', Builder(builder: (ctx) => Scaffold(body: Center(
        child: ElevatedButton(key: const ValueKey('open'),
            onPressed: () => AddReceiptSheet.open(ctx), child: const SizedBox())))));
      await act(() async {
        await tester.tap(key('open'));
        await tester.pumpAndSettle();
      });
      final card = key('add-receipt-type');
      final chevron = find.descendant(of: card, matching: find.byIcon(Icons.chevron_right_rounded));
      expect(tester.widget<Icon>(chevron).icon!.matchTextDirection, isTrue);
      expect(tester.getCenter(chevron).dx, lessThan(tester.getCenter(card).dx));
    });

    testWidgets('form: chips from the right, Add line at the right, JD left of the price, amount segment on the right',
        (tester) async {
      await harness.pumpScreen(tester, lang: 'ar', size: const Size(440, 2000), const OwnReceiptFormScreen());
      final width = tester.getSize(find.byType(OwnReceiptFormScreen)).width;
      expect(tester.getCenter(key('own-form-mode-amount')).dx, greaterThan(tester.getCenter(key('own-form-mode-items')).dx));
      final first = tester.getRect(key('own-form-category-Supermarket'));
      for (final c in ['Food', 'Pharmacy']) {
        final r = tester.getRect(key('own-form-category-$c'));
        if (r.top == first.top) expect(r.left, lessThan(first.left));
      }
      expect(first.right, greaterThan(width - 40));
      await act(() async {
        await tester.tap(key('own-form-mode-items'));
        await tester.pumpAndSettle();
      });
      expect(tester.getRect(key('own-form-add-line')).right, greaterThan(width - 60));
      final price = key('own-form-line-0-price');
      final jd = find.descendant(of: price, matching: find.text(arStrings.unitJd));
      final editable = find.descendant(of: price, matching: find.byType(EditableText));
      expect(tester.getCenter(jd).dx, lessThan(tester.getCenter(editable).dx));
    });

    final longName = 'Abcdefghij Abcdefghij Abcdefghij Abcd'.padRight(40, 'x');
    bool clippedIsolated(String text) {
      final fsi = text.indexOf(String.fromCharCode(0x2068));
      final pdi = text.indexOf(String.fromCharCode(0x2069));
      final ellipsis = text.indexOf('…');
      return fsi >= 0 && pdi > ellipsis && ellipsis > fsi && text.contains(longName.substring(0, 24)) &&
          !text.contains(longName.substring(0, 25));
    }

    testWidgets('clip, then isolate: the delete dialog', (tester) async {
      await openDetail(tester, Receipt.fromJson(ownJson(store: longName)), lang: 'ar');
      await act(() async {
        await tester.tap(key('receipt-delete'));
        await tester.pumpAndSettle();
      });
      expect(clippedIsolated(tester.widget<Text>(key('delete-receipt-body')).data!), isTrue);
    });

    testWidgets('clip, then isolate: the "added" snackbar', (tester) async {
      handler = fakeServer;
      await harness.pumpScreen(tester, lang: 'ar', size: const Size(440, 2000), Builder(builder: (ctx) => Scaffold(
          body: Center(child: ElevatedButton(key: const ValueKey('open'),
              onPressed: () => OwnReceiptFormScreen.open(ctx), child: const SizedBox())))));
      handler = (req) async => req.url.path.endsWith('/user/receipts') && req.method == 'POST'
          ? http.Response(jsonEncode(ownJson(store: longName)), 201)
          : fakeServer(req);
      await act(() async {
        await tester.tap(key('open'));
        await tester.pumpAndSettle();
        await tester.enterText(key('own-form-amount'), '1');
        await tester.enterText(key('own-form-store'), longName);
        await tester.tap(key('own-form-category-Bills'));
        await tester.pump();
        await tester.ensureVisible(key('own-form-save'));
        await tester.tap(key('own-form-save'));
        await tester.pumpAndSettle();
      });
      final snack = tester.widget<Text>(find.descendant(of: find.byType(SnackBar), matching: find.byType(Text)));
      expect(clippedIsolated(snack.data!), isTrue);
    });
  });

  group('F21 Arabic screens at 320×640 and 440×956, text scale 1.3', () {
    // A Wednesday in August (the widest date) and a 24-character Latin name.
    final wednesday = DateTime(2026, 8, 26, 12);
    final edit = Receipt.fromJson(ownJson(store: 'Carrefour Cozmo iStore x', at: wednesday, lines: [
      {'name': 'Milk', 'qty': 2, 'unitPrice': 1.25}, {'name': 'Bread', 'qty': 1, 'unitPrice': 0.5},
      {'name': 'Tea', 'qty': 1, 'unitPrice': 2.0},
    ], total: 5.0));
    final screens = <String, Widget Function()>{
      'form add amount': () => const OwnReceiptFormScreen(),
      'form itemised, 3 lines': () => OwnReceiptFormScreen(edit: edit),
      'form scan review, 4 warnings': () => const OwnReceiptFormScreen(scansLeft: 2, draft: {
            'kind': 'items', 'storeName': '', 'category': 'Bills', 'date': null, 'totalAmount': 2.5, 'modelTotal': 3.0,
            'items': [{'name': 'Milk', 'qty': 2, 'unitPrice': 1.25}],
            'warnings': ['lines_dropped', 'total_mismatch', 'no_date', 'no_store'],
          }),
      'own detail': () => ReceiptDetailScreen(receipt: Receipt.fromJson(
          ownJson(store: 'Carrefour', category: 'Bills', note: 'فاتورة الإنترنت', at: wednesday))),
    };
    for (final size in [const Size(320, 640), const Size(440, 956)]) {
      for (final MapEntry(key: name, value: build) in screens.entries) {
        testWidgets('${size.width.toInt()}: $name', (tester) async {
          await harness.pumpScreen(tester, build(), lang: 'ar', size: size, scale: 1.3);
          expect(tester.takeException(), isNull);
          expectArabicScreen(tester, extra: const {'Cozmo', 'iStore', 'Carrefour', 'Milk', 'Bread', 'Tea'});
        });
      }
    }
  });

  test('allCategories has the order the chips use', () {
    expect(allCategories.first, 'Supermarket');
  });
}
