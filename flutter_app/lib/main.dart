import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';
import 'core/ai_chat_session.dart';
import 'core/api_client.dart';
import 'core/app_lock.dart';
import 'core/auth_provider.dart';
import 'core/budget_models.dart';
import 'core/constants.dart';
import 'core/design.dart';
import 'core/l10n.dart';
import 'core/locale_provider.dart';
import 'core/loyalty_models.dart';
import 'core/realtime_service.dart';
import 'core/receipt_event.dart';
import 'core/report_pdf_file.dart';
import 'core/theme_provider.dart';
import 'screens/auth_screen.dart';
import 'screens/budgets_screen.dart';
import 'screens/dashboard_screen.dart';
import 'screens/archive_screen.dart';
import 'screens/profile_screen.dart';
import 'screens/trends_screen.dart';
import 'screens/verify_email_screen.dart';
import 'widgets/app_lock_overlay.dart';
import 'widgets/biometric_offer_sheet.dart';
import 'widgets/bottom_nav.dart';
import 'widgets/dismiss_keyboard.dart';
import 'widgets/live_sheets.dart';
import 'widgets/qr_sheet.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    statusBarIconBrightness: Brightness.light,
  ));
  // One AuthProvider (S23): the same object AppLock locks and the app reads.
  final auth = AuthProvider();
  final appLock = AppLock(auth: auth);
  // Before runApp, so it handles `resumed` before any RealtimeService does.
  WidgetsBinding.instance.addObserver(appLock);
  LocaleProvider.useWesternDigits();
  // A language switch tells the server too (best effort, F4).
  LocaleProvider.syncToServer = ApiClient.setLanguage;
  // A report PDF left behind if the app was killed with the share sheet open.
  unawaited(ReportPdfFile.sweep());
  runApp(buildNexusRoot(
      auth: auth, theme: ThemeProvider(), appLock: appLock,
      locale: LocaleProvider()));
}

/// The app with its providers. Tests build it with the same [auth] they hand
/// to [AppLock], exactly like [main], and may pass their own [locale]
/// (default: a provider fixed to [LocaleProvider.currentCode]).
Widget buildNexusRoot({required AuthProvider auth, required ThemeProvider theme,
        AppLock? appLock, LocaleProvider? locale}) =>
    MultiProvider(
      providers: [
        ChangeNotifierProvider<AuthProvider>.value(value: auth),
        ChangeNotifierProvider<ThemeProvider>.value(value: theme),
        ChangeNotifierProvider<LocaleProvider>.value(
            value: locale ?? LocaleProvider(initialCode: LocaleProvider.currentCode)),
        Provider<AppLock?>.value(value: appLock),
      ],
      child: const NexusApp(),
    );

// ── App ──────────────────────────────────────────────────────────────────────

class NexusApp extends StatefulWidget {
  const NexusApp({super.key});

  /// English and Arabic only. Any `ar_*` → Arabic, anything else → English.
  static const supportedLocales = [Locale('en'), Locale('ar')];

  static Locale resolveLocale(Locale? locale, Iterable<Locale> supported) =>
      locale?.languageCode.toLowerCase() == 'ar' ? const Locale('ar') : const Locale('en');

  /// Sits above the Navigator: a tap outside any field closes the keyboard on
  /// every screen, dialog and sheet, and the Face ID lock covers them all.
  static Widget appBuilder(BuildContext context, Widget? child) =>
      DismissKeyboard(child: AppLockGate(child: child ?? const SizedBox.shrink()));

  @override
  State<NexusApp> createState() => _NexusAppState();
}

class _NexusAppState extends State<NexusApp> {
  LocaleProvider? _locale;

  @override
  void initState() {
    super.initState();
    LocaleProvider.useWesternDigits();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final next = context.read<LocaleProvider>();
    if (!identical(next, _locale)) {
      _locale?.removeListener(_onLocale);
      _locale = next..addListener(_onLocale);
    }
  }

