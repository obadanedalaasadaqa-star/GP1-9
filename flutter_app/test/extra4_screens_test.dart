// Extra 4: points history, compare prices, delete account, Home reminders and budgets, reminder dates.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/loyalty_models.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/reminders.dart';
import 'package:nexus_app/core/user_model.dart';
import 'package:nexus_app/screens/compare_prices_screen.dart';
import 'package:nexus_app/screens/dashboard_screen.dart';
import 'package:nexus_app/screens/delete_account_screen.dart';
import 'package:nexus_app/screens/points_history_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as h show pumpScreen, run, signedIn;
import 'arabic_screens_test.dart' show fakeServer, handler;
import 'fixtures/report_json.dart' show utf8Json;
import 'support/auth_fixtures.dart';

final _card = LoyaltyCard.fromJson({
  'businessId': 'biz1', 'name': 'Fresh Mart', 'specialty': null, 'category': 'Supermarket',
  'active': true, 'points': 120, 'rewards': <Object>[],
});

Map<String, dynamic> _receipt({String id = 'r1', String? returnBy, String? warrantyUntil, DateTime? at}) => {
      'id': id, 'storeName': 'Zara', 'category': 'Other', 'totalAmount': 20.0, 'items': <String>[],
      'pointsEarned': 0, 'createdAt': (at ?? DateTime.now()).toUtc().toIso8601String(),
      'returnBy': returnBy, 'warrantyUntil': warrantyUntil,
    };

