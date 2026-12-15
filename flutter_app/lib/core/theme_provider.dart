import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Light, dark or "match phone". Saved in SharedPreferences (a phone setting, kept on sign-out).
class ThemeProvider extends ChangeNotifier with WidgetsBindingObserver {
  static const _key = 'nexus_theme_mode'; // 'light' | 'dark' | 'system'
  static const _oldKey = 'nexus_theme_dark'; // bool, before "match phone"; read, never written again

  ThemeMode _mode = ThemeMode.dark; // dark for someone who never chose
  bool _observing = false;

  ThemeMode get mode => _mode;
  ThemeMode get themeMode => _mode;

  /// In system mode this is the phone's brightness right now.
  bool get isDark => switch (_mode) {
    ThemeMode.dark => true,
    ThemeMode.light => false,
    ThemeMode.system => WidgetsBinding.instance.platformDispatcher.platformBrightness == Brightness.dark,
  };

  ThemeProvider() {
    _load();
  }

  /// A theme that is never loaded or saved (the report PDF is always light).
  ThemeProvider.fixed({required bool dark}) {
    _mode = dark ? ThemeMode.dark : ThemeMode.light;
  }

  Future<void> _load() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_key);
    final old = prefs.getBool(_oldKey);
    _mode = ThemeMode.values.where((m) => m.name == saved).firstOrNull ??
        ((old ?? true) ? ThemeMode.dark : ThemeMode.light);
    _watchPhone();
    notifyListeners();
  }

  Future<void> setMode(ThemeMode mode) async {
    _mode = mode;
    _watchPhone();
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_key, mode.name);
  }

  // The observer only exists in system mode, so a plain unit test without a binding never needs one.
  void _watchPhone() {
    final want = _mode == ThemeMode.system;
    if (want == _observing) return;
    _observing = want;
    if (want) {
      WidgetsBinding.instance.addObserver(this);
    } else {
      WidgetsBinding.instance.removeObserver(this);
    }
  }

  @override
  void didChangePlatformBrightness() => notifyListeners();

  @override
  void dispose() {
    if (_observing) WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}
