// Extra 1: the Archive search (#8), and the widths of the new controls at 320 in English and Arabic.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:nexus_app/core/api_client.dart';
import 'package:nexus_app/core/design.dart';
import 'package:nexus_app/screens/archive_screen.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/user_model.dart';
import 'package:provider/provider.dart';
import 'package:nexus_app/screens/profile_screen.dart';

import 'package:shared_preferences/shared_preferences.dart';
import 'arabic_screens_test.dart' as harness show pumpScreen, receiptJson, fakeServer, run;
import 'support/auth_fixtures.dart' show userJson;
import 'support/l10n_harness.dart' show loadTestFonts, enStrings, arStrings;

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));
  setUpAll(loadTestFonts);

  final now = DateTime.now();
  List<Map<String, dynamic>> older(int n) => [
        for (var i = 0; i < n; i++)
          harness.receiptJson('o$i', 'Old Shop $i', 'Food', 2.0, at: DateTime(now.year, now.month - 3, 5)),
      ];

  Future<void> openArchive(WidgetTester tester, List<Map<String, dynamic>> all, {String lang = 'en'}) =>
      harness.pumpScreen(tester, const ArchiveScreen(), lang: lang, server: (req) async {
        if (!req.url.path.endsWith('/user/receipts')) return harness.fakeServer(req);
        final from = DateTime.tryParse(req.url.queryParameters['from'] ?? '');
        final to = DateTime.tryParse(req.url.queryParameters['to'] ?? '');
        final rows = all.where((r) {
          final at = DateTime.parse(r['createdAt'] as String);
          return (from == null || !at.isBefore(from)) && (to == null || at.isBefore(to));
        }).toList();
        return http.Response(jsonEncode(rows), 200);
      });

  Future<void> tapKey(WidgetTester tester, String key) async {
    await harness.run(() async {
      await tester.tap(find.byKey(ValueKey(key)));
      await tester.pumpAndSettle();
    });
  }

  Future<void> typeSearch(WidgetTester tester, String text) async {
    await harness.run(() async {
      await tester.enterText(find.byType(TextField), text);
      await tester.pumpAndSettle();
    });
  }

  group('#8 Archive search', () {
    testWidgets('finds a receipt from an earlier month; closing brings back the month', (tester) async {
      await openArchive(tester, [harness.receiptJson('n1', 'Fresh Mart', 'Food', 4), ...older(1)]);
      expect(find.text('Fresh Mart'), findsOneWidget);
      expect(find.text('Old Shop 0'), findsNothing);
      final month = tester.widget<Text>(find.byKey(const ValueKey('archive-period-label'))).data;

      await tapKey(tester, 'archive-search-toggle');
      await typeSearch(tester, 'old shop');
      expect(find.text('Old Shop 0'), findsOneWidget);
      expect(find.text('Fresh Mart'), findsNothing);
      expect(find.text('Where it went'.toUpperCase()), findsNothing);

      await typeSearch(tester, 'zzz');
      expect(find.text('No receipts match'), findsOneWidget);

      await tapKey(tester, 'archive-search-toggle');
      expect(find.text('Fresh Mart'), findsOneWidget);
      expect(find.text('Old Shop 0'), findsNothing);
      expect(tester.widget<Text>(find.byKey(const ValueKey('archive-period-label'))).data, month);
    });

    testWidgets('a full 500 rows show the limit note; 499 do not', (tester) async {
      await openArchive(tester, older(kMaxRangedReceipts));
      await tapKey(tester, 'archive-search-toggle');
      expect(find.text('Searching your newest 500 receipts.'), findsOneWidget);

      await tester.pumpWidget(const SizedBox());
      await openArchive(tester, older(kMaxRangedReceipts - 1));
      await tapKey(tester, 'archive-search-toggle');
      expect(find.text('Searching your newest 500 receipts.'), findsNothing);
    });

    testWidgets('a remembered filter with no rows left falls back to All', (tester) async {
      final rows = [harness.receiptJson('n1', 'Fresh Mart', 'Supermarket', 4), harness.receiptJson('n2', 'KFC', 'Food', 3), ...older(1)];
      await openArchive(tester, rows);
      await harness.run(() async {
        await tester.tap(find.widgetWithText(NxChip, 'Food'));
        await tester.pumpAndSettle();
      });
      expect(find.text('Fresh Mart'), findsNothing);
      await tapKey(tester, 'archive-search-toggle'); // opening resets the filter
      await typeSearch(tester, 'fresh');
      expect(find.text('Fresh Mart'), findsOneWidget);
    });
  });

  group('the new controls fit at 320 wide', () {
    for (final lang in ['en', 'ar']) {
      testWidgets('Archive header, closed and open ($lang)', (tester) async {
        await harness.pumpScreen(tester, const ArchiveScreen(), lang: lang, size: const Size(320, 640));
        expect(tester.takeException(), isNull);
        await tapKey(tester, 'archive-search-toggle');
        expect(tester.takeException(), isNull);
      });

      testWidgets('Profile: the "Email status" row with an unverified email ($lang)', (tester) async {
        for (final w in [320.0, 375.0]) {
          await harness.pumpScreen(tester, const ProfileScreen(), lang: lang, size: Size(w, 640));
          tester.element(find.byType(ProfileScreen)).read<AuthProvider>().updateUser(User.fromJson(userJson(verified: false)));
          await tester.pumpAndSettle();
          expect(find.text((lang == 'en' ? enStrings : arStrings).notVerifiedVerify), findsOneWidget);
          expect(tester.takeException(), isNull, reason: 'width $w');
        }
      });

      testWidgets('Profile: member card and the three theme chips ($lang)', (tester) async {
        await harness.pumpScreen(tester, const ProfileScreen(), lang: lang, size: const Size(320, 640));
        for (final k in ['theme-light', 'theme-dark', 'theme-system']) {
          await tester.scrollUntilVisible(find.byKey(ValueKey(k)), 200, scrollable: find.byType(Scrollable).first);
          expect(tester.getSize(find.byKey(ValueKey(k))).height, greaterThanOrEqualTo(44));
        }
        expect(tester.takeException(), isNull);
      });
    }
  });
}
