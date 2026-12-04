// Phase 19: a refunded receipt shows the net amount, the tag, and the refund lines.
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/screens/archive_screen.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'dart:convert';

import 'arabic_screens_test.dart' as harness show pumpScreen, run;
import 'arabic_screens_test.dart' show handler, fakeServer, receiptJson;
import 'own_receipt_detail_test.dart' show openDetail;
import 'support/l10n_harness.dart' show enStrings, loadTestFonts;

Map<String, dynamic> refundedJson(String id, double total, double refunded) =>
    {...receiptJson(id, 'Carrefour', 'Supermarket', total, items: ['Milk x2'], at: DateTime.now()), 'refundedAmount': refunded};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUpAll(loadTestFonts);
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));

  test('model: spent, refunded, fullyRefunded; old payloads default to 0 and it round-trips', () {
    final plain = Receipt.fromJson(receiptJson('a', 'X', 'Food', 10));
    expect(plain.refundedAmount, 0);
    expect(plain.spent, 10);
    expect(plain.refunded, isFalse);
    final part = Receipt.fromJson(refundedJson('b', 12.5, 4));
    expect([part.spent, part.refunded, part.fullyRefunded], [8.5, true, false]);
    expect(Receipt.fromJson(refundedJson('c', 3, 3)).fullyRefunded, isTrue);
    expect(Receipt.fromJson(part.toJson()).refundedAmount, 4);
    expect(Receipt.totalsByCategory([plain, part])['Supermarket'], 8.5);
  });

  testWidgets('Archive row: net amount and the Partly refunded tag', (tester) async {
    await harness.pumpScreen(tester, const ArchiveScreen(), lang: 'en', settle: false);
    handler = (req) async => req.url.path.endsWith('/user/receipts')
        ? http.Response(jsonEncode([refundedJson('r', 12.5, 4)]), 200)
        : fakeServer(req);
    await harness.run(() async {
      await tester.tap(find.byTooltip(enStrings.refresh));
      await tester.pumpAndSettle();
    });
    expect(find.byKey(const ValueKey('refund-tag')), findsOneWidget);
    expect(find.text(enStrings.receiptPartlyRefunded), findsOneWidget);
    expect(find.textContaining('8.50'), findsWidgets);
    expect(find.textContaining('12.50'), findsNothing);
  });

  testWidgets('detail: refunded line and You paid under the total', (tester) async {
    await openDetail(tester, Receipt.fromJson(refundedJson('d', 12.5, 4)));
    expect(find.text(enStrings.receiptYouPaid), findsOneWidget);
    expect(find.textContaining('-4.00'), findsOneWidget);
    expect(find.byKey(const ValueKey('receipt-spent')), findsOneWidget);
    expect(find.text('12.50 JD'), findsOneWidget); // the total stays what was paid
  });
}
