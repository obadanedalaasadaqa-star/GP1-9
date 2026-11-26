// T-A1 (Phase 14): the app language follows the phone, is saved, survives a
// restart and a sign-out (F4), and a failed server sync is silent.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/design.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/core/offline_cache.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  late List<Locale> Function() realPhone;
  setUp(() {
    realPhone = LocaleProvider.phoneLocales;
    SharedPreferences.setMockInitialValues({});
  });
  tearDown(() => LocaleProvider.phoneLocales = realPhone);

  Future<LocaleProvider> fresh() async {
    final p = LocaleProvider();
    await Future<void>.delayed(Duration.zero);
    await Future<void>.delayed(Duration.zero);
    return p;
  }

  test('no saved key: an Arabic phone gives ar, others en', () async {
    LocaleProvider.phoneLocales = () => const [Locale('ar', 'JO'), Locale('en')];
    expect((await fresh()).code, 'ar');
    LocaleProvider.phoneLocales = () => const [Locale('en', 'US')];
    expect((await fresh()).code, 'en');
    LocaleProvider.phoneLocales = () => const [Locale('fr', 'FR'), Locale('ar')];
    expect((await fresh()).code, 'en');
  });

  test('setLanguage saves nexus_locale, notifies, and a new provider reads it (restart)', () async {
    LocaleProvider.phoneLocales = () => const [Locale('en', 'US')];
    final p = await fresh();
    var notified = 0;
    p.addListener(() => notified++);
    await p.setLanguage('ar', sync: false);
    expect(notified, 1);
    expect(LocaleProvider.currentCode, 'ar');
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(LocaleProvider.prefsKey), 'ar');
    expect((await fresh()).code, 'ar');
  });

  test('F4: signing out (OfflineCache.clear) keeps the language', () async {
    final p = await fresh();
    await p.setLanguage('ar', sync: false);
    await OfflineCache.clear();
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(LocaleProvider.prefsKey), 'ar');
  });

  test('F4: a failing server sync neither throws nor logs', () async {
    final logs = <String?>[];
    final realPrint = debugPrint;
    debugPrint = (m, {wrapWidth}) => logs.add(m);
    addTearDown(() => debugPrint = realPrint);
    LocaleProvider.syncToServer = (_) async => throw Exception('offline token=secret');
    final p = await fresh();
    await p.setLanguage('ar');
    expect(p.code, 'ar');
    expect(logs, isEmpty);
  });

  test('ready completes after the saved choice is read (code review #7)', () async {
    LocaleProvider.phoneLocales = () => const [Locale('en', 'US')];
    SharedPreferences.setMockInitialValues({LocaleProvider.prefsKey: 'ar'});
    final p = LocaleProvider();
    expect(LocaleProvider.currentCode, 'en'); // the phone, until the read lands
    await LocaleProvider.ready;
    expect(p.code, 'ar');
    expect(LocaleProvider.currentCode, 'ar');
  });

  test('only en and ar are accepted', () async {
    final p = await fresh();
    await p.setLanguage('fr', sync: false);
    expect(p.code, isNot('fr'));
    expect(LocaleProvider.normalize(' AR '), 'ar');
    expect(LocaleProvider.normalize('ar-JO'), isNull);
  });

  testWidgets('order safety, part 1: a test that sets ar', (tester) async {
    LocaleProvider.currentCode = 'ar';
    expect(NxType.body(14).letterSpacing, 0);
  });

  testWidgets('order safety, part 2: the next test reads the English style', (tester) async {
    expect(LocaleProvider.currentCode, 'en');
    expect(NxType.body(14).fontFamilyFallback ?? const [], isNot(contains(NxType.arabicText)));
  });
}
