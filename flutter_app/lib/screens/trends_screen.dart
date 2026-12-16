import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../core/api_client.dart';
import '../core/budget_models.dart';
import '../core/comparison_labels.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/money.dart';
import '../core/offline_cache.dart';
import '../core/realtime_service.dart';
import '../core/stats_model.dart';
import '../core/trends.dart';
import '../widgets/budget_bar.dart';
import '../widgets/charts/chart_anim.dart';
import '../widgets/offline_banner.dart';
import 'ai_screen.dart';
import 'budgets_screen.dart';
import 'compare_prices_screen.dart';

/// Trends tab: this month vs last month, the last 6 months, categories,
/// biggest store and average receipt. Uses the same month periods as the
/// Archive, so the totals always match.
class TrendsScreen extends StatefulWidget {
  const TrendsScreen({super.key});
  @override
  State<TrendsScreen> createState() => _TrendsScreenState();
}

class _TrendsScreenState extends State<TrendsScreen> {
  SpendingStats? _stats;
  bool _loading = true;
  String? _error;
  bool _offline = false;     // showing stats saved on the phone
  DateTime? _savedAt;
  int _requestId = 0; // ignores responses older than the latest load
  // This month's budgets (never a list from another month). With no list the
  // card shows a placeholder while a load runs, else a retry row.
  BudgetList? _budgets;
  bool _budgetsLoading = false;
  DateTime? _budgetsSavedAt; // set only when the list came from the phone
  int _budgetsRequestId = 0;
  ValueListenable<int>? _refreshTick; // live receipts / reconnect / resume

