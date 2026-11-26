import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/l10n/app_localizations.dart';
import 'package:nexus_app/main.dart';

/// A MaterialApp in [locale] with the app's delegates (Phase 14). Sets the
/// static [LocaleProvider.currentCode] (read by NxType and AppStrings) for the
/// test and restores 'en' afterwards, so an Arabic test never leaks into the
/// next one.
Widget localizedApp(Widget child, {Locale locale = const Locale('en'),
    ThemeMode themeMode = ThemeMode.light}) {
  LocaleProvider.currentCode = locale.languageCode;
  LocaleProvider.useWesternDigits();
  addTearDown(() => LocaleProvider.currentCode = 'en');
  return MaterialApp(
    locale: locale,
    themeMode: themeMode,
    theme: ThemeData.light(),
    darkTheme: ThemeData.dark(),
    supportedLocales: NexusApp.supportedLocales,
    localizationsDelegates: const [
      AppLocalizations.delegate,
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    home: child,
  );
}

/// The Arabic strings, for expectations.
AppLocalizations get arStrings => lookupAppLocalizations(const Locale('ar'));

/// The English strings, for expectations.
AppLocalizations get enStrings => lookupAppLocalizations(const Locale('en'));

bool _fontsLoaded = false;

/// Real font metrics for layout tests (Phase 14, T-A4). The default test font
/// draws every glyph as a 1 em square, far wider than the real fonts. The
/// bundled Arabic fonts are loaded under their own names, and IBM Plex Sans
/// Arabic (which has Latin glyphs too) stands in for the Latin families that
/// google_fonts fetches at run time (not available offline). Widths are
/// therefore close to, not equal to, the iPhone's.
Future<void> loadTestFonts() async {
  if (_fontsLoaded) return;
  _fontsLoaded = true;
  Future<void> load(String family, List<String> files) async {
    final loader = FontLoader(family);
    for (final f in files) {
      loader.addFont(rootBundle.load(f));
    }
    await loader.load();
  }
  const plex = [
    'assets/fonts/ibm_plex_sans_arabic/IBMPlexSansArabic-Regular.ttf',
    'assets/fonts/ibm_plex_sans_arabic/IBMPlexSansArabic-Medium.ttf',
    'assets/fonts/ibm_plex_sans_arabic/IBMPlexSansArabic-SemiBold.ttf',
    'assets/fonts/ibm_plex_sans_arabic/IBMPlexSansArabic-Bold.ttf',
  ];
  await load('IBMPlexSansArabic', plex);
  await load('NotoKufiArabic', const [
    'assets/fonts/noto_kufi_arabic/NotoKufiArabic-Bold.ttf',
    'assets/fonts/noto_kufi_arabic/NotoKufiArabic-ExtraBold.ttf',
  ]);
  for (final latin in ['InstrumentSans', 'BricolageGrotesque', 'DMMono']) {
    await load(latin, plex);
  }
}
