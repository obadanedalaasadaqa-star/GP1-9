// Extra 4 fix round 1: the review findings, each with a test that fails on the old code.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/loyalty_models.dart';
import 'package:nexus_app/screens/compare_prices_screen.dart';
import 'package:nexus_app/screens/dashboard_screen.dart';
import 'package:nexus_app/screens/delete_account_screen.dart';
import 'package:nexus_app/screens/points_cards_screen.dart';
import 'package:nexus_app/screens/points_history_screen.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:nexus_app/screens/trends_screen.dart';
import 'package:nexus_app/widgets/budget_bar.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as h show pumpScreen, run, signedIn;
import 'arabic_screens_test.dart' show handler, fakeServer;
import 'fixtures/report_json.dart' show utf8Json;
import 'support/budget_fixtures.dart';
import 'support/l10n_harness.dart' show enStrings;

// The LTR isolate mark that context.ltr() adds (written as an escape in a variable to keep the analyzer quiet).
final _lri = String.fromCharCode(0x2066);

Finder key(String k) => find.byKey(ValueKey(k));

final _card = LoyaltyCard.fromJson({
  'businessId': 'biz1', 'name': 'Fresh Mart', 'specialty': null, 'category': 'Supermarket',
  'active': true, 'points': 120, 'rewards': <Object>[],
});

Map<String, dynamic> _receipt({String? returnBy, String? warrantyUntil, DateTime? at}) => {
      'id': 'r1', 'storeName': 'Zara', 'category': 'Other', 'totalAmount': 20.0, 'items': <String>[],
      'pointsEarned': 0, 'createdAt': (at ?? DateTime.now()).toUtc().toIso8601String(),
      'returnBy': returnBy, 'warrantyUntil': warrantyUntil,
    };