  @override
  void initState() {
    super.initState();
    _budgetsLoading = true; // the first frame shows the placeholder, not the retry row
    _load();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_refreshTick == null) {
      _refreshTick = context.read<RealtimeService?>()?.refreshTick;
      _refreshTick?.addListener(_silentLoad);
    }
  }

  @override
  void dispose() {
    _refreshTick?.removeListener(_silentLoad);
    super.dispose();
  }

  void _silentLoad() => _load(silent: true);

  /// [silent]: background refresh (live receipt, reconnect, resume). It never
  /// shows a spinner or a message; a failure keeps what is on screen.
  /// User-started loads (opening the tab, refresh, Retry) show the saved stats
  /// at once if nothing is on screen yet, and refresh numbers in place.
  Future<void> _load({bool silent = false}) async {
    _loadBudgets(silent: silent); // in parallel; never touches the stats states
    final id = ++_requestId;
    final bounds = monthBounds(DateTime.now()); // picks up a month rollover
    if (!silent && _stats == null) {
      final cached = await OfflineCache.loadStats();
      if (!mounted || id != _requestId) return;
      setState(() {
        if (cached != null && _stats == null) {
          _stats = cached; // shown without the banner until we know we're offline
          _loading = false;
        } else if (_stats == null) {
          _loading = true;
        }
        _error = null;
      });
    }
    try {
      final result = await ApiClient.loadStats(bounds);
      if (mounted && id == _requestId) {
        setState(() {
          _stats   = result.stats;
          _offline = result.offline;
          _savedAt = result.savedAt;
          _loading = false;
          _error   = null;
        });
      }
    } catch (e) {
      if (!mounted || id != _requestId) return;
      if (_stats == null) {
        // Nothing to show: the full error screen with Retry.
        setState(() { _error = e.toString(); _loading = false; });
      } else if (!silent) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString())));
      }
    }
  }

  /// The Budgets card's list. Shows the list saved on the phone at once when
  /// nothing is on screen. A failure never shows a SnackBar: it keeps a list
  /// that is on screen, else the card offers a retry. [silent] (background
  /// refresh) never shows the placeholder.
  Future<void> _loadBudgets({bool silent = false}) async {
    final id = ++_budgetsRequestId;
    if (!silent) {
      setState(() => _budgetsLoading = _budgets == null);
    }
    if (_budgets == null) {
      final cached = await OfflineCache.loadBudgets();
      if (!mounted || id != _budgetsRequestId) return;
      if (cached != null && cached.isMonthOf(DateTime.now())) {
        final savedAt = await OfflineCache.budgetsSavedAt();
        if (!mounted || id != _budgetsRequestId) return;
        setState(() {
          _budgets = cached;
          _budgetsSavedAt = savedAt;
          _budgetsLoading = false;
        });
      }
    }
    BudgetsResult? result;
    try {
      result = await ApiClient.loadBudgets();
    } catch (_) {
      result = null;
    }
    if (!mounted || id != _budgetsRequestId) return;
    final fresh = (result != null && result.list.isMonthOf(DateTime.now())) ? result.list : null;
    setState(() {
      if (fresh != null) {
        _budgets = fresh;
        _budgetsSavedAt = result!.offline ? result.savedAt : null;
      } else if (!silent && result != null) {
        // A list from another month (month rollover): its bars must go.
        _budgets = null;
        _budgetsSavedAt = null;
      }
      // Any other failure keeps what is on screen. With no list, ending the
      // load turns the placeholder into the retry row.
      _budgetsLoading = false;
    });
  }

  Future<void> _openBudgets() async {
    await BudgetsScreen.open(context);
    if (mounted) _loadBudgets();
  }

  @override
  Widget build(BuildContext context) {
    final nx    = Nx.of(context);
    final stats = _stats;

    // Trends is an ink page in both modes; its cards follow the mode.
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
      backgroundColor: AppColors.ink,
      body: SafeArea(
        bottom: false,
        child: CustomScrollView(
          slivers: [
            SliverToBoxAdapter(child: _buildHeader()),
            if (_loading)
              SliverToBoxAdapter(child: _buildLoading())
            else if (_error != null || stats == null)
              SliverToBoxAdapter(child: _buildError(nx))
            else if (!stats.hasAnyReceipts)
              SliverToBoxAdapter(child: _buildEmpty())
            else
              SliverToBoxAdapter(child: _buildContent(stats, nx)),
          ],
        ),
      ),
    ),
    );
  }

  // ── Header: title, AI, refresh, offline banner ─────────────────────────────

  Widget _roundIcon(IconData icon, VoidCallback onTap, {bool filled = false}) =>
      Pressable(
        onTap: onTap,
        child: Container(
          width: 44, height: 44,
          decoration: BoxDecoration(
            color: filled ? AppColors.lime : Colors.transparent,
            shape: BoxShape.circle,
            border: Border.all(
              color: filled ? AppColors.lime : Colors.white, width: 2)),
          child: Icon(icon, size: 20,
            color: filled ? AppColors.ink : Colors.white),
        ),
      );

  Widget _buildHeader() => Padding(
    padding: const EdgeInsetsDirectional.fromSTEB(20, 20, 20, 18),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(context.l10n.trendsTitle,
                style: NxType.display(40, color: Colors.white,
                  letterSpacing: -1.8)),
            ),
            Tooltip(
              message: context.l10n.aiInsightsTitle,
              child: _roundIcon(Icons.auto_awesome_rounded,
                () => AiScreen.open(context), filled: true),
            ),
            const SizedBox(width: 8),
            _roundIcon(Icons.refresh_rounded, _load),
          ],
        ),
        if (!_loading && _error == null && _offline) ...[
          const SizedBox(height: 14),
          OfflineBanner(savedAt: _savedAt, what: 'trends'),
        ],
      ],
    ),
  );

  // ── Loading ────────────────────────────────────────────────────────────────

  Widget _buildLoading() => const Padding(
    padding: EdgeInsets.only(top: 60),
    child: Center(
      child: SizedBox(width: 22, height: 22,
        child: CircularProgressIndicator(
          strokeWidth: 2.5, color: AppColors.lime)),
    ),
  );

  // ── Error ──────────────────────────────────────────────────────────────────

  Widget _buildError(Nx nx) => Padding(
    padding: const EdgeInsets.fromLTRB(32, 40, 32, 32),
    child: Column(
      children: [
        const Icon(Icons.wifi_off_rounded, color: AppColors.coral, size: 40),
        const SizedBox(height: 16),
        Text(context.l10n.couldNotLoadTrends,
          style: NxType.display(20, color: Colors.white)),
        const SizedBox(height: 8),
        Text(context.asSent(_error ?? ''), textAlign: TextAlign.center,
          style: NxType.body(13, color: AppColors.textMuted)),
        const SizedBox(height: 24),
        ElevatedButton(
          onPressed: _load,
          style: NxButtonStyle.solid(nx, fill: AppColors.lime,
            text: AppColors.ink, height: 48),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: Text(context.l10n.retry)),
        ),
      ],
    ),
  );

  // ── Empty state ────────────────────────────────────────────────────────────

  Widget _buildEmpty() => Padding(
    padding: const EdgeInsets.fromLTRB(32, 40, 32, 32),
    child: Column(
      children: [
        const NxIconTile(icon: Icons.bar_chart_rounded,
          color: AppColors.lime, size: 64, tilt: -6),
        const SizedBox(height: 18),
        Text(context.l10n.noSpendingYet,
          style: NxType.display(20, color: Colors.white)),
        const SizedBox(height: 8),
        Text(context.l10n.trendsAppearAfter,
          textAlign: TextAlign.center,
          style: NxType.body(13.5, color: AppColors.textMuted, height: 1.6)),
      ],
    ),
  );

  // ── Main content ───────────────────────────────────────────────────────────

  /// Spending up is coral, down is teal (less spending is good); "—"/"0%" muted.
  static Color _changeColor(String change, Nx nx) {
    if (change == '—' || change == '0%') return nx.muted;
    return change.startsWith('−') ? AppColors.teal : nx.danger;
  }

  Widget _chip(String change, Nx nx, {String? suffix}) {
    final color = _changeColor(change, nx);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Text(suffix == null ? context.ltr(change) : '${context.ltr(change)} $suffix',
        style: NxType.body(12, weight: FontWeight.w700, color: color)),
    );
  }

  Widget _card(Nx nx, {required Widget child}) => Container(
    width: double.infinity,
    padding: const EdgeInsetsDirectional.fromSTEB(18, 16, 18, 14),
    decoration: BoxDecoration(
      color: nx.card,
      borderRadius: BorderRadius.circular(18),
      border: nx.dark ? null : Border.all(color: AppColors.ink, width: 2),
    ),
    child: child,
  );

  Widget _sectionTitle(String text, {Widget? trailing}) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Expanded(
          child: Text(text,
            style: NxType.display(22, color: Colors.white, letterSpacing: -0.5)),
        ),
        ?trailing,
      ],
    ),
  );

  Widget _buildContent(SpendingStats stats, Nx nx) {
    final l        = context.l10n;
    final fmt      = context.fmt;
    final current  = stats.current;
    final previous = stats.previous;
    final now      = DateTime.now();
    final isNow    = !now.isBefore(current.from) && now.isBefore(current.to);
    final label    = isNow
        ? l.monthSoFar(fmt.monthLong(current.from.month))
        : fmt.monthYear(current.from);
    final vs       = previous == null
        ? null
        : trendsVsLabel(
            previousMonth: fmt.monthLong(previous.from.month), monthInProgress: isNow,
            l10n: l);
    final change = previous == null
        ? null : formatChange(percentChange(current.total, previous.total), l);

    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(20, 0, 20, 140),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // 1. This month
          Text(label.toUpperCase(),
            style: NxType.label(AppColors.textMuted)),
          const SizedBox(height: 6),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: AlignmentDirectional.centerStart,
                  child: Text.rich(
                    semanticsLabel: fmt.amountSemantics(current.total),
                    TextSpan(children: [
                    TextSpan(text: formatJd(current.total),
                      style: NxType.display(64, color: Colors.white,
                        letterSpacing: -2.5, height: 1, latin: true)),
                    TextSpan(text: l.unitSuffix,
                      style: NxType.display(22, color: AppColors.lime,
                        weight: FontWeight.w700, letterSpacing: 0)),
                  ])),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 10, runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (change != null)
                Transform.rotate(
                  angle: -0.05,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    decoration: BoxDecoration(
                      color: change.startsWith('−') || change == '0%' || change == '—'
                          ? AppColors.lime : AppColors.coral,
                      borderRadius: BorderRadius.circular(16)),
                    child: Text('${context.ltr(change)} $vs',
                      style: NxType.body(12.5, color: AppColors.ink,
                        weight: FontWeight.w700)),
                  ),
                ),
              Text(l.receiptsCount(current.count),
                style: NxType.mono(12.5, color: AppColors.textMuted)),
            ],
          ),
          const SizedBox(height: 22),

          // 2. Last 6 months
          _MonthChart(periods: stats.periods, fmt: fmt),
          const SizedBox(height: 26),

          // Budgets (only for the current month)
          if (isNow) ...[
            if (_budgets != null)
              _buildBudgets(_budgets!, nx)
            else if (_budgetsLoading)
              _buildBudgetsLoading(nx)
            else
              _buildBudgetsRetry(nx),
            const SizedBox(height: 22),
          ],

          // 3. By category
          _sectionTitle(l.byCategory),
          if (isNow && previous != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Text(
                l.monthSoFarVs(fmt.monthLong(current.from.month),
                  trendsVsLabel(previousMonth: fmt.monthLong(previous.from.month),
                    monthInProgress: true, l10n: l)),
                style: NxType.mono(12, color: AppColors.textMuted)),
            ),
          _card(nx, child: Column(
            children: [
              for (final (i, c) in categoryChanges(current, previous).indexed) ...[
                if (i > 0)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 10),
                    child: DashedRule(color: nx.hairline, thickness: 1.5, dash: 3, gap: 3),
                  ),
                Row(
                  children: [
                    Container(
                      width: 12, height: 12,
                      decoration: BoxDecoration(
                        color: CategoryColors.of(c.category),
                        borderRadius: BorderRadius.circular(3),
                        border: Border.all(color: nx.line, width: 1.5)),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(context.asSent(categoryLabel(l, c.category)),
                        style: NxType.body(14.5, weight: FontWeight.w700,
                          color: nx.text)),
                    ),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text('${formatJd(c.current)}${l.unitSuffix}',
                          style: NxType.mono(13.5, color: nx.text,
                            weight: FontWeight.w500)),
                        if (previous != null)
                          Text('${formatJd(c.previous)}${l.unitSuffix}',
                            style: NxType.mono(12, color: nx.muted)),
                      ],
                    ),
                    const SizedBox(width: 10),
                    SizedBox(
                      width: 64,
                      child: Align(
                        alignment: AlignmentDirectional.centerEnd,
                        child: _chip(formatChange(c.pct, l), nx)),
                    ),
                  ],
                ),
              ],
            ],
          )),
          const SizedBox(height: 16),

          // 4. Highlights
          IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Expanded(child: _card(nx, child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _tileTitle(l.biggestStore, nx),
                    Text(context.asSent(current.topStore?.storeName ?? '—'),
                      maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: NxType.display(18, color: nx.text)),
                    const SizedBox(height: 6),
                    Text(
                      current.topStore == null
                          ? l.noReceiptsThisMonth
                          : '${formatJd(current.topStore!.total)}${l.unitSuffix} · '
                            '${l.visitsCount(current.topStore!.count)}',
                      style: NxType.mono(12, color: nx.muted)),
                  ],
                ))),
                const SizedBox(width: 12),
                Expanded(child: _card(nx, child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _tileTitle(l.averageReceipt, nx),
                    Text('${formatJd(current.average)}${l.unitSuffix}',
                      style: NxType.display(18, color: nx.text)),
                    const SizedBox(height: 8),
                    if (previous != null)
                      _chip(formatChange(percentChange(current.average, previous.average), l),
                        nx, suffix: l.vsLastMonth),
                  ],
                ))),
              ],
            ),
          ),
          const SizedBox(height: 16),
          Semantics(
            button: true,
            label: '${l.compareTitle}${l.listSeparator}${l.compareRowLine}',
            excludeSemantics: true,
            onTap: () => _openCompare(context),
            child: Pressable(
              key: const ValueKey('trends-compare-prices'),
              onTap: () => _openCompare(context),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 56),
                child: _card(
                  nx,
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              l.compareTitle,
                              style: NxType.body(
                                15,
                                weight: FontWeight.w700,
                                color: nx.text,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              l.compareRowLine,
                              style: NxType.body(12.5, color: nx.muted),
                            ),
                          ],
                        ),
                      ),
                      Icon(Icons.chevron_right_rounded, color: nx.text),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildBudgets(BudgetList list, Nx nx) {
    final edit = GestureDetector(
      key: const ValueKey('trends-budgets-edit'),
      onTap: _openBudgets,
      behavior: HitTestBehavior.opaque,
      child: Padding(
        // 44pt tap target around the short link.
        padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 6),
        child: NxLinkText(list.budgets.isEmpty ? context.l10n.setUp : context.l10n.edit,
          style: NxType.body(14, weight: FontWeight.w700, color: AppColors.lime),
          color: AppColors.lime),
      ),
    );
    final savedLine = Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Text(context.l10n.savedOnThisPhone,
        style: NxType.mono(12, color: AppColors.textMuted)),
    );
    if (list.budgets.isEmpty) {
      return _card(nx, child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const NxIconTile(icon: Icons.savings_outlined,
                color: AppColors.amber, size: 38),
              const SizedBox(width: 12),
              Expanded(
                child: Text(context.l10n.setMonthlyBudgets,
                  style: NxType.display(16, color: nx.text,
                    weight: FontWeight.w700)),
              ),
              GestureDetector(
                key: const ValueKey('trends-budgets-edit'),
                onTap: _openBudgets,
                behavior: HitTestBehavior.opaque,
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 6),
                  child: NxLinkText(context.l10n.setUp,
                  style: NxType.body(14, weight: FontWeight.w700,
                    color: nx.accent),
                  color: nx.accent),
                ),
              ),
            ],
          ),
          if (_budgetsSavedAt != null) ...[
            const SizedBox(height: 6),
            Text(context.l10n.savedOnThisPhone,
              style: NxType.mono(12, color: nx.muted)),
          ],
        ],
      ));
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _sectionTitle(context.l10n.budgetsTitle, trailing: edit),
        if (_budgetsSavedAt != null) savedLine,
        for (final b in list.budgets)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: _card(nx, child: BudgetBar(status: b)),
          ),
      ],
    );
  }

  /// Same height as two budget cards, so nothing jumps.
  Widget _buildBudgetsLoading(Nx nx) {
    Widget track() => Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: _card(nx, child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(width: 90, height: 12,
            decoration: BoxDecoration(
              color: nx.hairline, borderRadius: BorderRadius.circular(4))),
          const SizedBox(height: 10),
          Container(height: 18,
            decoration: BoxDecoration(
              color: nx.hairline, borderRadius: BorderRadius.circular(9))),
        ],
      )),
    );
    return KeyedSubtree(
      key: const ValueKey('trends-budgets-loading'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _sectionTitle(context.l10n.budgetsTitle),
          track(),
          track(),
        ],
      ),
    );
  }

  Widget _buildBudgetsRetry(Nx nx) =>
      GestureDetector(
        key: const ValueKey('trends-budgets-retry'),
        behavior: HitTestBehavior.opaque,
        onTap: () => _loadBudgets(),
        child: _card(nx, child: Row(
          children: [
            Icon(Icons.refresh_rounded, color: nx.danger, size: 20),
            const SizedBox(width: 12),
            Expanded(
              child: Text(context.l10n.budgetsLoadFailedRetry,
                style: NxType.body(13.5, weight: FontWeight.w600, color: nx.text)),
            ),
          ],
        )),
      );

  Widget _tileTitle(String text, Nx nx) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
    child: Text(text.toUpperCase(), style: NxType.label(nx.muted)),
  );
}

