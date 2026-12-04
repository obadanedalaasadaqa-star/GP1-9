// Phase 17: claim a printed receipt (S44), the specialty line, the POS tax line,
// the fourth Add-receipt option, and the shell showing a claim once.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/claim_code.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/core/realtime_service.dart';
import 'package:nexus_app/core/receipt_event.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/main.dart';
import 'package:nexus_app/screens/claim_receipt_screen.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:nexus_app/widgets/add_receipt_sheet.dart';
import 'package:nexus_app/widgets/new_receipt_sheet.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as harness show pumpScreen, run;
import 'arabic_screens_test.dart' show handler, fakeServer;
import 'realtime_service_test.dart' show FakeSocket;
import 'support/face_id_support.dart';
import 'support/l10n_harness.dart' show enStrings, arStrings;

http.Response json(Object body, int status) => http.Response.bytes(utf8.encode(jsonEncode(body)), status,
    headers: {'content-type': 'application/json; charset=utf-8'});

const code = 'NXC-ABCDE-FGHJK';

Map<String, dynamic> claimReply({String id = 'c1'}) => {
      'receipt': {
        'id': id, 'storeName': 'Fresh Mart', 'storeSpecialty': 'Pet shop', 'category': 'Supermarket',
        'totalAmount': 4.35, 'items': ['Milk x2', 'Tax'], 'pointsEarned': 4,
        'lineItems': [
          {'name': 'Milk', 'qty': 2, 'unitPrice': 1.25},
          {'name': 'Tax', 'qty': 1, 'unitPrice': 1.85, 'kind': 'tax'},
        ],
        'createdAt': '2026-12-04T10:00:00.000Z',
      },
      'pointsEarned': 4,
      'loyaltyPoints': 104,
    };