String _day(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));

  group('reminder dates', () {
    test('the picker starts inside its range', () {
      final tomorrow = DateTime(2026, 6, 11);
      final today = DateTime(2026, 6, 10);
      expect(reminderInitialDate(tomorrow, today), tomorrow); // receipt after today
      expect(reminderInitialDate(DateTime(2026, 6, 1), today), today); // today inside the range
      final old = DateTime(2010, 1, 5);
      expect(reminderInitialDate(old, today), DateTime(2020, 1, 5)); // over 10 years old
    });

    test('Home shows near returns and warranties, soonest first, hides passed and refunded', () {
      final now = DateTime(2026, 6, 10, 15);
      List<Receipt> rs(List<Map<String, dynamic>> l) => [for (final j in l) Receipt.fromJson(j)];
      final rows = homeReminders(
        rs([
          _receipt(id: 'a', returnBy: '2026-06-12'),
          _receipt(id: 'b', returnBy: '2026-06-14'), // 4 days: too far for a return
          _receipt(id: 'c', warrantyUntil: '2026-07-05'),
          _receipt(id: 'd', returnBy: '2026-06-09'), // passed
          _receipt(id: 'e', returnBy: '2026-06-10', warrantyUntil: '2026-06-20'), // both dates: two rows
        ]),
        now,
      );
      expect(rows.map((r) => '${r.receipt.id}${r.warranty ? 'W' : 'R'}${r.days}'), ['eR0', 'aR2', 'eW10', 'cW25']);
    });
  });

  group('points history', () {
    Future<http.Response> Function(http.Request) server(Object body, [int status = 200]) =>
        (req) async => req.url.path.endsWith('/history') ? utf8Json(body, status) : fakeServer(req);

    for (final lang in ['en', 'ar']) {
      testWidgets('shows the entries ($lang)', (tester) async {
        await h.pumpScreen(tester, PointsHistoryScreen(card: _card), lang: lang, server: server({
          'entries': [
            {'id': 'e1', 'kind': 'earn', 'points': 12, 'createdAt': '2026-06-01T10:00:00Z'},
            {'id': 'e2', 'kind': 'redeem', 'points': -10, 'createdAt': '2026-05-01T10:00:00Z'},
          ],
        }));
        expect(find.textContaining('Fresh Mart'), findsOneWidget);
        expect(find.textContaining('12'), findsWidgets);
        expect(tester.takeException(), isNull);
      });
    }

    testWidgets('empty state', (tester) async {
      await h.pumpScreen(tester, PointsHistoryScreen(card: _card), lang: 'en', server: server({'entries': []}));
      expect(find.text('Try again'), findsNothing);
      expect(find.textContaining('Fresh Mart'), findsOneWidget);
    });

    testWidgets('error state', (tester) async {
      await h.pumpScreen(tester, PointsHistoryScreen(card: _card), lang: 'en',
          server: server({'error': 'x'}, 500));
      expect(find.text('Try again'), findsOneWidget);
    });
  });

  group('compare prices', () {
    final body = {
      'products': [
        {
          'name': 'Milk 1L',
          'stores': [
            {'storeName': 'Cozmo', 'price': 0.9, 'date': '2026-06-01T10:00:00Z'},
            {'storeName': 'Carrefour', 'price': 1.1, 'date': '2026-06-02T10:00:00Z'},
          ],
        },
        {
          'name': 'Rice',
          'stores': [
            {'storeName': 'A', 'price': 2.0, 'date': '2026-06-01T10:00:00Z'},
            {'storeName': 'B', 'price': 2.0, 'date': '2026-06-02T10:00:00Z'},
          ],
        },
      ],
    };
    Future<http.Response> Function(http.Request) server(Object b, [int status = 200]) =>
        (req) async => req.url.path.endsWith('/prices') ? utf8Json(b, status) : fakeServer(req);

    for (final lang in ['en', 'ar']) {
      testWidgets('cheapest is marked only when prices differ ($lang)', (tester) async {
        await h.pumpScreen(tester, const ComparePricesScreen(), lang: lang, server: server(body));
        expect(find.textContaining('Milk 1L'), findsOneWidget);
        expect(find.text(lang == 'en' ? 'Cheapest' : 'الأرخص'), findsOneWidget); // not on Rice
        expect(tester.takeException(), isNull);
      });
    }

    testWidgets('empty state', (tester) async {
      await h.pumpScreen(tester, const ComparePricesScreen(), lang: 'en', server: server({'products': []}));
      expect(find.textContaining('Milk 1L'), findsNothing);
      expect(find.text('Try again'), findsNothing);
    });

    testWidgets('error state', (tester) async {
      await h.pumpScreen(tester, const ComparePricesScreen(), lang: 'en', server: server({'error': 'x'}, 500));
      expect(find.text('Try again'), findsOneWidget);
    });
  });

  group('delete account', () {
    late List<http.Request> sent;
    Future<http.Response> Function(http.Request) server(int status, [Map<String, dynamic> body = const {}]) =>
        (req) async {
          if (req.method == 'DELETE' && req.url.path.endsWith('/user/me')) {
            sent.add(req);
            return status == 204 ? http.Response('', 204) : utf8Json(body, status);
          }
          return fakeServer(req);
        };

    Future<AuthProvider> signedInWith(WidgetTester tester, Future<http.Response> Function(http.Request) srv,
        {Map<String, dynamic>? user}) async {
      handler = srv;
      late AuthProvider auth;
      await h.run(() async {
        auth = await h.signedIn(tester);
        if (user != null) auth.updateUser(User.fromJson(user));
      });
      return auth;
    }

    Future<AuthProvider> open(WidgetTester tester, int status, [Map<String, dynamic> body = const {}]) async {
      sent = [];
      final srv = server(status, body);
      final auth = await signedInWith(tester, srv);
      await h.pumpScreen(tester, const DeleteAccountScreen(), lang: 'en', auth: auth, server: srv);
      return auth;
    }

    Future<void> submit(WidgetTester tester) => h.run(() async {
      await tester.enterText(find.byKey(const ValueKey('delete-account-password')), 'Secret123');
      await tester.ensureVisible(find.byKey(const ValueKey('delete-account-button')));
      await tester.tap(find.byKey(const ValueKey('delete-account-button')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('delete-account-confirm')));
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 200)); // a spinner may still turn, so no pumpAndSettle
      }
    });

    testWidgets('a wrong password keeps the user signed in and shows the message', (tester) async {
      final auth = await open(tester, 401, {'error': 'Wrong password.', 'code': 'wrong_password'});
      await submit(tester);
      expect(auth.user, isNotNull);
      expect(find.text("That password isn't right."), findsOneWidget);
      expect(find.textContaining('session'), findsNothing);
    });

    testWidgets('success signs out, clears the stored token and leaves the notice', (tester) async {
      final auth = await open(tester, 204);
      await submit(tester);
      expect(sent, hasLength(1));
      expect(auth.user, isNull);
      expect(auth.biometricNotice, BiometricNotice.accountDeleted);
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('nexus_token'), isNull);
      expect(prefs.getKeys().where((k) => prefs.get(k).toString().contains('u1')), isEmpty);
    });

    testWidgets('success also forgets the Face ID choice (S166)', (tester) async {
      SharedPreferences.setMockInitialValues({'nexus_token': 't', 'nexus_bio_declined': true});
      final auth = await open(tester, 204);
      await submit(tester);
      expect((await SharedPreferences.getInstance()).containsKey('nexus_bio_declined'), isFalse);
      expect(auth.user, isNull);
    });

    testWidgets('a 401 with no code signs out without a "session expired" message', (tester) async {
      final auth = await open(tester, 401, {'error': 'Unauthorized'});
      await submit(tester);
      expect(auth.user, isNull);
      expect(find.textContaining('expired'), findsNothing);
    });

    testWidgets('no connection says it may have worked and stays', (tester) async {
      sent = [];
      Future<http.Response> srv(http.Request req) async =>
          req.method == 'DELETE' ? throw const SocketException('down') : fakeServer(req);
      final auth = await signedInWith(tester, srv);
      await h.pumpScreen(tester, const DeleteAccountScreen(), lang: 'en', auth: auth, server: srv);
      await submit(tester);
      expect(auth.user, isNotNull);
      expect(find.textContaining("couldn't confirm"), findsOneWidget);
    });

    testWidgets('a Google-only account sees no password field', (tester) async {
      final auth = await signedInWith(tester, fakeServer, user: {...userJson(), 'passwordSet': false});
      await h.pumpScreen(tester, const DeleteAccountScreen(), lang: 'ar', auth: auth);
      expect(find.byKey(const ValueKey('delete-account-password')), findsNothing);
      expect(tester.takeException(), isNull);
    });
  });

  group('Home', () {
    Future<http.Response> Function(http.Request) server({bool fail = false, List<Map<String, dynamic>>? list}) =>
        (req) async {
          if (req.url.path.endsWith('/user/receipts') && req.url.queryParameters['reminders'] == '1') {
            return fail ? http.Response('{"error":"x"}', 500) : utf8Json(list ?? []);
          }
          return fakeServer(req);
        };

    testWidgets('a due return shows under Reminders', (tester) async {
      final due = _day(DateTime.now().add(const Duration(days: 1)));
      await h.pumpScreen(tester, const DashboardScreen(), lang: 'en',
          server: server(list: [_receipt(returnBy: due)]));
      expect(find.text('Reminders'), findsOneWidget);
      expect(find.text('Tomorrow'), findsOneWidget);
    });

    testWidgets('no reminders: no section', (tester) async {
      await h.pumpScreen(tester, const DashboardScreen(), lang: 'en', server: server());
      expect(find.text('Reminders'), findsNothing);
    });

    testWidgets('a failing reminders request leaves the section out', (tester) async {
      await h.pumpScreen(tester, const DashboardScreen(), lang: 'en', server: server(fail: true));
      expect(find.text('Reminders'), findsNothing);
      expect(tester.takeException(), isNull);
    });
  });
}
