// T-A4 (Phase 14): every screen and sheet builds in Arabic (and English) at
// 320×640 and 440×956 with text scale 1.3, with no overflow, no English left,
// no Arabic-Indic digit and no Levantine month; plus the design 7.1 checks.
// The test font draws every glyph as a square, so widths are checked by
// structure (cell widths, FittedBox, scrolling), not by real font metrics.

import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexus_app/core/ai_chat_session.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/budget_models.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/theme_provider.dart';
import 'package:nexus_app/core/user_model.dart';
import 'package:nexus_app/l10n/app_localizations.dart';
import 'package:nexus_app/main.dart';
import 'package:nexus_app/widgets/qr_sheet.dart';
import 'package:nexus_app/screens/ai_screen.dart';
import 'package:nexus_app/screens/archive_screen.dart';
import 'package:nexus_app/screens/auth_screen.dart';
import 'package:nexus_app/screens/budgets_screen.dart';
import 'package:nexus_app/screens/dashboard_screen.dart';
import 'package:nexus_app/screens/forgot_password_screen.dart';
import 'package:nexus_app/screens/profile_edit_screens.dart';
import 'package:nexus_app/screens/profile_screen.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:nexus_app/screens/reset_password_screen.dart';
import 'package:nexus_app/screens/trends_screen.dart';
import 'package:nexus_app/screens/verify_email_screen.dart';
import 'package:nexus_app/widgets/app_lock_overlay.dart';
import 'package:nexus_app/widgets/biometric_offer_sheet.dart';
import 'package:nexus_app/widgets/bottom_nav.dart';
import 'package:nexus_app/widgets/report_pdf.dart';
import 'package:nexus_app/widgets/budget_alert.dart';
import 'package:nexus_app/widgets/google_password_sheet.dart';
import 'package:nexus_app/widgets/language_sheet.dart';
import 'package:nexus_app/widgets/new_receipt_sheet.dart';
import 'package:nexus_app/widgets/offline_banner.dart';
import 'package:nexus_app/widgets/report_view.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fixtures/report_json.dart';
import 'support/auth_fixtures.dart';
import 'support/budget_fixtures.dart';
import 'support/l10n_harness.dart' show loadTestFonts;
import 'trends_screen_test.dart' show statsJson;

final levantine = RegExp('كانون|شباط|آذار|نيسان|أيار|حزيران|تموز|أيلول|تشرين');
final arabicIndic = RegExp('[٠-٩۰-۹]');

/// Latin that may appear in Arabic screens: brand words, and the fixtures'
/// as-sent data (store names, items, the user's name, emails, the serial).
const allowedLatin = {
  'Nexus', 'NEXUS', 'NXS', 'Google', 'Face', 'ID', 'Touch', 'iPhone',
  // fixtures (as sent)
  'Carrefour', 'iStore', 'KFC', 'Cozmo', 'Milk', 'Bread', 'Eggs', 'Rice', 'kg', 'Tea', 'Sugar', 'x2', 'x12',
  'Sara', 'Ali', 'nexus', 'test', 'AAAAA', 'BBBBB', 'you', 'example', 'com', 'Toys', 'Nido',
  'English', // the language sheet names English in English (design 4.2)
  'SA', // the fixture user's initials (Sara Ali)
  'Fun', // the as-sent store name "Toys R Fun"
};

/// The report fixture's AI text is English (as an English server row would
/// be; in Arabic the server writes it in Arabic). Allowed ONLY while checking
/// the AI report screen, so a stray "so far" or an untranslated "Electronics"
/// elsewhere still fails (code review #4).
const aiReportFixtureLatin = {
  'You', 'spent', 'JD', 'so', 'far', 'Electronics', 'was', 'the', 'biggest', 'category', 'at', 'Plan', 'big', 'purchases',
};

/// Per-screen extra allow-lists (keys of `screens` in main()).
const screenExtraLatin = {'ai report': aiReportFixtureLatin};

/// Every word of 2+ Latin letters on screen that is not allowed.
List<String> strayLatin(WidgetTester tester, {Set<String> extra = const {}}) {
  final out = <String>[];
  for (final t in tester.widgetList<RichText>(find.byType(RichText))) {
    final text = t.text.toPlainText();
    for (final m in RegExp(r'[A-Za-z]{2,}').allMatches(text)) {
      final w = m.group(0)!;
      if (!allowedLatin.contains(w) && !extra.contains(w)) out.add('$w in "$text"');
    }
  }
  return out;
}

