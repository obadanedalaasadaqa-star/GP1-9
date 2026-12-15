import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

Future<ThemeProvider> loaded(Map<String, Object> prefs) async {
  SharedPreferences.setMockInitialValues(prefs);
  final t = ThemeProvider();
  await Future<void>.delayed(const Duration(milliseconds: 20));
  return t;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('a choice saved before "match phone" is kept: true is dark, false is light, nothing is dark', () async {
    expect((await loaded({'nexus_theme_dark': true})).mode, ThemeMode.dark);
    expect((await loaded({'nexus_theme_dark': false})).mode, ThemeMode.light);
    expect((await loaded({})).mode, ThemeMode.dark);
  });

  test('the new key wins over the old one', () async {
    expect((await loaded({'nexus_theme_mode': 'light', 'nexus_theme_dark': true})).mode, ThemeMode.light);
    expect((await loaded({'nexus_theme_mode': 'system', 'nexus_theme_dark': true})).mode, ThemeMode.system);
  });

  test('setMode saves the new key and never writes the old one', () async {
    final t = await loaded({'nexus_theme_dark': true});
    await t.setMode(ThemeMode.light);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('nexus_theme_mode'), 'light');
    expect(prefs.getBool('nexus_theme_dark'), true); // untouched
    expect(t.isDark, isFalse);
  });

  testWidgets('system follows the phone and notifies when it changes', (tester) async {
    final t = (await tester.runAsync(() => loaded({'nexus_theme_mode': 'system'})))!;
    var notified = 0;
    t.addListener(() => notified++);
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
    addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
    await tester.pump();
    expect(t.isDark, isFalse);
    final before = notified;
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    await tester.pump();
    expect(t.isDark, isTrue);
    expect(notified, greaterThan(before));
    t.dispose();
  });

  test('the fixed theme (report PDF) needs no binding and never saves', () {
    expect(ThemeProvider.fixed(dark: false).isDark, isFalse);
    expect(ThemeProvider.fixed(dark: true).mode, ThemeMode.dark);
  });
}
