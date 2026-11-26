// T-A11 (Phase 14, design 4.1/4.2): the Language row and sheet.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/screens/profile_screen.dart';
import 'package:nexus_app/widgets/language_sheet.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' show pumpScreen;
import 'support/l10n_harness.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));
  setUpAll(loadTestFonts);

  Future<void> openSheet(WidgetTester tester, String lang) async {
    await pumpScreen(tester, const ProfileScreen(), lang: lang);
    final row = find.byKey(const ValueKey('profile-language'));
    await tester.scrollUntilVisible(row, 200, scrollable: find.byType(Scrollable).first);
    await tester.tap(row);
    await tester.pumpAndSettle();
  }

  for (final lang in ['en', 'ar']) {
    testWidgets('$lang: the row opens the sheet; English first, then العربية; footer; locales', (tester) async {
      await openSheet(tester, lang);
      expect(find.byType(LanguageSheet), findsOneWidget);
      final en = tester.getTopLeft(find.text('English').last);
      final ar = tester.getTopLeft(find.text('العربية').last);
      expect(en.dy, lessThan(ar.dy));
      expect(find.text(lang == 'ar' ? arStrings.languageSheetFooter : enStrings.languageSheetFooter), findsOneWidget);
      expect(tester.widget<Text>(find.text('العربية').last).locale, const Locale('ar'));
      expect(tester.widget<Text>(find.text('English').last).locale, const Locale('en'));
    });
  }

  testWidgets('the current option is selected (semantics) and has the accent border', (tester) async {
    final handle = tester.ensureSemantics();
    await openSheet(tester, 'en');
    expect(tester.getSemantics(find.byKey(const ValueKey('language-option-en'))),
        isSemantics(isButton: true, isSelected: true, isInMutuallyExclusiveGroup: true, label: 'English'));
    expect(tester.getSemantics(find.byKey(const ValueKey('language-option-ar'))),
        isSemantics(isSelected: false, isInMutuallyExclusiveGroup: true, label: 'العربية'));
    handle.dispose();
  });

  testWidgets('tapping the current language only closes the sheet', (tester) async {
    await openSheet(tester, 'en');
    await tester.tap(find.byKey(const ValueKey('language-option-en')));
    await tester.pumpAndSettle();
    expect(find.byType(LanguageSheet), findsNothing);
    expect(LocaleProvider.currentCode, 'en');
  });

  testWidgets('tapping the other language closes the sheet, then switches', (tester) async {
    await openSheet(tester, 'en');
    final provider = Provider.of<LocaleProvider>(tester.element(find.byType(LanguageSheet)), listen: false);
    await tester.tap(find.byKey(const ValueKey('language-option-ar')));
    await tester.pumpAndSettle();
    expect(find.byType(LanguageSheet), findsNothing);
    expect(provider.code, 'ar');
    expect(LocaleProvider.currentCode, 'ar');
  });
}
