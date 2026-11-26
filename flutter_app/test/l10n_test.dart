// T-A8 (Phase 14, F2/F3): bidi isolation strips controls first; Arabic-Indic
// digits map to 0-9.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/l10n.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/widgets/new_receipt_sheet.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' show pumpScreen;

final _controls = RegExp('[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]');

void main() {
  test('isolateAuto: exactly one FSI, one PDI and no other bidi control', () {
    final s = isolateAuto('A\u2069\u202Eevil');
    expect('\u2068'.allMatches(s).length, 1);
    expect('\u2069'.allMatches(s).length, 1);
    expect(s, '\u2068Aevil\u2069');
    final inner = s.substring(1, s.length - 1);
    expect(_controls.hasMatch(inner), isFalse);
  });

  test('isolateLtr: exactly one LRI, one PDI and no other bidi control', () {
    final s = isolateLtr('+12\u202E');
    expect(s, '\u2066+12\u2069');
  });

  test('stripBidi removes the listed controls and nothing else', () {
    expect(stripBidi('a\u061Cb\u200Ec\u200Fd\u202Ae\u202Ef\u2066g\u2069h'), 'abcdefgh');
    expect(stripBidi('نوفمبر Carrefour 12.50'), 'نوفمبر Carrefour 12.50');
  });

  // F2 widget half (security review finding 2): a hostile store name can't
  // reorder the amount on the live receipt sheet in Arabic.
  testWidgets('F2: NewReceiptSheet in ar with store name "A\u2069\u202Eevil" keeps the amount intact', (tester) async {
    GoogleFonts.config.allowRuntimeFetching = false;
    SharedPreferences.setMockInitialValues({'nexus_token': 't'});
    final hostile = Receipt(
      id: 'f2', storeName: 'A\u2069\u202Eevil', category: 'Food', totalAmount: 52.4,
      items: const ['Tea'], date: DateTime(2026, 11, 20, 10, 0), pointsEarned: 52);
    await pumpScreen(tester, Scaffold(body: SingleChildScrollView(child: NewReceiptSheet(
        receipt: hostile, pointsEarned: 52, onViewArchive: () {}, onDone: () {}))));
    // The name is isolated with its own controls stripped.
    expect(find.text('\u2068Aevil\u2069'), findsOneWidget);
    // The amount is its own Text, exactly «52.40 د.أ» (no-break space), with
    // no bidi control in it.
    final total = tester.widget<Text>(find.byKey(const ValueKey('new-receipt-total'))).data!;
    expect(total, '52.40\u00A0د.أ');
    // No override (U+202E) reaches any painted text.
    for (final t in tester.widgetList<RichText>(find.byType(RichText))) {
      expect(t.text.toPlainText().contains('\u202E'), isFalse);
    }
  });

  test('asciiDigits', () {
    expect(asciiDigits('١٢٣٤٥٦'), '123456');
    expect(asciiDigits('۱۲۳'), '123');
    expect(asciiDigits('١٢٫٥'), '12.5');
    expect(asciiDigits('abc 42'), 'abc 42');
  });

  test('splitAround keeps the sentence in one string', () {
    final (a, b) = splitAround((m) => 'If an account uses $m, we sent it a code.');
    expect(a, 'If an account uses ');
    expect(b, ', we sent it a code.');
  });
}