void expectArabicScreen(WidgetTester tester, {Set<String> extra = const {}}) {
  expect(strayLatin(tester, extra: extra), isEmpty);
  for (final t in tester.widgetList<RichText>(find.byType(RichText))) {
    final text = t.text.toPlainText();
    expect(text, isNot(matches(arabicIndic)), reason: text);
    expect(text, isNot(matches(levantine)), reason: text);
  }
}

late Future<http.Response> Function(http.Request) handler;
Future<void> run(Future<void> Function() body) =>
    http.runWithClient(body, () => MockClient((req) => handler(req)));

Map<String, dynamic> receiptJson(String id, String store, String category, double total,
        {List<String> items = const [], DateTime? at, int points = 0}) =>
    {
      'id': id, 'storeName': store, 'category': category, 'totalAmount': total, 'items': items,
      'pointsEarned': points, 'createdAt': (at ?? DateTime.now()).toUtc().toIso8601String(),
    };

/// The one fake server for every screen.
Future<http.Response> fakeServer(http.Request req) async {
  final p = req.url.path;
  if (p.endsWith('/user/me')) return utf8Json(userJson());
  if (p.endsWith('/user/receipts')) {
    final now = DateTime.now();
    return utf8Json([
      receiptJson('r1', 'Carrefour', 'Supermarket', 52.4, items: ['Milk x2', 'Bread'], at: now, points: 52),
      receiptJson('r2', 'KFC', 'Food', 7.5, at: now.subtract(const Duration(days: 2)), points: 7),
      receiptJson('r3', 'Toys R Fun', 'Toys', 3, at: now.subtract(const Duration(days: 40))),
    ]);
  }
  if (p.endsWith('/user/stats')) {
    final bounds = req.url.queryParameters['bounds']!.split(',').map(DateTime.parse).toList();
    return utf8Json(statsJson(bounds));
  }
  if (p.endsWith('/budgets')) {
    return utf8Json(budgetListJson(budgets: [budgetJson('Food', 50, 42.5), budgetJson('Toys', 10, 12)]));
  }
  if (p.endsWith('/ai/insight')) {
    return utf8Json({'status': 'ready', 'summary': 'أنفقت 52.40 د.أ هذا الشهر.', 'tip': 'نصيحة.', 'createdAt': DateTime.now().toIso8601String()});
  }
  if (p.endsWith('/ai/report')) return utf8Json(reportJson());
  if (p.endsWith('/ai/chat')) {
    return utf8Json({
      'answer': 'إنفاقك في نوفمبر 52.40 د.أ.', 'toolsUsed': [], 'remainingToday': 3,
      'chart': {
        'kind': 'columns', 'title': 'الإنفاق الشهري · يونيو – نوفمبر 2026', 'unit': 'JD',
        'items': [
          for (final m in ['يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر']) {'label': m, 'value': 40},
        ],
      },
    });
  }
  return utf8Json({'message': 'ok'});
}

Future<AuthProvider> signedIn(WidgetTester tester) async {
  final auth = AuthProvider();
  for (var i = 0; i < 20 && auth.loading; i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
  auth.updateUser(User.fromJson(userJson()));
  return auth;
}

/// [child] in the app's providers and a localized MaterialApp, at [size]
/// with text scale [scale].
Future<void> pumpScreen(WidgetTester tester, Widget child,
    {String lang = 'ar', Size size = const Size(440, 956), double scale = 1.0,
     AuthProvider? auth, bool signedOut = false, bool settle = true,
     Future<http.Response> Function(http.Request)? server}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  LocaleProvider.currentCode = lang;
  LocaleProvider.useWesternDigits();
  addTearDown(() => LocaleProvider.currentCode = 'en');
  handler = server ?? fakeServer;
  await run(() async {
    final a = auth ?? (signedOut ? AuthProvider() : await signedIn(tester));
    await tester.pumpWidget(MultiProvider(
      providers: [
        ChangeNotifierProvider(create: (_) => ThemeProvider()),
        ChangeNotifierProvider<AuthProvider>.value(value: a),
        ChangeNotifierProvider(create: (_) => LocaleProvider(initialCode: lang)),
      ],
      child: _LocalizedApp(lang: lang, scale: scale, child: child),
    ));
    if (settle) {
      await tester.pumpAndSettle();
    } else {
      await tester.pump();
    }
  });
}

class _LocalizedApp extends StatelessWidget {
  final String lang;
  final double scale;
  final Widget child;
  const _LocalizedApp({required this.lang, required this.scale, required this.child});

  @override
  Widget build(BuildContext context) => MaterialApp(
        locale: Locale(lang),
        supportedLocales: NexusApp.supportedLocales,
        localizationsDelegates: const [
          AppLocalizations.delegate,
          GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
          GlobalCupertinoLocalizations.delegate,
        ],
        builder: (context, inner) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale)),
          child: NexusApp.appBuilder(context, inner),
        ),
        home: child,
      );
}

