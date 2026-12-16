// Extra 1, item 3: the four tabs keep their state in the real shell (main.dart _MainShell), plus
// S123 (a different account always gets a new shell), S124 (a hidden Home asks for no AI insight)
// and the budget / language follow-ups.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexus_app/core/ai_chat_session.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/core/offline_cache.dart';
import 'package:nexus_app/core/realtime_service.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/core/user_model.dart';
import 'package:nexus_app/main.dart' show buildNexusRoot;
import 'package:nexus_app/screens/archive_screen.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:nexus_app/widgets/bottom_nav.dart';
import 'package:nexus_app/core/design.dart' show NxChip;
import 'package:provider/provider.dart';

import 'realtime_service_test.dart' show FakeSocket;
import 'support/auth_fixtures.dart';
import 'support/budget_fixtures.dart';
import 'support/face_id_support.dart';
import 'trends_screen_test.dart' show statsJson;

/// Test fonts draw every letter as a full square, so rows overflow by a few pixels: ignored here.
void testShell(String name, Future<void> Function(WidgetTester tester) body) {
  testWidgets(name, (tester) async {
    final original = FlutterError.onError;
    FlutterError.onError = (details) {
      if (details.exceptionAsString().contains('overflowed')) return;
      original?.call(details);
    };
    try {
      await body(tester);
    } finally {
      FlutterError.onError = original;
    }
  });
}