  @override
  void dispose() {
    _locale?.removeListener(_onLocale);
    super.dispose();
  }

  /// Restyle on switch (design 2.2): `NxType` reads the language statically,
  /// so every element below is marked for a rebuild, like a hot reload. It is
  /// a rebuild, not a remount: routes, scroll positions and tabs survive.
  void _onLocale() {
    if (!mounted) return;
    void walk(Element e) {
      e.markNeedsBuild();
      e.visitChildren(walk);
    }
    (context as Element).visitChildren(walk);
    setState(() {});
  }

  static ThemeData _buildTheme({required bool dark}) {
    final base = dark ? ThemeData.dark() : ThemeData.light();
    final text  = dark ? AppColors.textPrimary : AppColors.textPrimaryLight;
    final muted = dark ? AppColors.textMuted : AppColors.textMutedLight;
    final card  = dark ? AppColors.surface : Colors.white;
    final accent = dark ? AppColors.lime : AppColors.cobalt;
    return base.copyWith(
      scaffoldBackgroundColor: dark ? AppColors.bg : AppColors.bgLight,
      colorScheme: dark
          ? const ColorScheme.dark(
              surface: AppColors.surface,
              primary: AppColors.lime,
              onPrimary: AppColors.ink,
              secondary: AppColors.cobaltLight,
              error: AppColors.coral,
            )
          : const ColorScheme.light(
              surface: Colors.white,
              primary: AppColors.cobalt,
              onPrimary: Colors.white,
              secondary: AppColors.ink,
              error: AppColors.danger,
            ),
      textTheme: GoogleFonts.instrumentSansTextTheme(base.textTheme).apply(
        bodyColor: text,
        displayColor: text,
        fontFamilyFallback: NxType.themeFallback,
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(color: accent),
      textSelectionTheme: TextSelectionThemeData(
        cursorColor: accent,
        selectionColor: accent.withValues(alpha: 0.3),
        selectionHandleColor: accent,
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: card,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(22),
          side: BorderSide(color: dark ? AppColors.border : AppColors.ink, width: 2)),
        titleTextStyle: GoogleFonts.bricolageGrotesque(
          fontSize: 20, fontWeight: FontWeight.w800, color: text)
            .copyWith(fontFamilyFallback: NxType.themeFallback),
        contentTextStyle: GoogleFonts.instrumentSans(
          fontSize: 14, color: muted, height: 1.45)
            .copyWith(fontFamilyFallback: NxType.themeFallback),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: dark ? AppColors.lime : AppColors.ink,
        contentTextStyle: GoogleFonts.instrumentSans(
          fontSize: 14, fontWeight: FontWeight.w600,
          color: dark ? AppColors.ink : Colors.white)
            .copyWith(fontFamilyFallback: NxType.themeFallback),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((s) =>
            s.contains(WidgetState.selected)
                ? (dark ? AppColors.ink : AppColors.lime)
                : (dark ? AppColors.textMuted : AppColors.ink)),
        trackColor: WidgetStateProperty.resolveWith((s) =>
            s.contains(WidgetState.selected)
                ? (dark ? AppColors.lime : AppColors.ink)
                : (dark ? AppColors.raised : Colors.white)),
        trackOutlineColor: WidgetStateProperty.resolveWith((s) =>
            dark ? (s.contains(WidgetState.selected) ? AppColors.lime : AppColors.textMuted)
                 : AppColors.ink),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: accent,
          textStyle: GoogleFonts.instrumentSans(
            fontSize: 14, fontWeight: FontWeight.w700)
              .copyWith(fontFamilyFallback: NxType.themeFallback)),
      ),
      bottomSheetTheme: const BottomSheetThemeData(
        backgroundColor: Colors.transparent,
        surfaceTintColor: Colors.transparent,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final themeMode = context.watch<ThemeProvider>().themeMode;
    final locale = context.watch<LocaleProvider>().locale;
    return MaterialApp(
      title: 'Nexus',
      debugShowCheckedModeBanner: false,
      themeMode: themeMode,
      theme: _buildTheme(dark: false),
      darkTheme: _buildTheme(dark: true),
      locale: locale,
      supportedLocales: NexusApp.supportedLocales,
      localizationsDelegates: const [
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      localeResolutionCallback: NexusApp.resolveLocale,
      builder: NexusApp.appBuilder,
      home: const _SplashScreen(),
    );
  }
}

// ── Splash screen ────────────────────────────────────────────────────────────

class _SplashScreen extends StatefulWidget {
  const _SplashScreen();
  @override
  State<_SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<_SplashScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  // NEXUS wordmark
  late final Animation<double> _logoOpacity;
  late final Animation<double> _logoScale;

  // Subtitle text
  late final Animation<double> _subtitleOpacity;
  late final Animation<Offset> _subtitleSlide;

  // Bottom progress bar
  late final Animation<double> _progress;

  // Exit fade
  late final Animation<double> _exitOpacity;

  @override
  void initState() {
    super.initState();

    _ctrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 3000),
    );

    Animation<double> curved(double start, double end, Curve curve) =>
        CurvedAnimation(parent: _ctrl,
          curve: Interval(start, end, curve: curve));

    _logoOpacity   = Tween(begin: 0.0, end: 1.0).animate(curved(0.20, 0.48, Curves.easeOut));
    _logoScale     = Tween(begin: 0.72, end: 1.0).animate(curved(0.20, 0.52, Curves.easeOut));
    _subtitleOpacity = Tween(begin: 0.0, end: 1.0).animate(curved(0.36, 0.58, Curves.easeOut));
    _subtitleSlide   = Tween(begin: const Offset(0, 0.8), end: Offset.zero)
        .animate(curved(0.36, 0.58, Curves.easeOut));
    _progress      = Tween(begin: 0.0, end: 1.0).animate(curved(0.50, 0.84, Curves.easeInOut));
    _exitOpacity   = Tween(begin: 1.0, end: 0.0).animate(curved(0.87, 1.00, Curves.easeIn));

    _ctrl.forward();

    _ctrl.addStatusListener((status) {
      if (status == AnimationStatus.completed && mounted) {
        Navigator.of(context).pushReplacement(
          PageRouteBuilder(
            transitionDuration: const Duration(milliseconds: 400),
            opaque: false,
            pageBuilder: (context, animation, secondaryAnimation) =>
                const _Root(),
            transitionsBuilder:
                (context, animation, secondaryAnimation, child) =>
                    FadeTransition(opacity: animation, child: child),
          ),
        );
      }
    });
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = context.watch<ThemeProvider>().isDark;
    final bg = isDark ? AppColors.ink : AppColors.cobalt;

    return Scaffold(
      backgroundColor: bg,
      body: AnimatedBuilder(
        animation: _ctrl,
        builder: (context, _) {
          return Opacity(
            opacity: _exitOpacity.value,
            child: Stack(
              fit: StackFit.expand,
              children: [
                // ── Wordmark with a points stamp landing on it ───────────
                Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      // The "Nexus" lockup never mirrors (brand rule).
                      Directionality(
                        textDirection: TextDirection.ltr,
                        child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          Opacity(
                            opacity: _logoOpacity.value,
                            child: Transform.scale(
                              scale: _logoScale.value,
                              child: Text('Nexus',
                                style: NxType.wordmark(76, Colors.white,
                                  letterSpacing: -4, height: 1)),
                            ),
                          ),
                          Positioned(
                            right: -46, top: -18,
                            child: Opacity(
                              opacity: _subtitleOpacity.value,
                              child: Transform.scale(
                                scale: 1.8 - 0.8 * _subtitleOpacity.value,
                                child: ExcludeSemantics(
                                  child: NxStamp(
                                    value: '+12', caption: context.l10n.stampPoints,
                                    color: AppColors.ink, fill: AppColors.lime,
                                    size: 64, tilt: -12),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                      ),
                      const SizedBox(height: 14),
                      SlideTransition(
                        position: _subtitleSlide,
                        child: Opacity(
                          opacity: _subtitleOpacity.value,
                          child: Text(context.l10n.splashTagline,
                            textAlign: TextAlign.center,
                            style: NxType.body(17, color: AppColors.lime,
                              weight: FontWeight.w700)),
                        ),
                      ),
                    ],
                  ),
                ),

                // ── Progress: a till slip printing ───────────────────────
                Positioned(
                  bottom: 72, left: 64, right: 64,
                  child: Container(
                    height: 6,
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.18),
                      borderRadius: BorderRadius.circular(3)),
                    child: FractionallySizedBox(
                      widthFactor: _progress.value,
                      alignment: AlignmentDirectional.centerStart,
                      child: Container(
                        decoration: BoxDecoration(
                          color: AppColors.lime,
                          borderRadius: BorderRadius.circular(3)),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

// ── Auth gate ────────────────────────────────────────────────────────────────

class _Root extends StatelessWidget {
  const _Root();

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthProvider>();

    if (auth.loading) {
      return _Splash(message: auth.wakingServer ? context.l10n.wakingServer : null);
    }
    if (auth.startupError != null) {
      return _Splash(error: auth.startupError, onRetry: auth.retry);
    }

    if (!auth.isLoggedIn) return const AuthScreen();
    // Keyed by user id: "Set a password" can sign in as another account without a sign-out (S123).
    return _MainShell(key: ValueKey(auth.user!.id));
  }
}

// ── Startup splash: loading, or "server unreachable" with Retry ─────────────

class _Splash extends StatelessWidget {
  final String? message;
  final String? error;
  final VoidCallback? onRetry;
  const _Splash({this.message, this.error, this.onRetry});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);

    return Scaffold(
      backgroundColor: nx.bg,
      body: Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('Nexus',
                style: NxType.wordmark(44, nx.text, letterSpacing: -2)),
              const SizedBox(height: 28),
              if (error == null) ...[
                SizedBox(width: 22, height: 22,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.5, color: nx.accent)),
                if (message != null) ...[
                  const SizedBox(height: 16),
                  Text(message!,
                    style: NxType.mono(12.5, color: nx.muted)),
                ],
              ] else ...[
                Text(error!,
                  textAlign: TextAlign.center,
                  style: NxType.body(15, color: nx.muted, height: 1.5)),
                const SizedBox(height: 24),
                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton(
                    onPressed: onRetry,
                    style: NxButtonStyle.solid(nx),
                    child: Text(context.l10n.retry),
                  ),
                ),
                const SizedBox(height: 8),
                TextButton(
                  onPressed: () => context.read<AuthProvider>().logout(),
                  child: Text(context.l10n.signInDifferentAccount,
                    style: NxType.body(13, color: nx.muted,
                      weight: FontWeight.w600)),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

// ── Main shell with 4 tabs + floating QR button ──────────────────────────────

class _MainShell extends StatefulWidget {
  const _MainShell({super.key});
  @override
  State<_MainShell> createState() => _MainShellState();
}

class _MainShellState extends State<_MainShell> with LiveSheets<_MainShell> {
  int _index = 0;

  // Tabs are built on their first visit and kept alive (IndexedStack), each with its own
  // scroll controller so a status-bar tap only scrolls the tab on screen.
  final Set<int> _visited = {0};
  final List<ScrollController> _scrolls = List.generate(4, (_) => ScrollController());
  int _archiveEpoch = 0; // a new key = a fresh Archive (this month, no filter, no search)
  LocaleProvider? _localeProvider;

  // Live receipts. Created per shell, so logout (which replaces the shell
  // with AuthScreen) closes the socket.
  late final RealtimeService _realtime;
  final List<StreamSubscription<void>> _subs = [];

  // Ask AI chat for this login session (in memory only, gone after logout).
  late final AiChatSession _chat = AiChatSession();

  // The open QR / "New receipt" / budget alert sheets live in LiveSheets.
  bool _expiring = false;

  // Face ID re-lock (null in tests that build the shell without main()).
  AppLock? _appLock;
  late final LockHooks _lockHooks = LockHooks(
    onLock: () {
      _realtime.stop();
      closeSheet(redeemRoute); // unlock's sync fetches a still-open request again
    },
    onUnlocked: () {
      // Points and lists refresh once connected.
      _realtime.syncOnFirstConnect = true;
      _realtime.start();
    },
    onPasswordRequested: () {
      closeLiveSheets();
      Navigator.of(context).popUntil((r) => r.isFirst);
      context.read<AuthProvider>().logout();
    },
  );

  @override
  void initState() {
    super.initState();
    _realtime = RealtimeService();
    _appLock = context.read<AppLock?>();
    _appLock?.hooks = _lockHooks;
    // A language switch changes Home's AI text, which is a hidden tab's business too.
    _localeProvider = context.read<LocaleProvider>()..addListener(_realtime.bumpRefresh);
    _subs.addAll([
      _realtime.receipts.listen(_onReceipt),
      _realtime.budgetAlerts.listen(_onBudgetAlert),
      _realtime.redeemRequests.listen(_onRedeemRequest),
      _realtime.syncs.listen((_) => _onSync()),
      _realtime.unauthorized.listen((_) => _onSessionExpired()),
    ]);
    // Opened offline with the saved profile: refresh everything once connected.
    _realtime.syncOnFirstConnect = context.read<AuthProvider>().offline;
    _realtime.start();

    // Right after registering, go straight to email verification
    // (the backend has already sent the code).
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _fetchRedeemRequests();
      final auth = context.read<AuthProvider>();
      if (auth.consumeJustRegistered() && !(auth.user?.emailVerified ?? true)) {
        VerifyEmailScreen.open(context, sendOnOpen: false);
      } else if (auth.consumeBiometricOffer()) {
        // After a password sign-in: "Use Face ID next time?"
        BiometricOfferSheet.show(context);
      }
    });
  }

  @override
  void dispose() {
    if (identical(_appLock?.hooks, _lockHooks)) _appLock?.hooks = null;
    for (final sub in _subs) {
      sub.cancel();
    }
    _localeProvider?.removeListener(_realtime.bumpRefresh);
    _realtime.dispose();
    _chat.dispose();
    for (final c in _scrolls) {
      c.dispose();
    }
    super.dispose();
  }

  /// Switches tab. [freshArchive]: the links into the Archive ("All receipts", "View in
  /// archive") open it clean; only the nav bar button keeps its remembered state.
  void _openTab(int i, {bool freshArchive = false}) {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      if (freshArchive && i == 1) _archiveEpoch++;
      _visited.add(i);
      _index = i;
    });
  }

  Widget _tab(int i) => switch (i) {
    0 => DashboardScreen(onOpenArchive: () => _openTab(1, freshArchive: true), onOpenProfile: () => _openTab(3)),
    1 => ArchiveScreen(key: ValueKey('archive$_archiveEpoch')),
    2 => const TrendsScreen(),
    _ => const ProfileScreen(),
  };

  void _showQrModal() {
    final user = context.read<AuthProvider>().user;
    if (user == null) return;
    showQrSheet((_) => QrSheet(
      qrData: 'NEXUS:${user.serialNumber}:${user.id}',
      serial: user.serialNumber,
    ));
  }

  // A store sent a receipt: update the points, swap any open sheet for the
  // "New receipt" sheet. Dashboard/Archive reload through refreshTick.
  void _onReceipt(ReceiptEvent e) {
    if (!mounted || _expiring) return;
    // A claim comes twice (the reply and the socket push); the one already showing wins.
    if (receiptRouteId == e.receipt.id) return;
    final auth = context.read<AuthProvider>();
    if (auth.locked) return; // nothing shows while locked (S8)
    final user = auth.user;
    if (user != null) auth.updateUser(user.copyWith(loyaltyPoints: e.loyaltyPoints));

    showReceiptSheet(e, onViewArchive: () {
      if (mounted) _openTab(1, freshArchive: true);
    });
  }

  // A store receipt reached 80% / 100% of a budget: a banner in its "New
  // receipt" sheet, or a budget alert sheet. The Budgets screen gets the
  // shell's RealtimeService directly (the provider is below this context).
  void _onBudgetAlert(BudgetAlert alert) {
    if (!mounted || _expiring || context.read<AuthProvider>().locked) return;
    showBudgetAlert(alert, onViewBudgets: () {
      if (mounted) BudgetsScreen.open(context, realtime: _realtime);
    });
  }

  // A cashier asked to use points. Nothing shows while locked (S8); a request pushed then is
  // fetched on unlock by _onSync.
  void _onRedeemRequest(RedeemRequest r) {
    if (!mounted || _expiring || context.read<AuthProvider>().locked) return;
    showRedeemRequest(r, onDecided: _fetchRedeemRequests);
  }

  // A prompt pushed while the phone was offline or locked is otherwise lost, so ask on start and
  // on every sync. Every error is swallowed: the next sync asks again (S59).
  Future<void> _fetchRedeemRequests() async {
    if (!mounted || _expiring || context.read<AuthProvider>().locked) return;
    try {
      final waiting = await ApiClient.getRedeemRequests();
      if (!mounted || _expiring || context.read<AuthProvider>().locked || waiting.isEmpty) return;
      showRedeemRequest(waiting.first, onDecided: _fetchRedeemRequests);
    } catch (_) {
      // Offline or server down.
    }
  }

  // Reconnect or resume: refresh the user (points). A 401 means the session ended.
  // Locked: ignored, and a locked app is never signed out by a late 401 (S9).
  Future<void> _onSync() async {
    final auth = context.read<AuthProvider>();
    if (auth.locked) return;
    try {
      await auth.refreshUser();
    } on ApiException catch (e) {
      if (e.statusCode == 401 && mounted && !auth.locked) _onSessionExpired();
    } catch (_) {
      // Offline or server down: the next sync retries.
    }
    unawaited(_fetchRedeemRequests());
  }

  // Token refused (socket) or 401 (sync): close everything and log out once.
  void _onSessionExpired() {
    if (!mounted || _expiring || context.read<AuthProvider>().locked) return;
    _expiring = true;
    closeLiveSheets();
    Navigator.of(context).popUntil((r) => r.isFirst);
    // The root ScaffoldMessenger (MaterialApp) keeps it visible on AuthScreen.
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(context.l10n.sessionExpired)));
    context.read<AuthProvider>().logout();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = context.watch<ThemeProvider>().isDark;
    return MultiProvider(
      providers: [
        ChangeNotifierProvider<RealtimeService>.value(value: _realtime),
        ChangeNotifierProvider<AiChatSession>.value(value: _chat),
      ],
      child: Scaffold(
        extendBody: true,
        backgroundColor: isDark ? AppColors.bg : AppColors.bgLight,
        body: IndexedStack(
          index: _index,
          sizing: StackFit.expand,
          children: [
            for (var i = 0; i < 4; i++)
              if (_visited.contains(i))
                // Ticker off = the hidden tab's animations stop and its AI card stays quiet (S124).
                TickerMode(
                  enabled: i == _index,
                  child: PrimaryScrollController(controller: _scrolls[i], child: _tab(i)),
                )
              else
                const SizedBox.shrink(),
          ],
        ),
        bottomNavigationBar: NexusBottomNav(
          currentIndex: _index,
          onTap: _openTab,
          onQrTap: _showQrModal,
        ),
      ),
    );
  }
}