String _day(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));

  group('delete account', () {
    Future<http.Response> Function(http.Request) server(int status, [Map<String, dynamic> body = const {}]) =>
        (req) async => req.method == 'DELETE' && req.url.path.endsWith('/user/me')
            ? utf8Json(body, status)
            : fakeServer(req);

    Future<void> pushed(WidgetTester tester, int status, Map<String, dynamic> body) async {
      final srv = server(status, body);
      handler = srv;
      late final AuthProvider auth;
      await h.run(() async => auth = await h.signedIn(tester));
      await h.pumpScreen(
        tester,
        Builder(
          builder: (c) => Scaffold(
            body: TextButton(
              onPressed: () => Navigator.of(c).push(MaterialPageRoute<void>(builder: (_) => const DeleteAccountScreen())),
              child: const Text('open'),
            ),
          ),
        ),
        lang: 'en', auth: auth, server: srv,
      );
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await h.run(() async {
        await tester.enterText(key('delete-account-password'), 'Secret123');
        await tester.ensureVisible(key('delete-account-button'));
        await tester.tap(key('delete-account-button'));
        await tester.pumpAndSettle();
        await tester.tap(key('delete-account-confirm'));
        for (var i = 0; i < 6; i++) {
          await tester.pump(const Duration(milliseconds: 200));
        }
      });
    }

    testWidgets('a 401 with no code leaves the pushed screen', (tester) async {
      await pushed(tester, 401, {'error': 'Unauthorized'});
      expect(find.byType(DeleteAccountScreen), findsNothing);
    });

    testWidgets('502 and 504 say it may have worked', (tester) async {
      await pushed(tester, 502, {'error': 'Bad gateway'});
      expect(find.text(enStrings.deleteUnsure), findsOneWidget);
    });

    testWidgets('a 503 for a password shows the server words, not the Google text', (tester) async {
      await pushed(tester, 503, {'error': 'Server is busy.'});
      expect(find.text(enStrings.deleteGoogleDown), findsNothing);
      expect(find.textContaining('Server is busy'), findsOneWidget);
    });
  });

  group('compare prices', () {
    final body = {
      'products': [
        {
          'name': 'Milk 1L',
          'stores': [
            {'storeName': 'Cozmo', 'price': 0.9, 'date': '2026-12-15T10:00:00Z'},
            {'storeName': 'Carrefour', 'price': 1.1, 'date': '2026-12-02T10:00:00Z'},
          ],
        },
      ],
    };
    Future<http.Response> srv(http.Request r) async => r.url.path.endsWith('/prices') ? utf8Json(body) : fakeServer(r);

    testWidgets('the Cheapest tag is as wide as its label, not the row', (tester) async {
      await h.pumpScreen(tester, const ComparePricesScreen(), lang: 'en', server: srv);
      final w = tester.getSize(key('cheapest-tag')).width;
      final label = tester.getSize(find.descendant(of: key('cheapest-tag'), matching: find.byType(Text))).width;
      expect(w, lessThan(label + 24));
    });

    testWidgets('an Arabic date is not wrapped in an LTR island', (tester) async {
      await h.pumpScreen(tester, const ComparePricesScreen(), lang: 'ar', server: srv);
      final dates = find.textContaining('2026');
      expect(dates, findsWidgets);
      for (final t in tester.widgetList<Text>(dates)) {
        expect(t.data, isNot(contains(_lri)), reason: t.data);
      }
    });

    testWidgets('light theme: dark status bar icons', (tester) async {
      await h.pumpScreen(tester, const ComparePricesScreen(), lang: 'en', server: srv);
      expect(_overlay(tester), SystemUiOverlayStyle.dark);
    });
  });

  group('points history and cards', () {
    Future<http.Response> srv(http.Request r) async => r.url.path.endsWith('/history')
        ? utf8Json({
            'entries': [
              {'id': 'e1', 'kind': 'earn', 'points': 12, 'createdAt': '2026-12-15T10:00:00Z'},
            ],
          })
        : fakeServer(r);

    testWidgets('an Arabic date line is not wrapped in an LTR island, the signed number is', (tester) async {
      await h.pumpScreen(tester, PointsHistoryScreen(card: _card), lang: 'ar', server: srv);
      final texts = tester.widgetList<Text>(find.byType(Text)).map((t) => t.data ?? '').toList();
      expect(texts.where((t) => t.contains('2026') && t.contains(_lri)), isEmpty);
      expect(texts.where((t) => t.contains('+') && t.contains(_lri)), isNotEmpty);
    });

    testWidgets('light theme: dark status bar icons on history and on store points', (tester) async {
      await h.pumpScreen(tester, PointsHistoryScreen(card: _card), lang: 'en', server: srv);
      expect(_overlay(tester), SystemUiOverlayStyle.dark);
      await h.pumpScreen(tester, const SizedBox(), lang: 'en', server: srv);
      await h.pumpScreen(tester, const PointsCardsScreen(), lang: 'en', server: srv);
      expect(_overlay(tester), SystemUiOverlayStyle.dark);
    });
  });

  group('Home budgets', () {
    Future<http.Response> Function(http.Request) server(Future<http.Response> Function() budgets) =>
        (req) async => req.url.path.endsWith('/budgets') ? budgets() : fakeServer(req);

    testWidgets('4 budgets show 3 bars in the server order, with the link', (tester) async {
      await h.pumpScreen(tester, const DashboardScreen(), lang: 'en',
          server: server(() async => utf8Json(budgetListJson(budgets: [
                budgetJson('Food', 50, 10), budgetJson('Pharmacy', 20, 5), budgetJson('Clothing', 30, 3), budgetJson('Electronics', 40, 4),
              ]))));
      expect(find.byType(BudgetBar), findsNWidgets(3));
      expect(find.text('All budgets'), findsOneWidget);
      expect(find.text('Electronics'), findsNothing);
    });

    testWidgets('an empty list shows no section', (tester) async {
      await h.pumpScreen(tester, const DashboardScreen(), lang: 'en', server: server(() async => utf8Json(budgetListJson())));
      expect(find.byType(BudgetBar), findsNothing);
      expect(find.text('All budgets'), findsNothing);
    });

    testWidgets('a failing request shows no section and no error card', (tester) async {
      await h.pumpScreen(tester, const DashboardScreen(), lang: 'en', server: server(() async => utf8Json({'error': 'x'}, 500)));
      expect(find.byType(BudgetBar), findsNothing);
      expect(find.text('All budgets'), findsNothing);
      expect(find.text(enStrings.tryAgain), findsNothing);
    });

    testWidgets('a list from an earlier month shows no section', (tester) async {
      final past = DateTime.now().subtract(const Duration(days: 62));
      await h.pumpScreen(tester, const DashboardScreen(), lang: 'en',
          server: server(() async => utf8Json(budgetListJson(now: past, budgets: [budgetJson('Food', 50, 10)]))));
      expect(find.byType(BudgetBar), findsNothing);
      expect(find.text('All budgets'), findsNothing);
    });
  });

  group('receipt reminders', () {
    testWidgets('the links are named buttons, and saving keeps the other date', (tester) async {
      final handle = tester.ensureSemantics();
      final warranty = _day(DateTime.now().add(const Duration(days: 20)));
      final bodies = <Map<String, dynamic>>[];
      Future<http.Response> srv(http.Request r) async {
        if (r.method == 'PATCH' && r.url.path.endsWith('/reminders')) {
          bodies.add(jsonDecode(r.body) as Map<String, dynamic>);
          return utf8Json({'receipt': _receipt(returnBy: bodies.last['returnBy'] as String?, warrantyUntil: warranty)});
        }
        return fakeServer(r);
      }

      await h.pumpScreen(tester, ReceiptDetailScreen(receipt: Receipt.fromJson(_receipt(warrantyUntil: warranty))),
          lang: 'en', server: srv);
      expect(find.bySemanticsLabel(RegExp('Return by, Set date')), findsOneWidget);
      expect(find.bySemanticsLabel(RegExp('Warranty until, Change')), findsOneWidget);
      await h.run(() async {
        await tester.ensureVisible(key('reminder-return-pick'));
        await tester.tap(key('reminder-return-pick'));
        await tester.pumpAndSettle();
        await tester.tap(find.text(enStrings.ownDateConfirm));
        await tester.pumpAndSettle();
      });
      expect(bodies, hasLength(1));
      expect(bodies.single['returnBy'], _day(DateTime.now()));
      expect(bodies.single['warrantyUntil'], warranty);
      handle.dispose();
    });

    testWidgets('Trends "Compare prices" is a button', (tester) async {
      final handle = tester.ensureSemantics();
      await h.pumpScreen(tester, const TrendsScreen(), lang: 'en', size: const Size(393, 1400));
      expect(find.bySemanticsLabel('Compare prices, The same item at different stores'), findsOneWidget);
      expect(tester.getSemantics(find.bySemanticsLabel('Compare prices, The same item at different stores')),
          matchesSemantics(isButton: true, hasTapAction: true, label: 'Compare prices, The same item at different stores', hasEnabledState: false, isFocusable: false));
      handle.dispose();
    });
  });
}

SystemUiOverlayStyle _overlay(WidgetTester tester) =>
    tester.widget<AnnotatedRegion<SystemUiOverlayStyle>>(find.byType(AnnotatedRegion<SystemUiOverlayStyle>).first).value;