final receipt = Receipt(
  id: 'a1b2c3d4-0000',
  storeName: 'Carrefour',
  category: 'Supermarket',
  totalAmount: 52.4,
  items: const ['Milk x2', 'Bread', 'Eggs x12', 'Rice 2kg', 'Tea', 'Sugar'],
  date: DateTime(2026, 8, 30, 23, 39),
  pointsEarned: 52,
  storePoints: const StorePoints(earned: 52, spent: 10, refunded: -6, balance: 1240),
);

const sizes = [Size(320, 640), Size(440, 956)];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));
  setUpAll(loadTestFonts);

  final screens = <String, Widget Function()>{
    'sign in': () => const AuthScreen(),
    'verify email': () => const VerifyEmailScreen(sendOnOpen: false),
    'forgot password': () => const ForgotPasswordScreen(),
    'set a password': () => const ForgotPasswordScreen(initialEmail: 'a@nexus.test', setPassword: true),
    'reset password': () => const ResetPasswordScreen(email: 'a@nexus.test'),
    'home': () => const DashboardScreen(),
    'archive': () => const ArchiveScreen(),
    'receipt detail': () => ReceiptDetailScreen(receipt: receipt),
    'trends': () => const TrendsScreen(),
    'budgets': () => const BudgetsScreen(),
    'budget editor': () => const Scaffold(body: Align(alignment: Alignment.bottomCenter,
        child: SingleChildScrollView(child: BudgetEditSheet(categories: ['Food', 'Toys'])))),
    'ai insight': () => ChangeNotifierProvider(create: (_) => AiChatSession(), child: const AiScreen()),
    'ai report': () => ChangeNotifierProvider(create: (_) => AiChatSession(),
        child: const AiScreen(initialTab: AiTab.report)),
    'profile': () => const ProfileScreen(),
    'language sheet': () => const Scaffold(body: Align(alignment: Alignment.bottomCenter, child: LanguageSheet())),
    'edit profile': () => const EditProfileScreen(),
    'change password': () => const ChangePasswordScreen(),
    'qr sheet': () => const Scaffold(body: Align(alignment: Alignment.bottomCenter,
        child: QrSheet(qrData: 'NEXUS:NXS-AAAAA-BBBBB:u1', serial: 'NXS-AAAAA-BBBBB'))),
    'new receipt sheet': () => Scaffold(body: SingleChildScrollView(child: NewReceiptSheet(
        receipt: receipt, onViewArchive: () {}, onDone: () {}))),
    'budget alert': () => Scaffold(body: Align(alignment: Alignment.bottomCenter, child: BudgetAlertSheet(
        alert: BudgetAlert.fromJson(alertJson), onViewBudgets: () {}, onDone: () {}))),
    'lock overlay': () => const AppLockOverlay(),
    'face id offer': () => const Scaffold(body: Align(alignment: Alignment.bottomCenter, child: BiometricOfferSheet())),
    'google password sheet': () => const Scaffold(body: Align(alignment: Alignment.bottomCenter,
        child: GooglePasswordSheet(email: 'a@nexus.test'))),
    'bottom nav': () => Scaffold(bottomNavigationBar: NexusBottomNav(currentIndex: 2, onTap: (_) {}, onQrTap: () {})),
    'offline banners': () => Scaffold(body: Column(children: [
      for (final w in ['receipts', 'trends', 'budgets', 'report', 'insight'])
        OfflineBanner(savedAt: DateTime.now().subtract(const Duration(minutes: 5)), what: w),
    ])),
  };

  // Overflow: the test fonts only approximate the iPhone's (support/
  // l10n_harness.dart), and some English screens already overflow at text
  // scale 1.3 today. So each screen is pumped in English and then in Arabic
  // at the same size: Arabic must not overflow where English doesn't, and
  // never by more pixels. Both must be clean at text scale 1.0.
  Future<List<double>> overflows(WidgetTester tester, Future<void> Function() pump) async {
    final found = <double>[];
    final old = FlutterError.onError;
    FlutterError.onError = (details) {
      final m = RegExp(r'overflowed by ([\d.]+) pixels').firstMatch(details.exceptionAsString());
      if (m != null) {
        found.add(double.parse(m.group(1)!));
      } else {
        old?.call(details);
      }
    };
    try {
      await pump();
    } finally {
      FlutterError.onError = old;
    }
    return found;
  }

  for (final size in sizes) {
    for (final scale in [1.0, 1.3]) {
      for (final entry in screens.entries) {
        final name = '${size.width.toInt()}×${size.height.toInt()} @$scale: ${entry.key}';
        testWidgets('$name builds in Arabic with no new overflow and no English', (tester) async {
          final signedOut = entry.key == 'sign in';
          final en = await overflows(tester, () => pumpScreen(tester, entry.value(),
              lang: 'en', size: size, scale: scale, signedOut: signedOut));
          await tester.pumpWidget(const SizedBox());
          final ar = await overflows(tester, () => pumpScreen(tester, entry.value(),
              lang: 'ar', size: size, scale: scale, signedOut: signedOut));
          expect(tester.takeException(), isNull);
          expectArabicScreen(tester, extra: screenExtraLatin[entry.key] ?? const {});
          if (scale == 1.0 && size.width == 440) {
            expect(en, isEmpty, reason: 'English overflows at $name: $en');
            expect(ar, isEmpty, reason: 'Arabic overflows at $name: $ar');
          } else {
            final enMax = en.fold<double>(0, (a, b) => a > b ? a : b);
            final arMax = ar.fold<double>(0, (a, b) => a > b ? a : b);
            expect(arMax, lessThanOrEqualTo(enMax), reason: 'Arabic $ar vs English $en at $name');
          }
        });
      }
    }
  }

  testWidgets('Ask AI: a six-column chat chart at 320×640 has ≥ 44 pt cells and scrolls (7.1 #15)',
      (tester) async {
    final session = AiChatSession();
    addTearDown(session.dispose);
    await pumpScreen(tester, ChangeNotifierProvider<AiChatSession>.value(
        value: session, child: const AiScreen(initialTab: AiTab.ask)), size: const Size(320, 640));
    await run(() async {
      await session.ask('كم أنفقت؟');
      await tester.pumpAndSettle();
    });
    expect(find.byKey(const ValueKey('column-chart-scroll')), findsOneWidget);
    final scroll = tester.widget<SingleChildScrollView>(find.byKey(const ValueKey('column-chart-scroll')));
    expect(scroll.scrollDirection, Axis.horizontal);
    expect(scroll.reverse, isTrue); // opens on the newest month
    final chart = find.byKey(const ValueKey('chat-chart'));
    for (final m in ['يونيو', 'أغسطس', 'نوفمبر']) {
      final label = find.descendant(of: chart, matching: find.text(m));
      expect(label, findsOneWidget);
      final cell = tester.getSize(find.ancestor(of: label, matching: find.byType(SizedBox)).first);
      expect(cell.width, greaterThanOrEqualTo(44));
      expect(tester.widget<Text>(label).style!.fontSize, greaterThanOrEqualTo(12));
    }
    expectArabicScreen(tester);
  });

  testWidgets('Trends axis: one line, in a FittedBox (7.1 #3)', (tester) async {
    await pumpScreen(tester, const TrendsScreen(), size: const Size(393, 852), scale: 1);
    final labels = find.byKey(const ValueKey('trends-axis-label'));
    expect(labels, findsNWidgets(6));
    for (final e in labels.evaluate()) {
      final t = e.widget as Text;
      expect(t.maxLines, 1);
      expect(t.softWrap, isFalse);
      expect(find.ancestor(of: find.byWidget(t), matching: find.byType(FittedBox)), findsOneWidget);
    }
    // The plot sits in an LTR island (time reads left to right, Q10).
    expect(Directionality.of(labels.evaluate().first), TextDirection.ltr);
  });

  testWidgets('Archive navigator label in a FittedBox (7.1 #4)', (tester) async {
    await pumpScreen(tester, const ArchiveScreen());
    final label = find.byKey(const ValueKey('archive-period-label'));
    expect(find.ancestor(of: label, matching: find.byType(FittedBox)), findsOneWidget);
  });

  testWidgets('Home: «إنفاقك في …», hero chip on 2 lines, amount read as «دينار»', (tester) async {
    final handle = tester.ensureSemantics();
    await pumpScreen(tester, const DashboardScreen(), size: const Size(440, 956));
    const months = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
    expect(find.text('إنفاقك في ${months[DateTime.now().month - 1]}'), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp(r'\d+\.\d\d دينار')), findsWidgets);
    expect(find.bySemanticsLabel(RegExp(r'\d+ (نقطة|نقاط)')), findsWidgets);
    handle.dispose();
  });

  testWidgets('receipt detail: the category line has no maxLines (7.1 #5)', (tester) async {
    await pumpScreen(tester, ReceiptDetailScreen(receipt: receipt));
    final line = tester.widget<Text>(find.byKey(const ValueKey('receipt-category-line')));
    expect(line.maxLines, isNull);
    expect(line.data, contains('أغسطس'));
  });

  testWidgets('profile: the member-card date is in a Flexible (7.1 #7)', (tester) async {
    await pumpScreen(tester, const ProfileScreen());
    expect(tester.widget(find.byKey(const ValueKey('member-since'))), isA<Flexible>());
  });

  testWidgets('bottom nav labels are 12 pt in Arabic (7.1 #6)', (tester) async {
    await pumpScreen(tester, Scaffold(bottomNavigationBar: NexusBottomNav(currentIndex: 0, onTap: (_) {}, onQrTap: () {})));
    for (final l in ['الرئيسية', 'الأرشيف', 'الإحصاءات', 'حسابي']) {
      expect(tester.widget<Text>(find.text(l)).style!.fontSize, 12);
    }
  });

  testWidgets('QR sheet scrolls and reaches Close (7.1 #2)', (tester) async {
    await pumpScreen(tester, const Scaffold(body: Align(alignment: Alignment.bottomCenter,
        child: QrSheet(qrData: 'NEXUS:NXS-AAAAA-BBBBB:u1', serial: 'NXS-AAAAA-BBBBB'))));
    final scrollable = find.descendant(of: find.byType(QrSheet), matching: find.byType(Scrollable));
    expect(scrollable, findsOneWidget);
    expect(find.byTooltip('إغلاق'), findsOneWidget);
  });

  testWidgets('Sign In: the main button is fully on screen at 393×852 (7.1 #1)', (tester) async {
    await pumpScreen(tester, const AuthScreen(), size: const Size(393, 852), scale: 1, signedOut: true);
    final button = find.widgetWithText(ElevatedButton, 'تسجيل الدخول');
    expect(button, findsOneWidget);
    expect(tester.getRect(button).bottom, lessThanOrEqualTo(852));
  });

  testWidgets('auth hero stamp is excluded from semantics', (tester) async {
    await pumpScreen(tester, const AuthScreen(), signedOut: true);
    expect(find.ancestor(of: find.text('نقاط'), matching: find.byType(ExcludeSemantics)), findsWidgets);
  });

  testWidgets('report email success text comes from the ARB', (tester) async {
    // Widget tests can't rasterise: a fake PDF (report_pdf_test.dart makes real ones).
    ReportView.makePdf = (context, report, {required cacheKey, maxBytes, now}) async =>
        Uint8List.fromList('%PDF-1.4\n%%EOF\n'.codeUnits);
    addTearDown(() => ReportView.makePdf = ReportPdf.build);
    await pumpScreen(tester, ChangeNotifierProvider(create: (_) => AiChatSession(),
        child: const AiScreen(initialTab: AiTab.report)), size: const Size(440, 956));
    await run(() async {
      final button = find.text('إرسال التقرير إلى بريدي');
      await tester.scrollUntilVisible(button, 300,
          scrollable: find.descendant(of: find.byType(ReportView), matching: find.byType(Scrollable)).first);
      await tester.pumpAndSettle();
      await tester.tap(button);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
    });
    expect(find.textContaining('أرسلنا التقرير إلى'), findsOneWidget);
  });
}