Map<String, dynamic> receiptJson(String id, String store, String category, double total, {DateTime? at}) => {
      'id': id, 'storeName': store, 'category': category, 'totalAmount': total, 'items': ['x'],
      'pointsEarned': 1, 'createdAt': (at ?? DateTime.now()).toUtc().toIso8601String(),
    };

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;

  late List<FakeSocket> sockets;
  late List<http.Request> requests;
  late List<Map<String, dynamic>> rows;
  late AuthProvider auth;
  late LocaleProvider locale;
  Completer<http.Response>? holdReceipts;

  int count(bool Function(http.Request r) test) => requests.where(test).length;
  bool isInsight(http.Request r) => r.url.path.endsWith('/ai/insight');
  bool isRanged(http.Request r) => r.url.path.endsWith('/user/receipts') && r.url.queryParameters.containsKey('from');
  bool isBudgets(http.Request r) => r.url.path.endsWith('/budgets');

  setUp(() {
    sockets = [];
    requests = [];
    holdReceipts = null;
    rows = [
      receiptJson('r1', 'Carrefour', 'Supermarket', 12.5),
      receiptJson('r2', 'KFC', 'Food', 7.5),
      for (var i = 0; i < 25; i++) receiptJson('f$i', 'Filler $i', 'Pharmacy', 1.0 + i),
    ];
    RealtimeService.debugSocketFactory = (url, token) {
      final s = FakeSocket(url, token);
      sockets.add(s);
      return s;
    };
  });
  tearDown(() => RealtimeService.debugSocketFactory = null);

  Future<http.Response> handler(http.Request req) async {
    requests.add(req);
    final p = req.url.path;
    if (p.endsWith('/user/me')) return http.Response(jsonEncode(userJson()), 200);
    if (p.endsWith('/user/receipts')) {
      final hold = holdReceipts;
      if (hold != null) return hold.future;
      return http.Response(jsonEncode(rows), 200);
    }
    if (p.endsWith('/user/stats')) {
      final bounds = req.url.queryParameters['bounds']!.split(',').map(DateTime.parse).toList();
      return http.Response(jsonEncode(statsJson(bounds)), 200);
    }
    if (p.endsWith('/budgets')) return http.Response(jsonEncode(budgetListJson()), 200);
    if (p.endsWith('/ai/insight')) {
      return http.Response('{"status":"not_enough_data","receiptCount":0,"minReceipts":3}', 200);
    }
    if (p.endsWith('/user/loyalty/requests')) return http.Response('{"requests":[]}', 200);
    return http.Response(jsonEncode({'message': 'ok'}), 200);
  }

  Future<T> run<T>(Future<T> Function() body) => http.runWithClient(body, () => MockClient(handler));

  Future<void> frames(WidgetTester tester, [int n = 10]) => run(() async {
        for (var i = 0; i < n; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
      });

  Future<void> openApp(WidgetTester tester) async {
    tester.view.physicalSize = const Size(440, 956);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    seedPlain();
    await run(() async {
      auth = AuthProvider();
      locale = LocaleProvider(initialCode: 'en');
      await tester.pumpWidget(buildNexusRoot(auth: auth, theme: ThemeProvider(), locale: locale));
      await tester.pump(const Duration(seconds: 4)); // the splash
    });
    await frames(tester, 20);
    expect(auth.isLoggedIn, isTrue);
  }

  Future<void> tapTab(WidgetTester tester, String label) async {
    await run(() async {
      await tester.tap(find.descendant(of: find.byType(NexusBottomNav), matching: find.text(label)));
    });
    await frames(tester);
  }

  Future<void> tapText(WidgetTester tester, String text) async {
    await run(() async => tester.tap(find.text(text).first));
    await frames(tester);
  }

  Future<void> tapChip(WidgetTester tester, String label) async {
    await run(() async => tester.tap(find.widgetWithText(NxChip, label)));
    await frames(tester);
  }

  double archiveOffset(WidgetTester tester) => tester
      .state<ScrollableState>(find.descendant(of: find.byType(ArchiveScreen), matching: find.byType(Scrollable)).first)
      .position
      .pixels;

  Map<String, dynamic> eventFor(Map<String, dynamic> receipt) =>
      {'receipt': receipt, 'pointsEarned': 1, 'loyaltyPoints': 5};

  group('#3 tabs keep their state', () {
    testShell('Archive keeps its period and filter after a visit to another tab', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Archive');
      final label = find.byKey(const ValueKey('archive-period-label'));
      await run(() async => tester.tap(find.byIcon(Icons.chevron_left_rounded).first));
      await frames(tester);
      final period = tester.widget<Text>(label).data;
      await tapChip(tester, 'Food');
      expect(find.text('Carrefour'), findsNothing);
      await tapTab(tester, 'Trends');
      await tapTab(tester, 'Archive');
      expect(tester.widget<Text>(label).data, period);
      expect(find.text('Carrefour'), findsNothing); // the filter stayed too
    });

    testShell('a status bar tap on Home leaves the Archive\'s scroll alone (iOS)', (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      await openApp(tester);
      tester.view.padding = const FakeViewPadding(top: 47); // the status bar area the Scaffold listens on
      tester.view.viewPadding = const FakeViewPadding(top: 47);
      addTearDown(tester.view.resetPadding);
      addTearDown(tester.view.resetViewPadding);
      await tapTab(tester, 'Archive');
      await run(() async => tester.drag(find.byType(CustomScrollView).first, const Offset(0, -500)));
      await frames(tester);
      final offset = archiveOffset(tester);
      expect(offset, greaterThan(0));
      await tapTab(tester, 'Home');
      await run(() async => tester.drag(find.byType(Scrollable).first, const Offset(0, -300)));
      await frames(tester);
      final home = tester.state<ScrollableState>(find.byType(Scrollable).first).position;
      expect(home.pixels, greaterThan(0));
      // What iOS sends for a status bar tap.
      await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
          'flutter/status_bar', const JSONMethodCodec().encodeMethodCall(const MethodCall('handleScrollToTop')), (_) {});
      await frames(tester, 30);
      expect(home.pixels, 0);
      await tapTab(tester, 'Archive');
      expect(archiveOffset(tester), offset);
      debugDefaultTargetPlatformOverride = null; // the framework checks this before tear-downs
    });

    testShell('Home rows show the store\'s points earned, never the receipt\'s own points figure', (tester) async {
      rows.insert(0, {
        ...receiptJson('p1', 'Points Shop', 'Food', 3), 'pointsEarned': 999,
        'storePoints': {'earned': 7, 'spent': 0, 'refunded': 0, 'balance': 20},
      });
      await openApp(tester);
      expect(find.textContaining('+7 pts'), findsOneWidget);
      expect(find.textContaining('999'), findsNothing);
      expect(find.textContaining('+1 pts'), findsNothing); // the other rows have no storePoints
    });

    testShell('Archive keeps its scroll position after a visit to another tab', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Archive');
      await run(() async => tester.drag(find.byType(CustomScrollView).first, const Offset(0, -500)));
      await frames(tester);
      final offset = archiveOffset(tester);
      expect(offset, greaterThan(0));
      await tapTab(tester, 'Trends');
      await tapTab(tester, 'Archive');
      expect(archiveOffset(tester), offset);
    });

    testShell('a tab that was never opened sends no request', (tester) async {
      await openApp(tester);
      expect(count(isRanged), 0); // Archive
      final homeBudgets = count(isBudgets); // Home reads budgets for its own section; Trends adds its own
      await tapTab(tester, 'Trends');
      expect(count(isBudgets), greaterThan(homeBudgets));
    });

    testShell('a live receipt and a refund reload a hidden Archive', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Archive');
      await tapTab(tester, 'Trends');
      final before = count(isRanged);
      rows.insert(0, receiptJson('n1', 'Fresh Mart', 'Supermarket', 4));
      await run(() async => sockets.last.fire('receipt:new', eventFor(rows.first)));
      await frames(tester);
      expect(count(isRanged), greaterThan(before));
      await tapText(tester, 'Done'); // the "New receipt" sheet
      final afterNew = count(isRanged);
      await run(() async => sockets.last.fire('receipt:refunded', {'receiptId': 'n1', 'refundedAmount': 1}));
      await frames(tester);
      expect(count(isRanged), greaterThan(afterNew));
      await tapTab(tester, 'Archive');
      expect(find.text('Fresh Mart'), findsOneWidget);
    });

    testShell('"View in archive" opens this month with no filter', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Archive');
      await tapChip(tester, 'Food');
      expect(find.text('Carrefour'), findsNothing);
      await tapTab(tester, 'Home');
      rows.insert(0, receiptJson('n1', 'Fresh Mart', 'Supermarket', 4));
      await run(() async => sockets.last.fire('receipt:new', eventFor(rows.first)));
      await frames(tester);
      await tapText(tester, 'View in Archive');
      expect(find.text('Fresh Mart'), findsOneWidget); // the filter is gone
      expect(find.text('Carrefour'), findsOneWidget);
    });

    testShell('"All receipts" on Home opens a fresh Archive too', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Archive');
      await tapChip(tester, 'Food');
      await tapTab(tester, 'Home');
      await tapText(tester, 'All receipts');
      expect(find.text('Carrefour'), findsOneWidget);
    });

    testShell('the initials circle opens Profile', (tester) async {
      await openApp(tester);
      await run(() async => tester.tap(find.text('SA')));
      await frames(tester);
      expect(find.text('ACCOUNT'), findsWidgets); // Profile's account card
    });

    testShell('budgets edited from Profile reload Trends; bumpRefresh after dispose does not throw', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Trends');
      final before = count(isBudgets);
      await tapTab(tester, 'Profile');
      await run(() async {
        await tester.scrollUntilVisible(find.byKey(const ValueKey('profile-budgets')), 200,
            scrollable: find.byType(Scrollable).first);
        await tester.tap(find.byKey(const ValueKey('profile-budgets')));
      });
      await frames(tester);
      tester.state<NavigatorState>(find.byType(Navigator).first).pop();
      await frames(tester);
      await tapTab(tester, 'Trends');
      expect(count(isBudgets), greaterThan(before + 1)); // the Budgets screen's own load, and Trends' reload

      final service = RealtimeService();
      service.dispose();
      service.bumpRefresh(); // a screen can close while the session ends
    });
  });

  group('S124 a hidden Home asks for no AI insight', () {
    testShell('three live receipts while Trends shows: none; opening Home: exactly one; again: none', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Trends');
      final base = count(isInsight);
      for (var i = 0; i < 3; i++) {
        rows.insert(0, receiptJson('n$i', 'Shop $i', 'Food', 3));
        await run(() async => sockets.last.fire('receipt:new', eventFor(rows.first)));
        await frames(tester);
        await tapText(tester, 'Done');
      }
      expect(count(isInsight), base);
      await tapTab(tester, 'Home');
      expect(count(isInsight), base + 1);
      await tapTab(tester, 'Trends');
      await tapTab(tester, 'Home');
      expect(count(isInsight), base + 1);
    });

    testShell('a language switch reloads Home\'s insight once, when Home is shown', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Trends');
      final base = count(isInsight);
      await run(() async => locale.setLanguage('ar', sync: false));
      await frames(tester);
      expect(count(isInsight), base);
      await tapTab(tester, 'الرئيسية'); // Home, in Arabic
      expect(count(isInsight), base + 1);
    });

    testShell('a receipt opened from Home, a tick, then back: exactly one insight request', (tester) async {
      await openApp(tester);
      final base = count(isInsight);
      await tapText(tester, 'Carrefour');
      await frames(tester, 30); // the push transition ends, Home's tickers go off
      expect(find.byType(ReceiptDetailScreen), findsOneWidget);
      await run(() async => sockets.last.fire('receipt:refunded', {'receiptId': 'r1', 'refundedAmount': 1}));
      await frames(tester);
      expect(count(isInsight), base); // Home's tickers are off while the receipt is on top
      tester.state<NavigatorState>(find.byType(Navigator).first).pop();
      await frames(tester);
      expect(count(isInsight), base + 1);
    });
  });

  group('S123 a different account always gets a new shell', () {
    testShell('completeLogin as another user (no sign-out): Home, a fresh Archive, new chat, old socket gone, late reply dropped', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Archive');
      await tapChip(tester, 'Food');
      expect(find.text('Carrefour'), findsNothing);
      final chat = tester.element(find.byType(NexusBottomNav)).read<AiChatSession>();
      final oldSocket = sockets.last;

      // A reply for the first account is still on its way when the account changes.
      holdReceipts = Completer<http.Response>();
      await run(() async => sockets.last.fire('receipt:refunded', {'receiptId': 'r1', 'refundedAmount': 1}));
      await frames(tester, 2);
      final late = holdReceipts!;
      holdReceipts = null;
      await run(() async {
        await auth.completeLogin('token-b', User.fromJson(userJson(id: 'u2', email: 'b@nexus.test')));
        await tester.pump();
      });
      late.complete(http.Response(jsonEncode([receiptJson('secret', 'Account A Secret Store', 'Food', 99)]), 200));
      await frames(tester, 20);

      expect(chat.isDisposed, isTrue);
      expect(tester.element(find.byType(NexusBottomNav)).read<AiChatSession>(), isNot(same(chat)));
      expect(oldSocket.disposed, isTrue);
      expect(find.text('Account A Secret Store'), findsNothing);
      expect((await OfflineCache.loadReceipts())?.map((r) => r.storeName) ?? const <String>[],
          isNot(contains('Account A Secret Store')));
      // The shell is new: Home first, and a fresh Archive (no filter).
      await tapTab(tester, 'Archive');
      expect(find.text('Carrefour'), findsOneWidget);
      // An event on A's old socket changes nothing.
      final before = requests.length;
      oldSocket.fire('receipt:refunded', {'receiptId': 'r1', 'refundedAmount': 1});
      await frames(tester);
      expect(requests.length, before);
    });

    testShell('a new token for the same user keeps the tabs', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Archive');
      await tapChip(tester, 'Food');
      await run(() async {
        await auth.completeLogin('token-a2', User.fromJson(userJson()));
        await tester.pump();
      });
      await frames(tester);
      expect(find.text('Carrefour'), findsNothing); // still filtered, still on Archive
    });

    testShell('sign out and sign in as someone else: Home and a fresh Archive', (tester) async {
      await openApp(tester);
      await tapTab(tester, 'Archive');
      await tapChip(tester, 'Food');
      await run(() async {
        await auth.logout();
        await tester.pump();
      });
      await frames(tester);
      expect(find.byType(NexusBottomNav), findsNothing);
      await run(() async {
        await auth.completeLogin('token-b', User.fromJson(userJson(id: 'u2', email: 'b@nexus.test')));
        await tester.pump();
      });
      await frames(tester, 20);
      await tapTab(tester, 'Archive');
      expect(find.text('Carrefour'), findsOneWidget);
    });
  });
}
