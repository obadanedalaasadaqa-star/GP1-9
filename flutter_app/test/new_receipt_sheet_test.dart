import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/budget_models.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/widgets/new_receipt_sheet.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/l10n_harness.dart' show localizedApp;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  // No font downloads in tests.
  GoogleFonts.config.allowRuntimeFetching = false;

  setUp(() => SharedPreferences.setMockInitialValues({}));

  Future<void> pumpSheet(WidgetTester tester, {VoidCallback? onViewArchive, VoidCallback? onDone, String lang = 'en',
      List<BudgetAlert> alerts = const []}) {
    final receipt = Receipt(
      id: 'r1',
      storeName: 'Carrefour',
      category: 'Supermarket',
      totalAmount: 12.5,
      items: const ['Milk x2', 'Bread', 'Eggs x12', 'Rice 2kg', 'Tea', 'Sugar'],
      date: DateTime(2026, 11, 8),
      pointsEarned: 12,
      storePoints: const StorePoints(earned: 12, spent: 0, refunded: 0, balance: 140),
    );
    return tester.pumpWidget(
      ChangeNotifierProvider(
        create: (_) => ThemeProvider(),
        // Like the app: the sheet itself scrolls, bottom-aligned in the route.
        child: localizedApp(Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: NewReceiptSheet(
              receipt: receipt,
              alerts: ValueNotifier(alerts),
              onViewArchive: onViewArchive ?? () {},
              onDone: onDone ?? () {},
            ),
          ),
        ), locale: Locale(lang)),
      ),
    );
  }

  testWidgets('shows the store, total, points and "and 2 more" for 6 items', (tester) async {
    await pumpSheet(tester);
    expect(find.text('Carrefour'), findsOneWidget);
    expect(find.text('Supermarket'), findsOneWidget);
    expect(find.text('12.50 JD'), findsOneWidget);
    expect(find.text('+12 pts'), findsOneWidget);
    expect(find.text('Milk x2'), findsOneWidget);
    expect(find.text('Rice 2kg'), findsOneWidget);
    expect(find.text('Tea'), findsNothing);
    expect(find.text('and 2 more'), findsOneWidget);
  });

  testWidgets('"View in Archive" and "Done" call their callbacks', (tester) async {
    var archive = 0, done = 0;
    await pumpSheet(tester, onViewArchive: () => archive++, onDone: () => done++);
    await tester.tap(find.text('View in Archive'));
    await tester.tap(find.text('Done'));
    expect(archive, 1);
    expect(done, 1);
  });

  testWidgets('shows the balance line', (tester) async {
    await pumpSheet(tester);
    expect(find.text('Balance now: 140'), findsOneWidget);
  });

  const alert = BudgetAlert(receiptId: 'r1', category: 'Supermarket', level: 80, percent: 85,
      spent: 85, limit: 100, remaining: 15, overBy: 0, monthLabel: 'November 2026');
  for (final lang in ['en', 'ar']) {
    testWidgets('320x568 ($lang), with a budget alert: no overflow, and Done can be scrolled to', (tester) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await pumpSheet(tester, lang: lang, alerts: [alert]);
      await tester.scrollUntilVisible(find.byType(TextButton), 100, scrollable: find.byType(Scrollable).first);
      expect(tester.takeException(), isNull);
    });
  }
}
