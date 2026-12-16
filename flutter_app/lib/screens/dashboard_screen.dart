import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../core/api_client.dart';
import '../core/budget_models.dart';
import '../core/auth_provider.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/money.dart';
import '../core/realtime_service.dart';
import '../core/receipt_model.dart';
import '../core/reminders.dart';
import '../core/stats_model.dart';
import '../core/trends.dart';
import '../widgets/add_receipt_sheet.dart';
import '../widgets/budget_bar.dart';
import '../widgets/insight_card.dart';
import '../widgets/offline_banner.dart';
import '../widgets/own_receipt_tag.dart';
import '../widgets/refund_tag.dart';
import 'ai_screen.dart';
import 'budgets_screen.dart';
import 'points_cards_screen.dart';
import 'receipt_detail_screen.dart';
import 'verify_email_screen.dart';

class DashboardScreen extends StatefulWidget {
  /// Opens the Archive tab ("All receipts"); null hides the link.
  final VoidCallback? onOpenArchive;

  /// Opens the Profile tab (the initials circle); null makes the circle plain.
  final VoidCallback? onOpenProfile;
  const DashboardScreen({super.key, this.onOpenArchive, this.onOpenProfile});
  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  List<Receipt>? _receipts; // null = never loaded (no error hidden as an empty list)
  SpendingStats? _stats; // the month total, count and last month come from here (same as Trends)
  bool _loading = true;
  bool _receiptsOffline = false; // showing receipts saved on the phone
  bool _statsOffline = false;
  DateTime? _savedAt;
  BudgetList? _budgets; // Home shows up to 3 of this month's; null = none or failed (the section is absent)
  List<Receipt>? _reminders; // receipts with a coming return or warranty date; null = none or failed
  ValueListenable<int>? _refreshTick; // live receipts / reconnect / resume
  int _requestId = 0; // ignores responses older than the latest load
  final _insightKey = GlobalKey<InsightCardState>();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_refreshTick == null) {
      _refreshTick = context.read<RealtimeService?>()?.refreshTick;
      _refreshTick?.addListener(_load); // _load already refreshes silently
    }
  }

  @override
  void dispose() {
    _refreshTick?.removeListener(_load);
    super.dispose();
  }

  /// Two requests, kept apart: a failed one keeps what is on screen (never a made-up 0.00).
  /// Stats use the default 6 months like Trends: OfflineCache has one slot for them.
  Future<void> _load() async {
    final id = ++_requestId;
    final receipts = ApiClient.loadReceipts().then<ReceiptsResult?>((v) => v, onError: (_) => null);
    final stats = ApiClient.loadStats(monthBounds(DateTime.now())).then<StatsResult?>((v) => v, onError: (_) => null);
    _loadExtras(id);
    final r = await receipts;
    final st = await stats;
    if (!mounted || id != _requestId) return;
    setState(() {
      if (r != null) {
        _receipts = r.receipts;
        _receiptsOffline = r.offline;
        _savedAt = r.savedAt;
      }
      if (st != null) {
        _stats = st.stats;
        _statsOffline = st.offline;
        _savedAt ??= st.savedAt;
      }
      _loading = false;
    });
  }

  /// Budgets and reminders (Extra 4). Started beside the main load but never awaited by it: a slow or failed
  /// one only leaves its section out, and never turns on Home's error card.
  Future<void> _loadExtras(int id) async {
    final budgets = ApiClient.loadBudgets().then<BudgetsResult?>((v) => v, onError: (_) => null);
    final reminders = ApiClient.getReminderReceipts().then<List<Receipt>?>((v) => v, onError: (_) => null);
    // One setState each, so a slow request never holds back the other section.
    await Future.wait([
      budgets.then((b) {
        if (mounted && id == _requestId) setState(() => _budgets = b?.list);
      }),
      reminders.then((rm) {
        if (mounted && id == _requestId) setState(() => _reminders = rm);
      }),
    ]);
  }

  void _retry() {
    setState(() => _loading = true);
    _load();
  }

  // Pull to refresh: the receipts and the AI teaser. Not from _load, which is
  // also the refreshTick listener (the card listens itself).
  Future<void> _refreshAll() => Future.wait([
    _load(),
    _insightKey.currentState?.reload() ?? Future<void>.value(),
  ]);

  /// This month's stats, or null when unknown. A saved copy from an earlier month is never
  /// labelled with this month (checked at build time, so a tab left open over midnight is safe).
  PeriodStats? get _month {
    final cur = _stats?.current;
    final now = DateTime.now();
    if (cur == null || cur.from.year != now.year || cur.from.month != now.month) return null;
    return cur;
  }

  List<Receipt> get _all => _receipts ?? const [];

  /// Points from receipts in the last 7 days, for the stamp on the card.
  int get _pointsThisWeek {
    final since = DateTime.now().subtract(const Duration(days: 7));
    return _all
        .where((r) => r.date.isAfter(since))
        .fold(0, (sum, r) => sum + r.pointsEarned);
  }

  // Today's receipts
  List<Receipt> get _todayReceipts {
    final now = DateTime.now();
    return _all
        .where(
          (r) =>
              r.date.year == now.year &&
              r.date.month == now.month &&
              r.date.day == now.day,
        )
        .toList();
  }

  // Recent activity (up to 5, excluding today)
  List<Receipt> get _recentReceipts {
    final now = DateTime.now();
    return _all
        .where(
          (r) =>
              !(r.date.year == now.year &&
                  r.date.month == now.month &&
                  r.date.day == now.day),
        )
        .take(5)
        .toList();
  }


  @override
  Widget build(BuildContext context) {
    final user = context.watch<AuthProvider>().user;
    if (user == null) return const SizedBox.shrink();
    final nx = Nx.of(context);
    final l = context.l10n;
    final fmt = context.fmt;
    final now = DateTime.now();
    final monthLong = fmt.monthLong(now.month);
    final lastMonthLong = fmt.monthLong((now.month + 10) % 12 + 1);
    final hero = nx.dark ? AppColors.ink : AppColors.cobalt;
    final heroMuted = nx.dark ? AppColors.textMuted : AppColors.cobaltSoft;
    final initials =
        (user.firstName.isNotEmpty ? user.firstName[0] : '') +
        (user.lastName.isNotEmpty ? user.lastName[0] : '');
    final month = _month;
    final last = _stats?.previous?.total ?? 0;
    final change = month != null && last > 0 ? (month.total - last) / last * 100 : null;
    final offline = (_receipts != null && _receiptsOffline) || (_stats != null && _statsOffline);
    final failed = !_loading && (_receipts == null || month == null);
    // Both sections are absent while loading, when empty and on failure. A saved budget list from an
    // earlier month is never shown as this month's.
    final reminders = homeReminders(_reminders ?? const [], now);
    final budgets = _budgets != null && _budgets!.isMonthOf(now) ? _budgets!.budgets.take(3).toList() : const <BudgetStatus>[];

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
      backgroundColor: nx.sheet,
      body: DecoratedBox(
        // Hero colour above, sheet colour below, so pull-to-refresh and short
        // pages never show the wrong colour.
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [hero, hero, nx.sheet, nx.sheet],
            stops: const [0, 0.5, 0.5, 1],
          ),
        ),
        child: StatusBarStrip(
          color: hero,
          child: RefreshIndicator(
          color: AppColors.ink,
          backgroundColor: AppColors.lime,
          onRefresh: _refreshAll,
          child: SingleChildScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                // ── Hero ──────────────────────────────────────────
                Container(
                  color: hero,
                  padding: EdgeInsetsDirectional.fromSTEB(
                    24,
                    MediaQuery.of(context).padding.top + 18,
                    24,
                    0,
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (offline) ...[
                        OfflineBanner(savedAt: _savedAt),
                        const SizedBox(height: 16),
                      ],
                      Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  fmt.dayLine(now),
                                  style: NxType.mono(
                                    12,
                                    color: heroMuted,
                                    letterSpacing: 1,
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  l.greeting(context.asSent(_capitalized(user.firstName))),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: NxType.display(
                                    24,
                                    color: Colors.white,
                                    weight: FontWeight.w700,
                                    letterSpacing: -0.5,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          Semantics(
                            button: widget.onOpenProfile != null,
                            label: l.navProfile,
                            excludeSemantics: true,
                            child: Pressable(
                              onTap: widget.onOpenProfile,
                              child: Container(
                                width: 44,
                                height: 44,
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                  color: AppColors.lime,
                                  shape: BoxShape.circle,
                                  border: Border.all(
                                    color: AppColors.ink,
                                    width: 2,
                                  ),
                                ),
                                child: Text(
                                  initials.toUpperCase(),
                                  style: NxType.display(
                                    16,
                                    color: AppColors.ink,
                                    letterSpacing: 0,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 22),
                      Text(
                        l.spentIn(monthLong.toUpperCase()),
                        style: NxType.label(heroMuted),
                      ),
                      const SizedBox(height: 6),
                      _loading
                          ? Container(
                              width: 200,
                              height: 72,
                              decoration: BoxDecoration(
                                color: Colors.white.withValues(alpha: 0.12),
                                borderRadius: BorderRadius.circular(12),
                              ),
                            )
                          : FittedBox(
                              fit: BoxFit.scaleDown,
                              alignment: AlignmentDirectional.centerStart,
                              child: Text.rich(
                                semanticsLabel: month == null
                                    ? l.couldNotLoadReceipts
                                    : fmt.amountSemantics(month.total),
                                TextSpan(
                                  children: [
                                    TextSpan(
                                      // Unknown total: a dash, never 0.00.
                                      text: month == null ? '—' : formatJd(month.total),
                                      style: NxType.display(
                                        78,
                                        color: nx.dark
                                            ? AppColors.lime
                                            : Colors.white,
                                        letterSpacing: -3,
                                        height: 0.95,
                                        latin: true,
                                      ),
                                    ),
                                    if (month != null)
                                      TextSpan(
                                        text: l.unitSuffix,
                                        style: NxType.display(
                                          26,
                                          color: nx.dark
                                              ? Colors.white
                                              : AppColors.lime,
                                          weight: FontWeight.w700,
                                          letterSpacing: 0,
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                            ),
                      const SizedBox(height: 12),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          if (!_loading && change != null)
                            _HeroChip(
                              filled: true,
                              icon: change <= 0
                                  ? Icons.arrow_downward_rounded
                                  : Icons.arrow_upward_rounded,
                              maxLines: 2,
                              text: change.abs() < 0.5
                                  ? l.heroSameAs(lastMonthLong)
                                  : change < 0
                                      ? l.heroLessThan(change.abs().round(), lastMonthLong)
                                      : l.heroMoreThan(change.abs().round(), lastMonthLong),
                            ),
                          if (!_loading && month != null)
                            _HeroChip(
                              text: month.count == 0
                                  ? l.noReceiptsThisMonth
                                  : l.receiptsCount(month.count),
                            ),
                        ],
                      ),
                      const SizedBox(height: 22),
                      _LoyaltyCard(
                        points: user.loyaltyPoints,
                        thisWeek: _loading ? 0 : _pointsThisWeek,
                      ),
                      const SizedBox(height: 26),
                    ],
                  ),
                ),

                // ── Sheet ─────────────────────────────────────────
                Container(
                  decoration: BoxDecoration(
                    color: nx.sheet,
                    borderRadius: const BorderRadius.vertical(
                      top: Radius.circular(28),
                    ),
                  ),
                  transform: Matrix4.translationValues(0, -2, 0),
                  padding: const EdgeInsetsDirectional.fromSTEB(20, 22, 20, 140),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (failed) ...[
                        _LoadError(onRetry: _retry),
                        const SizedBox(height: 18),
                      ],
                      if (!user.emailVerified) ...[
                        NxCard(
                          color: AppColors.amber,
                          borderColor: AppColors.ink,
                          shadow: 0,
                          padding: const EdgeInsets.all(14),
                          onTap: () => VerifyEmailScreen.open(context),
                          child: Row(
                            children: [
                              const Icon(
                                Icons.mark_email_unread_outlined,
                                color: AppColors.ink,
                                size: 24,
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      l.verifyYourEmail,
                                      style: NxType.display(
                                        16,
                                        color: AppColors.ink,
                                        weight: FontWeight.w700,
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      l.confirmEmailToSecure(context.ltr(user.email)),
                                      style: NxType.body(
                                        12.5,
                                        color: AppColors.ink,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              const Icon(
                                Icons.chevron_right_rounded,
                                color: AppColors.ink,
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 18),
                      ],

                      if (reminders.isNotEmpty) ...[
                        _SectionHead(title: l.remindersTitle),
                        const SizedBox(height: 12),
                        for (final row in reminders) _ReminderTile(row: row),
                        const SizedBox(height: 14),
                      ],

                      if (_receipts != null || _loading) ...[
                        _SectionHead(
                          title: l.today,
                          action: widget.onOpenArchive == null
                              ? null
                              : l.allReceipts,
                          onAction: widget.onOpenArchive,
                        ),
                        const SizedBox(height: 12),
                        if (_loading)
                          _buildMiniLoader(nx)
                        else if (_todayReceipts.isEmpty)
                          _buildEmpty(nx, l.noReceiptsToday)
                        else
                          ..._todayReceipts.map(
                            (r) => _CompactReceiptTile(receipt: r, today: true),
                          ),
                      ],

                      // Shown while loading and offline too (the sheet explains).
                      const SizedBox(height: 6),
                      SizedBox(
                        width: double.infinity,
                        child: OutlinedButton.icon(
                          key: const ValueKey('add-receipt'),
                          onPressed: () => AddReceiptSheet.open(context, offline: _receiptsOffline),
                          style: NxButtonStyle.outline(nx),
                          icon: const Icon(Icons.add_rounded, size: 20),
                          label: Text(l.addReceipt),
                        ),
                      ),
                      const SizedBox(height: 16),
                      InsightCard(
                        key: _insightKey,
                        compact: true,
                        onOpen: () => AiScreen.open(context),
                      ),
                      const SizedBox(height: 24),

                      if (budgets.isNotEmpty) ...[
                        _SectionHead(
                          title: l.budgetsTitle,
                          action: l.homeBudgetsAll,
                          onAction: () => BudgetsScreen.open(context),
                        ),
                        const SizedBox(height: 12),
                        NxCard(
                          color: nx.card,
                          shadow: 0,
                          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                          child: Column(children: [
                            for (var i = 0; i < budgets.length; i++) ...[
                              if (i > 0) const Padding(padding: EdgeInsets.symmetric(vertical: 6), child: NxRowDivider()),
                              BudgetBar(status: budgets[i], onTap: () => BudgetsScreen.open(context)),
                            ],
                          ]),
                        ),
                        const SizedBox(height: 24),
                      ],

                      if (_receipts != null || _loading) ...[
                        _SectionHead(title: l.recentActivity),
                        const SizedBox(height: 12),
                        if (_loading)
                          _buildMiniLoader(nx)
                        else if (_recentReceipts.isEmpty)
                          _buildEmpty(nx, l.noRecentActivity)
                        else
                          ..._recentReceipts.map(
                            (r) => _CompactReceiptTile(receipt: r),
                          ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        ),
      ),
    ),
    );
  }

  /// "obada" → "Obada" for the greeting (the stored name is unchanged).
  static String _capitalized(String s) =>
      s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);

  Widget _buildMiniLoader(Nx nx) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 20),
    child: Center(
      child: SizedBox(
        width: 20,
        height: 20,
        child: CircularProgressIndicator(strokeWidth: 2.5, color: nx.accent),
      ),
    ),
  );

  Widget _buildEmpty(Nx nx, String text) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: ReceiptTile(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      child: Row(
        children: [
          NxIconTile(
            icon: Icons.receipt_long_outlined,
            color: nx.dark ? AppColors.lavender : AppColors.paper,
            size: 38,
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Text(text, style: NxType.body(13.5, color: nx.muted)),
          ),
        ],
      ),
    ),
  );
}

// ── Reminder tile ────────────────────────────────────────────────────────────

class _ReminderTile extends StatelessWidget {
  final ReminderRow row;
  const _ReminderTile({required this.row});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final r = row.receipt;
    final date = context.fmt.dayMonthYear(row.date);
    final line = row.warranty ? l.reminderWarrantyLine(date) : l.reminderReturnLine(date);
    final c = CategoryColors.of(r.category);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Semantics(
        container: true,
        excludeSemantics: true,
        button: true,
        label: '${context.asSent(r.storeName)}, $line, ${(row.days == 0 ? l.today : row.days == 1 ? l.reminderTomorrow : l.reminderDays(row.days))}',
        child: ReceiptTile(
          onTap: () => ReceiptDetailScreen.open(context, r),
          child: Row(children: [
            NxIconTile(icon: categoryIcon(r.category), color: nx.dark && c == AppColors.tide3 ? AppColors.cobaltLight : c, size: 42),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(context.asSent(r.storeName),
                    maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: NxType.body(15, color: nx.text, weight: FontWeight.w700)),
                const SizedBox(height: 2),
                Text(line, maxLines: 2, overflow: TextOverflow.ellipsis, style: NxType.mono(12, color: nx.muted)),
              ]),
            ),
            const SizedBox(width: 8),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 110),
              child: Text((row.days == 0 ? l.today : row.days == 1 ? l.reminderTomorrow : l.reminderDays(row.days)),
                  maxLines: 2, textAlign: TextAlign.end, overflow: TextOverflow.ellipsis,
                  style: NxType.mono(13.5, color: nx.text, weight: FontWeight.w500)),
            ),
          ]),
        ),
      ),
    );
  }
}

// ── Load error ───────────────────────────────────────────────────────────────

class _LoadError extends StatelessWidget {
  final VoidCallback onRetry;
  const _LoadError({required this.onRetry});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    return Semantics(
      liveRegion: true,
      child: NxCard(
        shadow: 0,
        color: nx.card,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.wifi_off_rounded, size: 26, color: nx.danger),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    l.couldNotLoadReceipts,
                    style: NxType.display(16, weight: FontWeight.w700, color: nx.text),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton(
                onPressed: onRetry,
                style: NxButtonStyle.solid(nx, height: 48),
                child: Text(l.retry),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ── Hero chip ────────────────────────────────────────────────────────────────

class _HeroChip extends StatelessWidget {
  final String text;
  final IconData? icon;
  final bool filled;
  final int? maxLines;
  const _HeroChip({required this.text, this.icon, this.filled = false, this.maxLines});

  @override
  Widget build(BuildContext context) => Container(
    // At least 28; two lines when a long Arabic sentence needs them (7.1 #8).
    constraints: const BoxConstraints(minHeight: 28),
    padding: const EdgeInsets.symmetric(horizontal: 12),
    decoration: BoxDecoration(
      color: filled ? AppColors.lime : Colors.transparent,
      borderRadius: BorderRadius.circular(14),
      border: filled ? null : Border.all(color: Colors.white, width: 1.5),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (icon != null) ...[
          Icon(icon, size: 13, color: AppColors.ink),
          const SizedBox(width: 5),
        ],
        Flexible(
          child: Text(
            text,
            maxLines: maxLines,
            style: NxType.body(
              12.5,
              color: filled ? AppColors.ink : Colors.white,
              weight: filled ? FontWeight.w700 : FontWeight.w600,
            ),
          ),
        ),
      ],
    ),
  );
}

// ── Loyalty card ─────────────────────────────────────────────────────────────

class _LoyaltyCard extends StatelessWidget {
  final int points;
  final int thisWeek;
  const _LoyaltyCard({required this.points, required this.thisWeek});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final fg = nx.dark ? Colors.white : AppColors.ink;
    final l = context.l10n;
    final muted = nx.dark ? AppColors.cobaltSoft : AppColors.textMutedLight;
    final chevron = muted;
    return Semantics(
      button: true,
      hint: l.loyaltyCardHint,
      child: NxCard(
      onTap: () => PointsCardsScreen.open(context),
      tilt: -1.5,
      color: nx.dark ? AppColors.cobalt : Colors.white,
      borderColor: AppColors.ink,
      shadowColor: nx.dark ? AppColors.lime : AppColors.ink,
      padding: const EdgeInsetsDirectional.fromSTEB(18, 12, 12, 12),
      // At least 60 high; taller only when large text needs it.
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 60),
        child: Row(
          children: [
            Expanded(
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    l.lifetimePoints.toUpperCase(),
                    style: NxType.label(muted),
                  ),
                  const SizedBox(height: 2),
                  Text.rich(
                    semanticsLabel: context.fmt.pointsSemantics(points),
                    TextSpan(
                      children: [
                        TextSpan(
                          text: formatPoints(points),
                          style: NxType.display(30, color: fg, height: 1, latin: true),
                        ),
                        TextSpan(
                          text: l.pointsUnit(points),
                          style: NxType.body(
                            14,
                            color: fg,
                            weight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(l.lifetimePointsNote, style: NxType.body(12.5, color: muted)),
                ],
              ),
            ),
            if (thisWeek > 0)
              NxStamp(
                value: '+$thisWeek',
                caption: l.stampThisWeek,
                color: nx.dark ? AppColors.lime : AppColors.danger,
              ),
            const SizedBox(width: 8),
            ExcludeSemantics(
              child: Icon(Icons.chevron_right_rounded, size: 20, color: chevron, textDirection: Directionality.of(context)),
            ),
          ],
        ),
      ),
      ),
    );
  }
}

// ── Section head ─────────────────────────────────────────────────────────────

class _SectionHead extends StatelessWidget {
  final String title;
  final String? action;
  final VoidCallback? onAction;
  const _SectionHead({required this.title, this.action, this.onAction});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Expanded(
          child: Text(
            title,
            style: NxType.display(22, color: nx.text, letterSpacing: -0.5),
          ),
        ),
        if (action != null)
          GestureDetector(
            onTap: onAction,
            behavior: HitTestBehavior.opaque, // the padding is tappable too
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 4), // 44pt tap target
              child: NxLinkText(
                action!,
                style: NxType.body(13, color: nx.accent, weight: FontWeight.w700),
                color: nx.accent,
              ),
            ),
          ),
      ],
    );
  }
}

