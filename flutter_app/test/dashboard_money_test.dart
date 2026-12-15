import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/offline_cache.dart';
import 'package:nexus_app/core/stats_model.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/core/user_model.dart';
import 'package:nexus_app/screens/dashboard_screen.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'trends_screen_test.dart' show statsJson;

// The Home AI teaser asks for the insight; answer "not enough data".
const _notEnoughData = '{"status":"not_enough_data","receiptCount":0,"minReceipts":3}';

/// Insight, stats (the month total) and receipts each have their own answer.
Future<http.Response> Function(http.Request) _server(List<Receipt> receipts,
        {double month = 1.205, int count = 3, bool statsDown = false, bool receiptsDown = false}) =>
    (req) async {
      final p = req.url.path;
      if (p.endsWith('/ai/insight')) return http.Response(_notEnoughData, 200);
      if (p.endsWith('/user/stats')) {
        if (statsDown) throw const SocketException('down');
        final bounds = req.url.queryParameters['bounds']!.split(',').map(DateTime.parse).toList();
        return http.Response(jsonEncode(statsJson(bounds, current: month, count: count)), 200);
      }
      if (receiptsDown) throw const SocketException('down');
      return http.Response(jsonEncode(receipts.map((r) => r.toJson()).toList()), 200);
    };

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;

  setUp(() => SharedPreferences.setMockInitialValues({}));

  final now = DateTime.now();
  // Earlier days of this month, so they count in the month total.
  DateTime day(int d) => DateTime(now.year, now.month, d, 0, 30);
  final receipts = [
    Receipt(id: 'a', storeName: 'Carrefour', category: 'Supermarket', totalAmount: 0.1, items: const [], date: day(1)),
    Receipt(id: 'b', storeName: 'Carrefour', category: 'Supermarket', totalAmount: 0.1, items: const [], date: day(1)),
    Receipt(id: 'c', storeName: 'City Pharmacy', category: 'Pharmacy', totalAmount: 1.005, items: const [], date: day(1)),
  ];
  final user = {
    'id': 'u1', 'email': 'u1@nexus.test', 'name': 'Sim Tester', 'firstName': 'Sim',
    'lastName': 'Tester', 'emailVerified': true, 'serialNumber': 'NXS-AAAAA-BBBBB',
    'loyaltyPoints': 1, 'createdAt': '2026-01-01T00:00:00.000Z',
  };

  testWidgets('Home prints the month total and receipt amounts like Archive/Trends (fils first)',
      (tester) async {
    // Wide: test fonts draw every letter as a full square, so real-width rows overflow here.
    tester.view.physicalSize = const Size(600, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    final client = MockClient(_server(receipts));

    await http.runWithClient(() async {
      // No saved token: startup finishes without a network call; then sign the user in.
      final auth = AuthProvider();
      for (var i = 0; i < 20 && auth.loading; i++) {
        await tester.pump(const Duration(milliseconds: 10));
      }
      await auth.completeLogin('t', User.fromJson(user));
      await tester.pumpWidget(MultiProvider(
        providers: [
          ChangeNotifierProvider(create: (_) => ThemeProvider()),
          ChangeNotifierProvider.value(value: auth),
        ],
        child: const MaterialApp(home: DashboardScreen()),
      ));
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
    }, () => client);

    // 0.1 + 0.1 + 1.005 = 1.205 JD → 1.21 (the old toStringAsFixed printed 1.20)
    expect(find.text('1.21 JD'), findsOneWidget);
    expect(find.text('1.20 JD'), findsNothing);
    // A single 1.005 JD receipt → 1.01 (was 1.00)
    expect(find.textContaining('1.01 JD'), findsWidgets);
  });

  testWidgets('tapping a receipt on Home opens the full receipt', (tester) async {
    tester.view.physicalSize = const Size(600, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final client = MockClient(_server(receipts));
    await http.runWithClient(() async {
      final auth = AuthProvider();
      for (var i = 0; i < 20 && auth.loading; i++) {
        await tester.pump(const Duration(milliseconds: 10));
      }
      await auth.completeLogin('t', User.fromJson(user));
      await tester.pumpWidget(MultiProvider(
        providers: [
          ChangeNotifierProvider(create: (_) => ThemeProvider()),
          ChangeNotifierProvider.value(value: auth),
        ],
        child: const MaterialApp(home: DashboardScreen()),
      ));
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
      await tester.tap(find.text('City Pharmacy').first);
      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
    }, () => client);
    expect(find.text('Receipt'), findsOneWidget); // the receipt screen's title
    expect(find.text('Item prices were not saved for this receipt.'), findsOneWidget);
  });

  Future<void> pumpHome(WidgetTester tester, Future<http.Response> Function(http.Request) server,
      {Widget home = const DashboardScreen(), Size size = const Size(600, 2400)}) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await http.runWithClient(() async {
      final auth = AuthProvider();
      for (var i = 0; i < 20 && auth.loading; i++) {
        await tester.pump(const Duration(milliseconds: 10));
      }
      await auth.completeLogin('t', User.fromJson(user));
      await tester.pumpWidget(MultiProvider(
        providers: [
          ChangeNotifierProvider(create: (_) => ThemeProvider()),
          ChangeNotifierProvider.value(value: auth),
        ],
        child: MaterialApp(home: home),
      ));
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
    }, () => MockClient(server));
  }

  testWidgets('#1: the hero total comes from the stats, not from the 50 loaded receipts', (tester) async {
    // 50 small receipts this month, but the server says the month is 900.00 over 60 receipts.
    final fifty = [for (var i = 0; i < 50; i++) Receipt(id: 'r$i', storeName: 'S$i', category: 'Food', totalAmount: 0.1, items: const [], date: day(1))];
    await pumpHome(tester, _server(fifty, month: 900, count: 60));
    expect(find.text('900.00 JD'), findsOneWidget);
    expect(find.text('60 receipts'), findsOneWidget);
    expect(find.textContaining('Could not load'), findsNothing);
    // 100 last month: the chip compares with the stats' previous period (Trends' rule).
    expect(find.textContaining('more than'), findsOneWidget);
    // Home did not shrink the saved stats: still 6 periods (Trends shares the slot).
    expect((await OfflineCache.loadStats())!.periods, hasLength(6));
  });

  testWidgets('#2: nothing loads and nothing is saved: an error and Retry, never 0.00; Retry loads', (tester) async {
    var down = true;
    Future<http.Response> server(http.Request r) async {
      if (down && !r.url.path.endsWith('/ai/insight')) throw const SocketException('down');
      return _server(receipts, month: 40, count: 3)(r);
    }
    await pumpHome(tester, server);
    expect(find.text('Could not load receipts'), findsOneWidget);
    expect(find.text('Retry'), findsOneWidget);
    expect(find.text('—'), findsOneWidget);
    expect(find.textContaining('0.00'), findsNothing);
    expect(find.text('Today'), findsNothing);
    expect(find.text('Recent activity'), findsNothing);
    down = false;
    await http.runWithClient(() async {
      await tester.tap(find.text('Retry'));
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
    }, () => MockClient(server));
    expect(find.text('Could not load receipts'), findsNothing);
    expect(find.text('40.00 JD'), findsOneWidget);
    expect(find.text('Recent activity'), findsOneWidget);
  });

  testWidgets('#2: stats fail alone: a dash and the error, the receipts still show', (tester) async {
    await pumpHome(tester, _server(receipts, statsDown: true));
    expect(find.text('Could not load receipts'), findsOneWidget);
    expect(find.text('—'), findsOneWidget);
    expect(find.text('Recent activity'), findsOneWidget);
    expect(find.text('Carrefour'), findsWidgets);
  });

  testWidgets('a saved total from last month is never shown as this month (a dash)', (tester) async {
    final lastMonth = DateTime(now.year, now.month - 1);
    final stale = SpendingStats([
      PeriodStats(from: DateTime(lastMonth.year, lastMonth.month - 1), to: lastMonth, total: 50, count: 1, average: 50),
      PeriodStats(from: lastMonth, to: DateTime(now.year, now.month), total: 777, count: 4, average: 190),
    ]);
    await OfflineCache.saveStats(stale, generation: OfflineCache.generation);
    await pumpHome(tester, _server(receipts, statsDown: true));
    expect(find.text('777.00 JD'), findsNothing);
    expect(find.text('—'), findsOneWidget);
  });

  testWidgets('#9: the initials circle opens Profile and is a button', (tester) async {
    var opened = 0;
    await pumpHome(tester, _server(receipts), home: DashboardScreen(onOpenProfile: () => opened++));
    final circle = find.bySemanticsLabel('Profile');
    expect(circle, findsOneWidget);
    await tester.tap(find.text('ST'));
    expect(opened, 1);
    expect(tester.getSemantics(circle), isSemantics(isButton: true, label: 'Profile'));
  });

  testWidgets('#4: Home says "Lifetime points" and that they cannot be spent', (tester) async {
    await pumpHome(tester, _server(receipts));
    expect(find.text('LIFETIME POINTS'), findsOneWidget);
    expect(find.text("Can't be spent. See your store points"), findsOneWidget);
    expect(find.text('LOYALTY CARD'), findsNothing);
  });
}
