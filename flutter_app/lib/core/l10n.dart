import 'package:flutter/widgets.dart';

import '../l10n/app_localizations.dart';
import 'locale_provider.dart';

export '../l10n/app_localizations.dart' show AppLocalizations;

extension L10nContext on BuildContext {
  /// The strings for this context's language. Falls back to the app's
  /// current language when no `Localizations` is above (bare test widgets).
  AppLocalizations get l10n =>
      Localizations.of<AppLocalizations>(this, AppLocalizations) ??
      AppStrings.current;

  /// Arabic is on (from the locale, not `Directionality`: charts sit in
  /// LTR islands but still need Arabic labels and widths).
  bool get isArabic => l10n.localeName == 'ar';

  /// Store-sent or user-typed text (store names, items, names) isolated in
  /// its own direction in Arabic (F2); English is unchanged.
  String asSent(String s) => isArabic ? isolateAuto(s) : s;

  /// Emails, ids and signed numbers as a left-to-right island in Arabic;
  /// English is unchanged.
  String ltr(String s) => isArabic ? isolateLtr(s) : s;
}

/// Strings for code that has no BuildContext (API client, providers,
/// validators). Follows [LocaleProvider.currentCode].
class AppStrings {
  static AppLocalizations get current =>
      lookupAppLocalizations(Locale(LocaleProvider.currentCode));
}

// ── Bidi ────────────────────────────────────────────────────────────────────

/// U+061C, U+200E, U+200F, U+202A–U+202E and U+2066–U+2069 (F2).
final _bidiControls = RegExp('[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]');

const _lri = '\u2066';
const _fsi = '\u2068';
const _pdi = '\u2069';

/// Removes every bidi control character from [s].
String stripBidi(String s) => s.replaceAll(_bidiControls, '');

/// [s] as a left-to-right island inside any sentence (emails, codes, signed
/// numbers). Controls inside [s] are removed first, so it can't close the
/// isolate early.
String isolateLtr(String s) => '$_lri${stripBidi(s)}$_pdi';

/// [s] isolated in its own direction (store names, items, user names).
String isolateAuto(String s) => '$_fsi${stripBidi(s)}$_pdi';

// ── Digits ──────────────────────────────────────────────────────────────────

/// Maps Arabic-Indic (U+0660–0669) and Eastern Arabic-Indic (U+06F0–06F9)
/// digits to 0–9 and the Arabic decimal separator U+066B to '.' (F3).
String asciiDigits(String s) {
  final b = StringBuffer();
  for (final r in s.runes) {
    if (r >= 0x0660 && r <= 0x0669) {
      b.writeCharCode(0x30 + r - 0x0660);
    } else if (r >= 0x06F0 && r <= 0x06F9) {
      b.writeCharCode(0x30 + r - 0x06F0);
    } else if (r == 0x066B) {
      b.write('.');
    } else {
      b.writeCharCode(r);
    }
  }
  return b.toString();
}

// ── Styled placeholders ─────────────────────────────────────────────────────

/// A whole-sentence string with one styled value inside: call [build] with a
/// marker, then split around it. `parts(l.resetIntro)` → ('If an account
/// uses ', ', we sent it…'). Keeps Arabic word order in one ARB string.
(String, String) splitAround(String Function(String marker) build) {
  const marker = '\u0000';
  final full = build(marker);
  final i = full.indexOf(marker);
  if (i < 0) return (full, '');
  return (full.substring(0, i), full.substring(i + marker.length));
}
