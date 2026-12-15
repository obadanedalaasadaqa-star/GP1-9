// Phase 18: per-store points in the app: models, the socket event, the approve / decline
// sheet, the "Store points" screen, the Home card and the "Points reward" receipt line.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:nexus_app/core/loyalty_models.dart';
import 'package:nexus_app/core/realtime_service.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/screens/dashboard_screen.dart';
import 'package:nexus_app/screens/points_cards_screen.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:nexus_app/widgets/new_receipt_sheet.dart';
import 'package:nexus_app/widgets/redeem_request_sheet.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as harness show pumpScreen, run;
import 'arabic_screens_test.dart' show handler, fakeServer;
import 'realtime_service_test.dart' show FakeSocket;
import 'support/l10n_harness.dart' show enStrings, arStrings;

http.Response json(Object body, int status) => http.Response.bytes(utf8.encode(jsonEncode(body)), status,
    headers: {'content-type': 'application/json; charset=utf-8'});

Future<void> act(Future<void> Function() body) => harness.run(body);
Finder key(String k) => find.byKey(ValueKey(k));

Map<String, dynamic> requestJson({
  String id = 'b1',
  String business = 'Fresh Mart',
  String kind = 'credit',
  String? item,
  int valueFils = 2000,
  int points = 10,
  int balance = 120,
  int total = 5500,
  DateTime? until,
}) =>
    {
      'id': id, 'businessName': business, 'specialty': 'Pet shop', 'kind': kind, 'itemName': item,
      'valueFils': valueFils, 'points': points, 'balance': balance, 'totalFils': total,
      'until': (until ?? DateTime.now().add(const Duration(minutes: 4, seconds: 32))).toUtc().toIso8601String(),
    };

