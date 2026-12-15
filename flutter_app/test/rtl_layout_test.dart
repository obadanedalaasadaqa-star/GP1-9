// T-A5 (Phase 14, design 3.1–3.5): right to left in Arabic, the LTR islands,
// the physical shadow room, the one mirrored tilt, and restyle on switch.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/design.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/core/realtime_service.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/main.dart';
import 'package:nexus_app/screens/auth_screen.dart';
import 'package:nexus_app/screens/profile_screen.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:nexus_app/widgets/bottom_nav.dart';
import 'package:nexus_app/widgets/charts/column_chart.dart';
import 'package:nexus_app/widgets/code_boxes.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' show pumpScreen, run, fakeServer, handler;
import 'realtime_service_test.dart' show FakeSocket;
import 'support/face_id_support.dart';
import 'support/l10n_harness.dart';

final receipt = Receipt(
  id: 'a1b2c3d4-0000', storeName: 'Carrefour', category: 'Supermarket', totalAmount: 52.4,
  items: const ['Milk x2'], date: DateTime(2026, 11, 8, 23, 39), pointsEarned: 52,
  storePoints: const StorePoints(earned: 52, spent: 0, refunded: 0, balance: 52),
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));
  setUpAll(loadTestFonts);

  testWidgets('Arabic screens are right to left; the back arrow mirrors', (tester) async {
    await pumpScreen(tester, ReceiptDetailScreen(receipt: receipt));
    final back = find.byType(NxBackButton);
    expect(Directionality.of(tester.element(back)), TextDirection.rtl);
    // The rounded arrow has matchTextDirection, so it mirrors by itself.
    final icon = tester.widget<Icon>(find.descendant(of: back, matching: find.byType(Icon)));
    expect(icon.icon!.matchTextDirection, isTrue);
    // The back button sits on the right in Arabic.
    expect(tester.getCenter(back).dx, greaterThan(220));
  });

  test('no Icons.adaptive anywhere in lib/ (it follows the platform, not the direction)', () {
    final files = Directory('lib').listSync(recursive: true).whereType<File>()
        .where((f) => f.path.endsWith('.dart') && !f.path.startsWith('lib/l10n/'));
    for (final f in files) {
      expect(f.readAsStringSync(), isNot(contains('Icons.adaptive')), reason: f.path);
    }
  });

  testWidgets('CodeBoxes: box 1 is on the left in Arabic; Arabic-Indic paste fills 0-9 (F3)', (tester) async {
    final ctrl = TextEditingController();
    final focus = FocusNode();
    addTearDown(ctrl.dispose);
    addTearDown(focus.dispose);
    await pumpScreen(tester, Scaffold(body: Padding(padding: const EdgeInsets.all(20),
        child: CodeBoxes(controller: ctrl, focusNode: focus))));
    await tester.enterText(find.byType(TextField), '١٢٣٤٥٦');
    await tester.pump();
    expect(ctrl.text, '123456');
    final one = tester.getCenter(find.text('1'));
    final six = tester.getCenter(find.text('6'));
    expect(one.dx, lessThan(six.dx));
    // The label above the boxes follows RTL.
    expect(Directionality.of(tester.element(find.text('رمزك'))), TextDirection.rtl);
  });

  testWidgets('T-A9: CodeBoxes refuse Latin letters', (tester) async {
    final ctrl = TextEditingController();
    final focus = FocusNode();
    addTearDown(ctrl.dispose);
    addTearDown(focus.dispose);
    await pumpScreen(tester, Scaffold(body: CodeBoxes(controller: ctrl, focusNode: focus)), lang: 'en');
    await tester.enterText(find.byType(TextField), '12ab34');
    await tester.pump();
    expect(ctrl.text, '1234');
  });

  test('T-A9: the budget amount formatter maps ١٢٫٥ to 12.5', () {
    const f = AsciiDigitsFormatter(mapOnly: true);
    final out = f.formatEditUpdate(TextEditingValue.empty, const TextEditingValue(text: '١٢٫٥'));
    expect(out.text, '12.5');
  });

  testWidgets('receipt detail: the id is an LTR island; the stamp is PositionedDirectional(end: -14)', (tester) async {
    await pumpScreen(tester, ReceiptDetailScreen(receipt: receipt));
    expect(find.textContaining('\u2066A1B2C3D4\u2069'), findsOneWidget);
    final stamp = tester.widget<PositionedDirectional>(find.ancestor(
        of: find.byType(NxStamp), matching: find.byType(PositionedDirectional)));
    expect(stamp.end, -14);
    expect(stamp.bottom, 96);
    // NxStamp's value is its own LTR text.
    final value = tester.widget<Text>(find.text('+52'));
    expect(value.textDirection, TextDirection.ltr);
  });

  testWidgets('profile: the member card shadow room stays physical; the serial is LTR', (tester) async {
    await pumpScreen(tester, const ProfileScreen());
    final pad = tester.widgetList<Padding>(find.byType(Padding))
        .where((p) => p.padding == const EdgeInsets.only(right: 6, bottom: 6));
    expect(pad, isNotEmpty);
    final serial = tester.widget<Text>(find.byKey(const ValueKey('member-serial')));
    expect(serial.textDirection, TextDirection.ltr);
  });

  testWidgets('auth hero: the slip moves to the other corner with angle −0.32 in Arabic', (tester) async {
    await pumpScreen(tester, const AuthScreen(), signedOut: true);
    final slip = find.byKey(const ValueKey('auth-hero-slip'));
    expect(tester.widget<PositionedDirectional>(slip).end, -30);
    final rot = tester.widget<Transform>(find.descendant(of: slip, matching: find.byType(Transform)).first);
    // A rotation of −0.32 rad: sin is negative.
    expect(rot.transform.storage[1], closeTo(-0.3146, 0.001));
    // The "Nexus" lockup is an LTR island.
    expect(Directionality.of(tester.element(find.text('Nexus'))), TextDirection.ltr);
  });

  testWidgets('chart plot area is an LTR island', (tester) async {
    await pumpScreen(tester, Scaffold(body: ColumnChart(items: [
      for (final m in ['يونيو', 'يوليو']) ColumnItem(m, 10, '10'),
    ])));
    expect(Directionality.of(tester.element(find.text('يونيو'))), TextDirection.ltr);
    expect(tester.getCenter(find.text('يونيو')).dx, lessThan(tester.getCenter(find.text('يوليو')).dx));
  });

  testWidgets('bottom nav mirrors: Home on the right', (tester) async {
    await pumpScreen(tester, Scaffold(bottomNavigationBar:
        NexusBottomNav(currentIndex: 0, onTap: (_) {}, onQrTap: () {})));
    expect(tester.getCenter(find.text('الرئيسية')).dx, greaterThan(tester.getCenter(find.text('حسابي')).dx));
  });

  testWidgets('restyle on switch: on Profile, Arabic then English, still on Profile', (tester) async {
    final original = FlutterError.onError;
    FlutterError.onError = (d) {
      if (d.exceptionAsString().contains('overflowed')) return;
      original?.call(d);
    };
    addTearDown(() => FlutterError.onError = original);
    tester.view.physicalSize = const Size(440, 956);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    seedPlain();
    handler = fakeServer;
    RealtimeService.debugSocketFactory = (url, token) => FakeSocket(url, token);
    addTearDown(() => RealtimeService.debugSocketFactory = null);
    final locale = LocaleProvider(initialCode: 'en');
    late AuthProvider auth;
    await run(() async {
      auth = AuthProvider();
      await tester.pumpWidget(buildNexusRoot(auth: auth, theme: ThemeProvider(), locale: locale));
      await tester.pump(const Duration(seconds: 4)); // the splash
      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
      await tester.tap(find.text('Profile'));
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
    });
    expect(find.byType(ProfileScreen), findsOneWidget);
    final english = tester.widget<Text>(find.text('Profile').first).style!.letterSpacing;
    expect(english, isNot(0));

    await locale.setLanguage('ar', sync: false);
    await tester.pump();
    await tester.pump();
    expect(find.byType(ProfileScreen), findsOneWidget);
    final title = tester.widget<Text>(find.descendant(
        of: find.byType(ProfileScreen), matching: find.text('حسابي')).first);
    expect(title.style!.letterSpacing, 0);
    expect(Directionality.of(tester.element(find.byType(ProfileScreen))), TextDirection.rtl);

    await locale.setLanguage('en', sync: false);
    await tester.pump();
    await tester.pump();
    expect(find.byType(ProfileScreen), findsOneWidget);
    expect(Directionality.of(tester.element(find.byType(ProfileScreen))), TextDirection.ltr);
    // Let the shell's timers end.
    await run(() async {
      await auth.logout();
      await tester.pump(const Duration(seconds: 1));
    });
  });
}