// ── Month bar chart ───────────────────────────────────────────────────────────

class _MonthChart extends StatelessWidget {
  final List<PeriodStats> periods;
  final Fmt fmt;

  const _MonthChart({required this.periods, required this.fmt});

  @override
  Widget build(BuildContext context) {
    const chartHeight = 130.0;
    final maxAmt = periods.fold<double>(0, (m, p) => p.total > m ? p.total : m);

    // Time reads oldest on the left in every language (Q10): the plot and
    // its axis labels are an LTR island; the titles around it mirror.
    return Directionality(
      textDirection: TextDirection.ltr,
      child: Column(
      children: [
        SizedBox(
          height: chartHeight + 28, // value label (12pt mono) + gap above the tallest bar
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              for (var i = 0; i < periods.length; i++)
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.end,
                      children: [
                        Text(formatJd(periods[i].total, decimals: 0),
                          style: NxType.mono(12,
                            weight: FontWeight.w500,
                            color: i == periods.length - 1
                                ? AppColors.lime : Colors.white)),
                        const SizedBox(height: 6),
                        ChartGrow(
                          dataKey: '${periods[i].from}:${periods[i].total}',
                          builder: (context, t) => Container(
                            height: maxAmt == 0
                                ? 0 : chartHeight * t * periods[i].total / maxAmt,
                            decoration: BoxDecoration(
                              color: i == periods.length - 1
                                  ? AppColors.lime : AppColors.lavender,
                              borderRadius: const BorderRadius.vertical(
                                top: Radius.circular(10)),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),
        Container(height: 2, color: Colors.white),
        const SizedBox(height: 8),
        Row(
          children: [
            for (var i = 0; i < periods.length; i++)
              Expanded(
                // One line, shrunk when a long month («أغسطس») is wider than
                // its cell at 320 wide (7.1 #3; never below about 13 pt).
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(fmt.monthShort(periods[i].from.month),
                    key: const ValueKey('trends-axis-label'),
                    textAlign: TextAlign.center,
                    maxLines: 1,
                    softWrap: false,
                    style: NxType.mono(12,
                      weight: i == periods.length - 1 ? FontWeight.w500 : FontWeight.w400,
                      height: fmt.isArabic ? 1.35 : null,
                      color: i == periods.length - 1
                          ? AppColors.lime : AppColors.textMuted)),
                ),
              ),
          ],
        ),
      ],
      ),
    );
  }
}

void _openCompare(BuildContext context) => Navigator.of(
  context,
).push(MaterialPageRoute<void>(builder: (_) => const ComparePricesScreen()));