// ── Compact receipt tile ──────────────────────────────────────────────────────

class _CompactReceiptTile extends StatelessWidget {
  final Receipt receipt;
  final bool today;
  const _CompactReceiptTile({required this.receipt, this.today = false});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final d = receipt.date;
    final when = today
        ? '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}'
        : context.fmt.dayMonthYear(d);
    // A POS bill's tax, discount and reward lines are not items: leave them out when the lists line up.
    final lines = receipt.lineItems;
    final n = lines != null && lines.length == receipt.items.length
        ? lines.where((x) => x.kind == null).length
        : receipt.items.length;
    // Own receipts: no time of day (the user didn't pick one), and the tag.
    final ownMeta = [
      if (!today) context.fmt.dayMonthYear(d),
      if (n > 0) l.itemsCount(n),
    ].join(' · ');
    final meta = [
      when,
      if (n > 0) l.itemsCount(n),
      if ((receipt.storePoints?.earned ?? 0) > 0)
        l.pointsShort(receipt.storePoints!.earned, context.ltr('+${receipt.storePoints!.earned}')),
    ].join(' · ');

    final tile = Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: ReceiptTile(
        // Tap anywhere on the tile for the full receipt.
        onTap: () => ReceiptDetailScreen.open(context, receipt),
        child: Row(
          children: [
            NxIconTile(
              icon: categoryIcon(receipt.category),
              color: _tileColor(nx, receipt.category),
              tilt: receipt.storeName.length.isEven ? -4 : 3,
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    context.asSent(receipt.storeName),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: NxType.body(
                      15,
                      color: nx.text,
                      weight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 2),
                  if (receipt.isOwn)
                    Row(children: [
                      OwnReceiptTag(color: nx.text),
                      if (ownMeta.isNotEmpty) ...[
                        const SizedBox(width: 6),
                        Flexible(
                          child: Text(ownMeta,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: NxType.mono(12, color: nx.muted)),
                        ),
                      ],
                    ])
                  else if (receipt.refunded)
                    Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      RefundTag(color: nx.text, full: receipt.fullyRefunded),
                      const SizedBox(height: 4),
                      Text(meta,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: NxType.mono(12, color: nx.muted)),
                    ])
                  else
                    Text(
                      meta,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: NxType.mono(12, color: nx.muted),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Text.rich(
              semanticsLabel: context.fmt.amountSemantics(receipt.spent),
              TextSpan(
                children: [
                  TextSpan(
                    text: formatJd(receipt.spent),
                    style: NxType.mono(
                      17,
                      color: nx.text,
                      weight: FontWeight.w500,
                    ),
                  ),
                  TextSpan(
                    text: l.unitSuffix,
                    style: NxType.mono(12, color: nx.muted),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
    return receipt.isOwn ? MergeSemantics(child: tile) : tile;
  }

  static Color _tileColor(Nx nx, String category) {
    final c = CategoryColors.of(category);
    // The darkest tide blue disappears on dark rows; use a lighter tint there.
    return nx.dark && c == AppColors.tide3 ? AppColors.cobaltLight : c;
  }
}