Future<void> act(Future<void> Function() body) => harness.run(body);
Finder key(String k) => find.byKey(ValueKey(k));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));

  group('normalizeClaimCode mirrors the server', () {
    test('accepts any case, with or without dashes, spaces, the prefix, and Arabic digits', () {
      expect(normalizeClaimCode('NXC-ABCDE-FGHJK'), code);
      expect(normalizeClaimCode('nxc-abcde-fghjk'), code);
      expect(normalizeClaimCode('abcdefghjk'), code);
      expect(normalizeClaimCode(' NXC ABCDE FGHJK '), code);
      expect(normalizeClaimCode('NXC-٢٣٤٥٦-FGHJK'), 'NXC-23456-FGHJK');
    });

    test('refuses everything that is not a code', () {
      for (final bad in [
        '', 'NXC-ABCDE', 'https://example.com/NXC-ABCDE-FGHJK', 'NEXUS:NXS-ABCDE-12345:abc',
        'NXC-ABCD0-FGHJK', 'NXC-ABCDI-FGHJK', 'NXC-ABCDE-FGHJKL', 'x' * 41,
      ]) {
        expect(normalizeClaimCode(bad), isNull, reason: bad);
      }
    });
  });

  group('receipt model', () {
    test('kind and storeSpecialty survive the JSON round trip; old rows load', () {
      final r = Receipt.fromJson(claimReply()['receipt'] as Map<String, dynamic>);
      expect(r.storeSpecialty, 'Pet shop');
      expect(r.lineItems![1].kind, 'tax');
      expect(r.lineItems![0].kind, isNull);
      final back = Receipt.fromJson(r.toJson());
      expect(back.storeSpecialty, 'Pet shop');
      expect(back.lineItems![1].kind, 'tax');
      final old = Receipt.fromJson({...r.toJson()}..remove('storeSpecialty'));
      expect(old.storeSpecialty, isNull);
      expect(old.toJson().containsKey('storeSpecialty'), isFalse);
      expect(const LineItem(name: 'x', qty: 1, unitPrice: 1).toJson().containsKey('kind'), isFalse);
    });
  });

  group('receipt detail and the New receipt sheet', () {
    final receipt = Receipt.fromJson(claimReply()['receipt'] as Map<String, dynamic>);
    final noSpecialty = Receipt.fromJson({...receipt.toJson()}..remove('storeSpecialty'));

    Future<void> pumpDetail(WidgetTester tester, Receipt r, {String lang = 'en'}) async {
      tester.view.physicalSize = const Size(600, 2000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await harness.pumpScreen(tester, ReceiptDetailScreen(receipt: r), lang: lang, size: const Size(600, 2000));
    }

    testWidgets('detail: the specialty sits under the store name; the tax line is ours, with no qty line', (tester) async {
      await pumpDetail(tester, receipt);
      expect(find.byKey(const ValueKey('receipt-specialty')), findsOneWidget);
      expect(find.text('Pet shop'), findsOneWidget);
      expect(find.text(enStrings.receiptTaxLine), findsOneWidget);
      expect(find.text('Tax'), findsOneWidget); // the localized word is "Tax", the stored name is not shown twice
      expect(find.text('1 × 1.85 JD'), findsNothing);
      expect(find.text('2 × 1.25 JD'), findsOneWidget);
    });

    testWidgets('detail in Arabic shows «الضريبة», and nothing without a specialty', (tester) async {
      await pumpDetail(tester, receipt, lang: 'ar');
      expect(find.text(arStrings.receiptTaxLine), findsOneWidget);
      expect(arStrings.receiptTaxLine, 'الضريبة');
      await tester.pumpWidget(const SizedBox());
      await pumpDetail(tester, noSpecialty);
      expect(find.byKey(const ValueKey('receipt-specialty')), findsNothing);
    });

    Future<void> pumpSheet(WidgetTester tester, Receipt r, {String lang = 'ar', Size size = const Size(320, 640), double scale = 1.3}) =>
        harness.pumpScreen(tester, lang: lang, size: size, scale: scale,
            SingleChildScrollView(child: NewReceiptSheet(receipt: r, pointsEarned: 4, onViewArchive: () {}, onDone: () {})));

    testWidgets('sheet: the tax row is «الضريبة» and the specialty shows, with no overflow at 320x640', (tester) async {
      await pumpSheet(tester, receipt);
      expect(find.text('الضريبة'), findsOneWidget);
      expect(find.text('Tax'), findsNothing);
      expect(find.byKey(const ValueKey('new-receipt-specialty')), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('sheet: an older receipt whose lists do not line up keeps its own text', (tester) async {
      final odd = Receipt.fromJson({...receipt.toJson(), 'items': ['Milk x2', 'Tax', 'Extra']});
      await pumpSheet(tester, odd, lang: 'en', size: const Size(440, 956), scale: 1);
      expect(find.text('Tax'), findsOneWidget); // the stored string, not the localized word
      expect(find.text(enStrings.receiptTaxLine), findsOneWidget);
    });

    // S44: a hostile specialty is shown as plain text. The server strips bidi controls; the app
    // never renders markup, and in Arabic isolates the text so an override cannot reach the screen.
    final hostile = Receipt.fromJson({...receipt.toJson(), 'storeSpecialty': '<b>x</b>\u202E'});

    void expectPlain(WidgetTester tester, String key, {required bool arabic}) {
      final data = tester.widget<Text>(find.byKey(ValueKey(key))).data!;
      expect(data, contains('<b>x</b>'));
      if (arabic) {
        for (final t in tester.widgetList<RichText>(find.byType(RichText))) {
          expect(t.text.toPlainText().contains('\u202E'), isFalse);
        }
      }
    }

    for (final lang in ['en', 'ar']) {
      testWidgets('S44 detail ($lang): specialty "<b>x</b>" plus U+202E is literal text', (tester) async {
        await pumpDetail(tester, hostile, lang: lang);
        expectPlain(tester, 'receipt-specialty', arabic: lang == 'ar');
      });

      testWidgets('S44 New receipt sheet ($lang): specialty "<b>x</b>" plus U+202E is literal text', (tester) async {
        await pumpSheet(tester, hostile, lang: lang, size: const Size(440, 956), scale: 1);
        expectPlain(tester, 'new-receipt-specialty', arabic: lang == 'ar');
      });
    }
  });

  group('the claim screen', () {
    // The fake camera: tests call [read] as if a QR was seen.
    late void Function(String) read;
    late void Function(bool) unavailable;
    Widget scanner(BuildContext c, void Function(String) onCode, void Function(bool) onUnavailable) {
      read = onCode;
      unavailable = onUnavailable;
      return const SizedBox.expand(key: ValueKey('fake-camera'));
    }

    var claims = 0;
    late Future<http.Response> Function() reply;
    Future<http.Response> server(http.Request req) async {
      if (req.url.path.endsWith('/user/receipts/claim')) {
        claims++;
        expectSync(jsonDecode(req.body), {'code': code});
        return reply();
      }
      return fakeServer(req);
    }

    ReceiptEvent? popped;
    setUp(() {
      claims = 0;
      popped = null;
      reply = () async => json(claimReply(), 201);
    });

    Future<void> openScreen(WidgetTester tester, {String lang = 'en'}) async {
      await harness.pumpScreen(tester, lang: lang,
          Builder(builder: (ctx) => Scaffold(body: Center(child: ElevatedButton(
            key: const ValueKey('open'),
            onPressed: () async {
              popped = await Navigator.of(ctx).push<ReceiptEvent>(MaterialPageRoute(
                  builder: (_) => ClaimReceiptScreen(scannerBuilder: scanner)));
            },
            child: const SizedBox(),
          )))));
      handler = server;
      await act(() async {
        await tester.tap(key('open'));
        await tester.pumpAndSettle();
      });
    }

    Future<void> type(WidgetTester tester, String text) => act(() async {
          await tester.enterText(key('claim-field'), text);
          await tester.pump();
        });
    Future<void> press(WidgetTester tester) => act(() async {
          await tester.tap(key('claim-button'));
          await tester.pumpAndSettle();
        });

    testWidgets('the button waits for a whole code; typing maps Arabic digits and capitals', (tester) async {
      await openScreen(tester);
      expect(tester.widget<ElevatedButton>(key('claim-button')).onPressed, isNull);
      await type(tester, 'nxc-abcde');
      expect(tester.widget<ElevatedButton>(key('claim-button')).onPressed, isNull);
      await type(tester, 'nxc-abcde-fghjk');
      expect(tester.widget<TextField>(key('claim-field')).controller!.text, code);
      expect(tester.widget<ElevatedButton>(key('claim-button')).onPressed, isNotNull);
      await type(tester, 'NXC-٢٣٤٥٦-FGHJK');
      expect(tester.widget<TextField>(key('claim-field')).controller!.text, 'NXC-23456-FGHJK');
    });

    testWidgets('a typed code claims once and the screen returns the event', (tester) async {
      await openScreen(tester);
      await type(tester, code);
      await press(tester);
      expect(claims, 1);
      expect(popped!.receipt.storeSpecialty, 'Pet shop');
      expect(popped!.pointsEarned, 4);
      expect(popped!.loyaltyPoints, 104);
      expect(find.byType(ClaimReceiptScreen), findsNothing);
      // S44: the code is nowhere on the phone afterwards.
      final prefs = await SharedPreferences.getInstance();
      for (final k in prefs.getKeys()) {
        expect('${prefs.get(k)}', isNot(contains('ABCDE')), reason: k);
      }
    });

    testWidgets('a QR read claims at once', (tester) async {
      await openScreen(tester);
      await act(() async {
        read(code);
        await tester.pumpAndSettle();
      });
      expect(claims, 1);
      expect(popped, isNotNull);
    });

    testWidgets('another QR (a URL, the customer\'s own) is ignored with a notice and no request', (tester) async {
      await openScreen(tester);
      read('https://example.com/pay');
      await tester.pump();
      expect(find.text(enStrings.claimNotNexus), findsOneWidget);
      read('NEXUS:NXS-ABCDE-12345:2a323880-d0d5-429b-97bd-69ba7b69088f');
      await tester.pump();
      expect(claims, 0);
      await tester.pump(const Duration(seconds: 4));
      expect(find.text(enStrings.claimNotNexus), findsNothing);
      expect(find.byType(ClaimReceiptScreen), findsOneWidget);
    });

    for (final c in [
      (400, 'Enter the code printed on the receipt.', 'error-banner'),
      (404, "This code doesn't match a receipt.", 'error-banner'),
      (409, 'This receipt has already been claimed.', 'error-banner'),
      (403, "This store can't send receipts to Nexus right now.", 'notice-banner'),
      (429, 'Too many tries. Wait a few minutes.', 'notice-banner'),
    ]) {
      testWidgets('${c.$1}: the server text in a ${c.$3 == 'error-banner' ? 'coral' : 'amber'} banner, the screen stays', (tester) async {
        reply = () async => json({'error': c.$2}, c.$1);
        await openScreen(tester);
        await type(tester, code);
        await press(tester);
        expect(find.text(c.$2), findsOneWidget);
        expect(key(c.$3), findsOneWidget);
        expect(find.byType(ClaimReceiptScreen), findsOneWidget);
        expect(popped, isNull);
      });
    }

    testWidgets('no connection: the offline text and a Retry that claims again', (tester) async {
      var fail = true;
      reply = () async => fail ? throw http.ClientException('down') : json(claimReply(), 201);
      await openScreen(tester);
      await type(tester, code);
      await press(tester);
      expect(key('claim-retry'), findsOneWidget);
      expect(key('error-banner'), findsOneWidget);
      fail = false;
      await act(() async {
        await tester.tap(key('claim-retry'));
        await tester.pumpAndSettle();
      });
      expect(popped, isNotNull);
    });

    testWidgets('camera missing or refused: only the field, with the reason', (tester) async {
      await openScreen(tester);
      expect(key('fake-camera'), findsOneWidget);
      await act(() async {
        unavailable(true);
        await tester.pump();
      });
      expect(key('fake-camera'), findsNothing);
      expect(find.text(enStrings.claimCameraDenied), findsOneWidget);
      expect(key('claim-field'), findsOneWidget);
      expect(key('claim-button'), findsOneWidget);
    });

    testWidgets('Arabic: no overflow at 320x640 with text scale 1.3, the field is an LTR island', (tester) async {
      await harness.pumpScreen(tester, lang: 'ar', size: const Size(320, 640), scale: 1.3,
          ClaimReceiptScreen(scannerBuilder: scanner));
      expect(tester.takeException(), isNull);
      final field = tester.widget<TextField>(key('claim-field'));
      expect(field.textDirection, TextDirection.ltr);
      expect(find.text(arStrings.claimTitle), findsOneWidget);
    });
  });

  group('Add a receipt: the fourth option', () {
    testWidgets('it shows, the footer changed, and a tap opens the claim screen', (tester) async {
      await harness.pumpScreen(tester, lang: 'en',
          Builder(builder: (ctx) => Scaffold(body: Center(child: ElevatedButton(
            key: const ValueKey('open'), onPressed: () => AddReceiptSheet.open(ctx), child: const SizedBox())))));
      await act(() async {
        await tester.tap(key('open'));
        await tester.pumpAndSettle();
      });
      expect(key('add-receipt-claim'), findsOneWidget);
      expect(find.text(enStrings.addClaimTitle), findsOneWidget);
      expect(find.text('Receipts you type or scan are for your own tracking. Points come from Nexus stores.'), findsOneWidget);
      await act(() async {
        await tester.tap(key('add-receipt-claim'));
        await tester.pump();
        await tester.pump(const Duration(seconds: 1));
      });
      expect(find.byType(ClaimReceiptScreen), findsOneWidget);
    });

    testWidgets('offline it is disabled like the others', (tester) async {
      await harness.pumpScreen(tester, lang: 'en',
          Builder(builder: (ctx) => Scaffold(body: Center(child: ElevatedButton(
            key: const ValueKey('open'), onPressed: () => AddReceiptSheet.open(ctx, offline: true), child: const SizedBox())))));
      await act(() async {
        await tester.tap(key('open'));
        await tester.pumpAndSettle();
      });
      await act(() async {
        await tester.tap(key('add-receipt-claim'));
        await tester.pumpAndSettle();
      });
      expect(find.byType(ClaimReceiptScreen), findsNothing);
    });
  });

  testWidgets('the shell shows a claimed receipt once, whether the reply or the socket comes first', (tester) async {
    tester.view.physicalSize = const Size(440, 956);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    seedPlain();
    handler = fakeServer;
    final sockets = <FakeSocket>[];
    RealtimeService.debugSocketFactory = (url, token) => FakeSocket(url, token)..also(sockets.add);
    addTearDown(() => RealtimeService.debugSocketFactory = null);
    late AuthProvider auth;
    await harness.run(() async {
      auth = AuthProvider();
      await tester.pumpWidget(buildNexusRoot(auth: auth, theme: ThemeProvider(), locale: LocaleProvider(initialCode: 'en')));
      await tester.pump(const Duration(seconds: 4));
      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
    });
    final realtime = Provider.of<RealtimeService>(tester.element(find.byType(Scaffold).first), listen: false);
    final event = ReceiptEvent.fromJson(claimReply());
    await harness.run(() async {
      realtime.deliver(event); // the HTTP reply first
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
      sockets.last.fire('receipt:new', claimReply()); // then the socket's copy
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
    });
    expect(find.byType(NewReceiptSheet), findsOneWidget);
    await harness.run(() async {
      await auth.logout();
      await tester.pump(const Duration(seconds: 1));
    });
  });
}

extension<T> on T {
  void also(void Function(T) f) => f(this);
}