Map<String, dynamic> cardJson({
  String name = 'Fresh Mart',
  int points = 120,
  bool active = true,
  List<Map<String, dynamic>>? rewards,
}) =>
    {
      'businessId': 'biz-$name', 'name': name, 'specialty': 'Pet shop', 'category': 'Supermarket', 'active': active,
      'points': points,
      'rewards': rewards ??
          [
            {'id': 'r2', 'kind': 'item', 'pointsCost': 150, 'valueFils': null, 'itemName': 'Almarai milk 1L'},
            {'id': 'r1', 'kind': 'credit', 'pointsCost': 10, 'valueFils': 2000, 'itemName': null},
          ],
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));

  group('models', () {
    test('a request and a card parse; the rewards come cheapest first', () {
      final r = RedeemRequest.fromJson(requestJson());
      expect(r.businessName, 'Fresh Mart');
      expect(r.isCredit, isTrue);
      expect(r.balanceAfter, 110);
      final c = LoyaltyCard.fromJson(cardJson());
      expect(c.rewards.map((x) => x.pointsCost), [10, 150]);
      expect(c.rewards.first.valueJd, 2.0);
      expect(c.rewards.last.itemName, 'Almarai milk 1L');
    });

    test('bad payloads throw, so the socket drops them', () {
      expect(() => RedeemRequest.fromJson({...requestJson(), 'points': 'x'}), throwsA(anything));
      expect(() => RedeemRequest.fromJson({...requestJson()}..remove('until')), throwsA(anything));
      expect(() => LoyaltyCard.fromJson({...cardJson(), 'rewards': 'nope'}), throwsA(anything));
    });
  });

  group('realtime', () {
    late List<FakeSocket> sockets;
    late RealtimeService service;
    setUp(() {
      sockets = [];
      service = RealtimeService(createSocket: (url, token) {
        final s = FakeSocket(url, token);
        sockets.add(s);
        return s;
      });
    });
    tearDown(() => service.dispose());

    test('loyalty:request reaches the stream; a bad payload is dropped', () async {
      await service.start();
      final got = <RedeemRequest>[];
      service.redeemRequests.listen(got.add);
      sockets.single.fire('connect');
      sockets.single.fire('loyalty:request', requestJson());
      sockets.single.fire('loyalty:request', {'id': 'x'});
      sockets.single.fire('loyalty:request', 'garbage');
      await Future<void>.delayed(Duration.zero);
      expect(got, hasLength(1));
      expect(got.single.points, 10);
    });
  });

  group('the approve / decline sheet', () {
    var calls = <Map<String, dynamic>>[];
    var closed = 0;
    var decided = 0;
    late Future<http.Response> Function() reply;
    Future<http.Response> server(http.Request req) async {
      if (req.url.path.contains('/user/loyalty/requests/')) {
        calls.add(jsonDecode(req.body) as Map<String, dynamic>);
        return reply();
      }
      return fakeServer(req);
    }

    setUp(() {
      calls = [];
      closed = 0;
      decided = 0;
      reply = () async => json({'status': 'approved'}, 200);
    });

    Future<void> pumpSheet(WidgetTester tester, Map<String, dynamic> r,
        {String lang = 'en', Size size = const Size(440, 956), double scale = 1}) async {
      await harness.pumpScreen(tester, lang: lang, size: size, scale: scale,
          Scaffold(body: SingleChildScrollView(
              child: RedeemRequestSheet(
                  request: RedeemRequest.fromJson(r), onClose: () => closed++, onDecided: () => decided++))));
      handler = server;
    }

    Future<void> tap(WidgetTester tester, String k) => act(() async {
          await tester.tap(key(k));
          await tester.pump();
          await tester.pump();
        });

    testWidgets('shows the reward, the points, the balance after, the total and the time left', (tester) async {
      await pumpSheet(tester, requestJson());
      expect(find.text('Use 10 points at Fresh Mart?'), findsOneWidget);
      expect(find.text('2.00 JD off'), findsOneWidget);
      expect(find.text('110 points'), findsOneWidget);
      expect(find.text('5.50 JD'), findsOneWidget);
      expect(find.textContaining('Expires in 4:'), findsOneWidget);
    });

    testWidgets('an item reward shows the item, "Use 1 point" is singular', (tester) async {
      await pumpSheet(tester, requestJson(kind: 'item', item: 'Almarai milk 1L', points: 1));
      expect(find.text('Almarai milk 1L free'), findsOneWidget);
      expect(find.text('Use 1 point at Fresh Mart?'), findsOneWidget);
    });

    testWidgets('Approve sends approve:true once and shows Approved until Done', (tester) async {
      await pumpSheet(tester, requestJson());
      await tap(tester, 'redeem-approve');
      expect(calls, [{'approve': true}]);
      expect(find.text(enStrings.redeemApprovedTitle), findsOneWidget);
      expect(closed, 0);
      await tester.tap(key('redeem-done'));
      expect(closed, 1);
      expect(decided, 1);
    });

    testWidgets('Decline sends approve:false, closes and shows the snackbar', (tester) async {
      await pumpSheet(tester, requestJson());
      await tap(tester, 'redeem-decline');
      expect(calls, [{'approve': false}]);
      expect(closed, 1);
      expect(find.text(enStrings.redeemDeclined), findsOneWidget);
    });

    testWidgets('when the time is up, Approve and Decline are replaced by one Close', (tester) async {
      await pumpSheet(tester, requestJson(until: DateTime.now().subtract(const Duration(seconds: 1))));
      expect(key('redeem-approve'), findsNothing);
      expect(key('redeem-decline'), findsNothing);
      expect(find.text(enStrings.redeemExpired), findsOneWidget);
      await tester.tap(key('redeem-close'));
      expect(closed, 1);
      expect(calls, isEmpty);
    });

    testWidgets('the countdown running out swaps the buttons too', (tester) async {
      // DateTime.now() is the real clock in tests, so wait for real, then let the 1 s timer tick.
      await pumpSheet(tester, requestJson(until: DateTime.now().add(const Duration(milliseconds: 1500))));
      expect(key('redeem-approve'), findsOneWidget);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 1600)));
      await tester.pump(const Duration(seconds: 1));
      expect(key('redeem-approve'), findsNothing);
      expect(key('redeem-close'), findsOneWidget);
    });

    testWidgets('a 409 expired closes the sheet and shows the server text', (tester) async {
      reply = () async => json({'error': 'This request has expired.', 'code': 'expired'}, 409);
      await pumpSheet(tester, requestJson());
      await tap(tester, 'redeem-approve');
      expect(closed, 1);
      expect(find.text('This request has expired.'), findsOneWidget);
    });

    testWidgets('S59: a failing decide shows the banner, enables the buttons and is not retried', (tester) async {
      reply = () async => throw Exception('offline');
      await pumpSheet(tester, requestJson());
      await tap(tester, 'redeem-approve');
      await act(() => tester.pump(const Duration(seconds: 20)));
      expect(calls, hasLength(1));
      expect(find.text(enStrings.redeemNetwork), findsOneWidget);
      expect(closed, 0);
      expect(tester.widget<ElevatedButton>(key('redeem-approve')).onPressed, isNotNull);
    });

    final rlo = String.fromCharCode(0x202E);
    final hostile = requestJson(business: '<b>x</b>$rlo');
    testWidgets('S44/S59 (en): a store named "<b>x</b>" plus U+202E shows literally', (tester) async {
      await pumpSheet(tester, hostile);
      expect(find.textContaining('<b>x</b>', findRichText: true), findsWidgets);
    });

    testWidgets('S44/S59 (ar): the name is isolated, so the override never reaches the screen; RTL has no overflow', (tester) async {
      await pumpSheet(tester, hostile, lang: 'ar', size: const Size(320, 640), scale: 1.3);
      expect(find.textContaining('<b>x</b>', findRichText: true), findsWidgets);
      for (final t in tester.widgetList<RichText>(find.byType(RichText))) {
        expect(t.text.toPlainText().contains(rlo), isFalse);
      }
      expect(find.text(arStrings.redeemApprove), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  group('the Store points screen', () {
    var points = 120;
    Future<void> open(WidgetTester tester, Future<http.Response> Function() reply, {String lang = 'en'}) async {
      await harness.pumpScreen(tester, lang: lang,
          Builder(builder: (ctx) => Scaffold(body: Center(child: ElevatedButton(
              key: const ValueKey('open'),
              onPressed: () => PointsCardsScreen.open(ctx),
              child: const SizedBox())))));
      handler = (req) => req.url.path.endsWith('/user/loyalty') ? reply() : fakeServer(req);
      await act(() async {
        await tester.tap(key('open'));
        await tester.pumpAndSettle();
      });
    }

    testWidgets('lists a card per store with its points and rewards, enough or short', (tester) async {
      await open(tester, () async => json({'cards': [cardJson(), cardJson(name: 'Pet Palace', points: 3)]}, 200));
      expect(find.text(enStrings.pointsCardsTitle), findsOneWidget);
      expect(find.text('Fresh Mart'), findsOneWidget);
      expect(find.text('Pet Palace'), findsOneWidget);
      expect(find.text('2.00 JD off'), findsNWidgets(2));
      expect(find.text(enStrings.pointsEnough), findsOneWidget);
      expect(find.text('Needs 30 more points'), findsOneWidget);
      expect(find.text('Needs 7 more points'), findsOneWidget);
    });

    testWidgets('#10: a card with 8 rewards lists all 8, none hidden', (tester) async {
      final rewards = [
        for (var i = 1; i <= 8; i++) {'id': 'r$i', 'kind': 'credit', 'pointsCost': 10 * i, 'valueFils': 1000 * i, 'itemName': null},
      ];
      await open(tester, () async => json({'cards': [cardJson(points: 5, rewards: rewards)]}, 200));
      await tester.scrollUntilVisible(find.text('8.00 JD off'), 200, scrollable: find.byType(Scrollable).first);
      for (var i = 1; i <= 8; i++) {
        expect(find.text('$i.00 JD off', skipOffstage: false), findsOneWidget);
      }
    });

    testWidgets('an inactive store shows the note instead of rewards', (tester) async {
      await open(tester, () async => json({'cards': [cardJson(active: false)]}, 200));
      expect(find.text(enStrings.pointsStoreOff), findsOneWidget);
      expect(find.text('2.00 JD off'), findsNothing);
    });

    testWidgets('empty', (tester) async {
      await open(tester, () async => json({'cards': []}, 200));
      expect(find.text(enStrings.pointsEmptyTitle), findsOneWidget);
    });

    testWidgets('offline shows the error and Try again loads it', (tester) async {
      var fail = true;
      await open(tester, () async => fail ? throw Exception('offline') : json({'cards': [cardJson()]}, 200));
      expect(find.text(enStrings.pointsLoadFail), findsOneWidget);
      fail = false;
      await act(() async {
        await tester.tap(find.text(enStrings.tryAgain));
        await tester.pumpAndSettle();
      });
      expect(find.text('Fresh Mart'), findsOneWidget);
    });

    testWidgets('Arabic: no overflow at 320 wide', (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      await open(tester, () async => json({'cards': [cardJson(name: 'مؤسسة النور للتجارة العامة', points: 100000000)]}, 200), lang: 'ar');
      expect(find.text(arStrings.pointsCardsTitle), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    // The balance counts up once, on the first data; later reloads and Reduce Motion show the number at once.
    Future<void> openCounting(WidgetTester tester, ValueNotifier<int> tick, {bool reduceMotion = false}) async {
      await harness.pumpScreen(tester, lang: 'en',
          Builder(builder: (ctx) => Scaffold(body: Center(child: ElevatedButton(
              key: const ValueKey('open'),
              onPressed: () => Navigator.of(ctx).push(MaterialPageRoute<void>(
                  builder: (_) => MediaQuery(
                      data: MediaQuery.of(ctx).copyWith(disableAnimations: reduceMotion),
                      child: PointsCardsScreen(refreshTick: tick)))),
              child: const SizedBox())))));
      handler = (req) => req.url.path.endsWith('/user/loyalty')
          ? Future.value(json({'cards': [cardJson(points: points)]}, 200))
          : fakeServer(req);
      await act(() async {
        await tester.tap(key('open'));
        for (var i = 0; i < 4; i++) {
          await tester.pump(const Duration(milliseconds: 60));
        }
      });
    }

    testWidgets('the balance counts up on the first data, and a refreshTick reload shows the final number at once', (tester) async {
      points = 120;
      final tick = ValueNotifier(0);
      await openCounting(tester, tick);
      expect(find.text('120'), findsNothing); // still counting
      await act(() => tester.pumpAndSettle());
      expect(find.text('120'), findsOneWidget);
      points = 130;
      // Let the reload land (the token read is real async), then one frame: a count-up would show less than 130.
      await act(() async {
        tick.value++; // inside act: the request must go through the fake client
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 200)));
        await tester.pump();
      });
      expect(find.text('130'), findsOneWidget); // no second count-up
    });

    testWidgets('Reduce Motion: the final balance at once', (tester) async {
      points = 120;
      await openCounting(tester, ValueNotifier(0), reduceMotion: true);
      expect(find.text('120'), findsOneWidget);
    });

    testWidgets('the Home loyalty card opens it', (tester) async {
      await harness.pumpScreen(tester, lang: 'en', const DashboardScreen(), size: const Size(440, 956));
      handler = (req) => req.url.path.endsWith('/user/loyalty') ? Future.value(json({'cards': [cardJson()]}, 200)) : fakeServer(req);
      await act(() async {
        await tester.tap(find.text(enStrings.lifetimePoints.toUpperCase()));
        await tester.pumpAndSettle();
      });
      expect(find.byType(PointsCardsScreen), findsOneWidget);
      expect(find.text('Fresh Mart'), findsOneWidget);
    });
  });

  group('the "Points reward" receipt line', () {
    final receipt = Receipt.fromJson({
      'id': 'a1b2c3d4-0000', 'storeName': 'Fresh Mart', 'category': 'Supermarket', 'totalAmount': 3.5,
      'items': ['Milk x2', 'Points reward'], 'pointsEarned': 3,
      'lineItems': [
        {'name': 'Milk', 'qty': 2, 'unitPrice': 2.75},
        {'name': 'Points reward', 'qty': 1, 'unitPrice': -2.0, 'kind': 'credit'},
      ],
      'createdAt': '2026-12-04T10:00:00.000Z',
    });

    for (final lang in ['en', 'ar']) {
      final s = lang == 'en' ? enStrings : arStrings;
      testWidgets('detail ($lang): our word, a negative amount, no qty line', (tester) async {
        await harness.pumpScreen(tester, ReceiptDetailScreen(receipt: receipt), lang: lang, size: const Size(600, 2000));
        expect(find.text(s.receiptRewardLine), findsOneWidget);
        expect(find.textContaining('-2.00', findRichText: true), findsOneWidget);
        expect(find.textContaining('1 × -2', findRichText: true), findsNothing);
      });

      testWidgets('sheet ($lang): our word', (tester) async {
        await harness.pumpScreen(tester, lang: lang, size: const Size(440, 956),
            SingleChildScrollView(child: NewReceiptSheet(receipt: receipt, onViewArchive: () {}, onDone: () {})));
        expect(find.text(s.receiptRewardLine), findsOneWidget);
      });
    }

    test('the credit line adds up: lineTotal is negative', () {
      expect(receipt.lineItems![1].lineTotal, -2.0);
    });
  });
  group('the "Discount" receipt line (Extra 3)', () {
    final receipt = Receipt.fromJson({
      'id': 'a1b2c3d4-0001', 'storeName': 'Fresh Mart', 'category': 'Supermarket', 'totalAmount': 2.5,
      'items': ['Milk x2', 'Discount', 'Tax'], 'pointsEarned': 2,
      'lineItems': [
        {'name': 'Milk', 'qty': 2, 'unitPrice': 2.75},
        {'name': 'Discount', 'qty': 1, 'unitPrice': -3.0, 'kind': 'discount'},
        {'name': 'Tax', 'qty': 1, 'unitPrice': 0.0, 'kind': 'tax'},
      ],
      'createdAt': '2026-12-15T10:00:00.000Z',
    });

    for (final lang in ['en', 'ar']) {
      final s = lang == 'en' ? enStrings : arStrings;
      testWidgets('detail ($lang): our word, a negative amount, no qty line, two items not four', (tester) async {
        await harness.pumpScreen(tester, ReceiptDetailScreen(receipt: receipt), lang: lang, size: const Size(600, 2000));
        expect(find.text(s.receiptDiscountLine), findsOneWidget);
        expect(find.textContaining('-3.00', findRichText: true), findsOneWidget);
        expect(find.textContaining('1 × -3', findRichText: true), findsNothing);
        expect(find.text(s.itemsCount(2)), findsOneWidget);
      });

      testWidgets('sheet ($lang): our word', (tester) async {
        await harness.pumpScreen(tester, lang: lang, size: const Size(440, 956),
            SingleChildScrollView(child: NewReceiptSheet(receipt: receipt, onViewArchive: () {}, onDone: () {})));
        expect(find.text(s.receiptDiscountLine), findsOneWidget);
      });
    }

    test('the discount line adds up: lineTotal is negative and the kind survives a round trip', () {
      expect(receipt.lineItems![1].lineTotal, -3.0);
      expect(Receipt.fromJson(receipt.toJson()).lineItems![1].kind, 'discount');
    });
  });
}
