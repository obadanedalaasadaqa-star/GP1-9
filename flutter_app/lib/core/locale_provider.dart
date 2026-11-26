import 'dart:ui' show PlatformDispatcher;

import 'package:flutter/material.dart';
import 'package:intl/intl.dart' show DateFormat;
import 'package:shared_preferences/shared_preferences.dart';

/// The app language: English or Arabic. A device setting, like the theme.
///
/// `nexus_locale` is 'en', 'ar' or absent. Absent means "follow the phone":
/// Arabic when the phone's first preferred language is Arabic, else English.
/// It is NOT an account key in OfflineCache, so signing out keeps it (F4).
class LocaleProvider extends ChangeNotifier {
  static const prefsKey = 'nexus_locale';
  static const supported = ['en', 'ar'];

  /// The language in use right now. `NxType`, `AppStrings.current` and the
  /// API client's `Accept-Language` read it without a BuildContext. Tests
  /// reset it to 'en' in `flutter_test_config.dart`.
  static String currentCode = 'en';

  /// Tells the server about a switch (signed in only). Set by `main` to
  /// `ApiClient.setLanguage`; failures are swallowed (F4).
  static Future<void> Function(String code)? syncToServer;

  /// The phone's preferred locales; a seam for tests.
  static List<Locale> Function() phoneLocales =
      () => PlatformDispatcher.instance.locales;

  /// Completes when the saved choice has been read (at once when there is
  /// nothing to read). The server sync waits for it, so a fast startup
  /// `/user/me` never pushes the phone language over the saved one
  /// (code review #7). Never fails.
  static Future<void> ready = Future.value();

  String _code;
  String get code => _code;
  Locale get locale => Locale(_code);
  bool get isArabic => _code == 'ar';

  /// [initialCode] skips the saved choice (tests and previews).
  LocaleProvider({String? initialCode}) : _code = initialCode ?? fromPhone() {
    currentCode = _code;
    if (initialCode == null) ready = _load().catchError((Object _) {});
  }

  /// Digits are 0–9 everywhere (Q2), also in the Material date range picker,
  /// whose Arabic dates would otherwise use ٠–٩ (plan R4). Call before the
  /// Material localizations load (main and the test harness do).
  static void useWesternDigits() => DateFormat.useNativeDigitsByDefaultFor('ar', false);

  /// 'ar' when the phone's first preferred language is Arabic, else 'en'.
  static String fromPhone() {
    final list = phoneLocales();
    if (list.isEmpty) return 'en';
    return list.first.languageCode.toLowerCase() == 'ar' ? 'ar' : 'en';
  }

  /// Only 'en' or 'ar'; anything else is null.
  static String? normalize(String? v) {
    final s = v?.trim().toLowerCase();
    return supported.contains(s) ? s : null;
  }

  Future<void> _load() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = normalize(prefs.getString(prefsKey));
    if (saved != null && saved != _code) {
      _code = saved;
      currentCode = saved;
      notifyListeners();
    }
  }

  /// Saves the choice and switches the app at once. When signed in, the
  /// server is told too (best effort, silent on failure).
  Future<void> setLanguage(String code, {bool sync = true}) async {
    final c = normalize(code);
    if (c == null) return;
    final changed = c != _code;
    _code = c;
    currentCode = c;
    if (changed) notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(prefsKey, c);
    if (sync) await pushToServer(c);
  }

  /// Best effort: never throws and logs nothing (no token, body or text).
  static Future<void> pushToServer(String code) async {
    final send = syncToServer;
    if (send == null) return;
    try {
      await send(code);
    } catch (_) {
      // Offline or signed out: the next sign-in or start retries.
    }
  }
}
