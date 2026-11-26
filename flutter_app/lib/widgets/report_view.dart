import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../core/ai_models.dart';
import '../core/api_client.dart';
import '../core/auth_provider.dart';
import '../core/comparison_labels.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/money.dart';
import '../screens/verify_email_screen.dart';
import 'charts/bar_list.dart';
import 'charts/column_chart.dart';
import 'charts/compare_bars.dart';
import 'charts/count_up_text.dart';
import 'charts/donut_chart.dart';
import 'offline_banner.dart';

/// The Report tab: a spending report for 1, 3, 6 or 12 months or chosen
/// dates. Every number comes from the server and is printed with formatJd;
/// the AI only adds the summary. The charts and the counting total are drawn
/// from the same JSON and animate once per period (reduce motion: at once).
/// Can be emailed to the verified address.
class ReportView extends StatefulWidget {
  const ReportView({super.key});

  static const maxDays = 731;

  @override
  State<ReportView> createState() => _ReportViewState();
}

class _ReportViewState extends State<ReportView> with AutomaticKeepAliveClientMixin {
  ReportRequest _request = const ReportRequest(ReportPeriod.oneMonth);
  SpendingReport? _report;
  bool _loading = true;
  String? _error;
  bool _offline = false;
  DateTime? _savedAt;
  bool _emailing = false;
  int _requestId = 0;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final id = ++_requestId;
    setState(() {
      _loading = _report == null;
      _error = null;
    });
    try {
      final result = await ApiClient.loadReport(_request);
      if (!mounted || id != _requestId) return;
      setState(() {
        _report = result.report;
        _offline = result.offline;
        _savedAt = result.savedAt;
        _loading = false;
      });
    } catch (e) {
      if (!mounted || id != _requestId) return;
      setState(() {
        _report = null;
        _loading = false;
        _error = e.toString();
      });
    }
  }

  Future<void> _choose(ReportPeriod period) async {
    if (period == ReportPeriod.custom) {
      final now = DateTime.now();
      final today = DateTime(now.year, now.month, now.day);
      final picked = await showDateRangePicker(
        context: context,
        firstDate: DateTime(2020, 1, 1),
        lastDate: today,
        helpText: context.l10n.chooseReportDates,
        initialDateRange: _request.period == ReportPeriod.custom && _request.from != null
            ? DateTimeRange(start: _request.from!, end: _request.to!)
            : DateTimeRange(start: DateTime(today.year, today.month, 1), end: today),
      );
      if (picked == null || !mounted) return;
      final days = DateTime.utc(picked.end.year, picked.end.month, picked.end.day)
              .difference(DateTime.utc(picked.start.year, picked.start.month, picked.start.day))
              .inDays + 1;
      if (days > ReportView.maxDays) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(context.l10n.reportMaxTwoYears)));
        return;
      }
      setState(() => _request = ReportRequest(ReportPeriod.custom, from: picked.start, to: picked.end));
    } else {
      setState(() => _request = ReportRequest(period));
    }
    _report = null; // another period: never show the old numbers under it
    await _load();
  }

  Future<void> _email() async {
    setState(() => _emailing = true);
    final messenger = ScaffoldMessenger.of(context);
    // The app's own "sent" text (Q-S1): the server's message is not shown.
    final email = context.read<AuthProvider>().user?.email ?? '';
    final sent = context.l10n.reportSentTo(context.ltr(email));
    try {
      await ApiClient.emailReport(_request);
      messenger.showSnackBar(SnackBar(content: Text(sent)));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.toString())));
    } finally {
      if (mounted) setState(() => _emailing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final c = _C(Nx.of(context).dark);
    final report = _report;

    return RefreshIndicator(
      color: AppColors.ink,
      backgroundColor: AppColors.lime,
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsetsDirectional.fromSTEB(20, 16, 20, 40),
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final p in ReportPeriod.values)
                ChoiceChip(
                  label: Text(p.chipLabel(context.l10n)),
                  selected: _request.period == p,
                  onSelected: (_) => _choose(p),
                  selectedColor: c.dark ? AppColors.lime : AppColors.ink,
                  backgroundColor: c.surface,
                  side: BorderSide(
                    color: _request.period == p
                        ? (c.dark ? AppColors.lime : AppColors.ink) : c.border,
                    width: 2),
                  shape: const StadiumBorder(),
                  labelStyle: NxType.body(13.5, weight: FontWeight.w700,
                    color: _request.period == p
                        ? (c.dark ? AppColors.ink : Colors.white) : c.primary),
                  showCheckmark: false,
                ),
            ],
          ),
          const SizedBox(height: 16),
          if (_loading)
            Padding(
              padding: const EdgeInsets.only(top: 40),
              child: Center(child: SizedBox(width: 22, height: 22,
                child: CircularProgressIndicator(strokeWidth: 2.5, color: c.primary))),
            )
          else if (report == null)
            _errorBox(c)
          else
            ..._content(report, c),
        ],
      ),
    );
  }

  Widget _errorBox(_C c) => Padding(
    padding: const EdgeInsets.only(top: 24),
    child: Column(children: [
      Text(context.l10n.reportLoadFailed, style: NxType.body(14, weight: FontWeight.w400, color: c.primary)),
      if (_error != null) ...[
        const SizedBox(height: 6),
        Text(context.asSent(_error!), textAlign: TextAlign.center, style: NxType.body(12.5, weight: FontWeight.w400, color: c.dark ? c.muted : AppColors.ink)),
      ],
      const SizedBox(height: 8),
      TextButton(
        onPressed: _load,
        style: TextButton.styleFrom(foregroundColor: c.primary),
        child: Text(context.l10n.tryAgain),
      ),
    ]),
  );

  List<Widget> _content(SpendingReport r, _C c) {
    final user = context.watch<AuthProvider>().user;
    final l = context.l10n;
    final fmt = context.fmt;
    final arabic = context.isArabic;
    final verified = user?.emailVerified ?? false;
    final empty = r.totals.receipts == 0;
    final diff = r.comparison.difference;

    return [
      if (_offline) ...[
        OfflineBanner(savedAt: _savedAt, what: 'report'),
        const SizedBox(height: 12),
      ],
      // 1. Range
      Text(reportRangeLabel(r.range, l),
        style: NxType.display(26, color: c.primary, letterSpacing: -0.8)),
      const SizedBox(height: 2),
      // On the pink page the grey caption was 3.3:1; ink reads at 9:1.
      Text(reportComparedWith(r.range, r.previous, l), style: NxType.body(13, weight: FontWeight.w600, color: c.dark ? c.muted : AppColors.ink)),
      const SizedBox(height: 16),

      // 2. AI summary
      _card(c, child: _aiSummary(r.ai, c)),
      const SizedBox(height: 16),

      if (empty)
        _card(c, child: Text(l.reportNoReceipts,
          style: NxType.body(14, weight: FontWeight.w400, color: c.primary)))
      else ...[
        // 3. Totals (counts up once)
        _card(c, child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          CountUpText(r.totals.total, key: ValueKey('total-${_request.cacheKey}'),
            style: NxType.display(40, color: c.primary, letterSpacing: -1.5)),
          const SizedBox(height: 6),
          Text(l.reportTotalsLine(l.receiptsCount(r.totals.receipts),
              '${formatJd(r.totals.average)}${l.unitSuffix}'),
            style: NxType.body(13, weight: FontWeight.w400, color: c.muted)),
        ])),
        const SizedBox(height: 16),

        // 4. Comparison: two bars, the exact numbers stay as rows below
        _card(c, key: const ValueKey('report-compare'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.reportThisVsBefore, c),
          CompareBars(
            key: ValueKey('compare-${_request.cacheKey}'),
            aLabel: l.reportThisPeriod, aValue: r.totals.total,
            bLabel: l.reportBefore, bValue: r.comparison.previousTotal,
            showValues: false, showChange: false,
          ),
          const SizedBox(height: 12),
          _row(l.reportPreviousTotal, '${formatJd(r.comparison.previousTotal)}${l.unitSuffix}', c),
          _row(l.reportDifference,
            '${context.ltr('${diff > 0 ? '+' : diff < 0 ? '−' : ''}${formatJd(diff.abs())}')}${l.unitSuffix}', c),
          _row(l.reportChange, context.ltr(r.comparison.changeLabelFor(l)), c),
        ])),
        const SizedBox(height: 16),

        // 5. Categories: donut + one legend row per category
        _card(c, key: const ValueKey('report-donut'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.byCategory, c),
          Center(
            child: DonutChart(
              key: ValueKey('donut-${_request.cacheKey}'),
              slices: [
                for (final cat in r.byCategory)
                  DonutSlice(categoryLabel(l, cat.category), cat.total, CategoryColors.of(cat.category)),
              ],
              center: Text(
                l.categoriesCount(r.byCategory.length),
                style: NxType.body(12, weight: FontWeight.w600, color: c.muted)),
            ),
          ),
          const SizedBox(height: 16),
          for (final cat in r.byCategory) ...[
            Row(children: [
              Container(width: 10, height: 10,
                decoration: BoxDecoration(color: CategoryColors.of(cat.category), shape: BoxShape.circle)),
              const SizedBox(width: 10),
              Expanded(child: Text(context.asSent(categoryLabel(l, cat.category)), style: NxType.body(13.5, weight: FontWeight.w400, color: c.primary))),
              Text('${formatJd(cat.total)}${l.unitSuffix}', style: NxType.body(13.5, weight: FontWeight.w400, color: c.primary)),
              const SizedBox(width: 10),
              SizedBox(width: 40, child: Text('${cat.sharePercent}%', textAlign: TextAlign.end,
                style: NxType.body(12.5, weight: FontWeight.w400, color: c.muted))),
            ]),
            Padding(
              padding: const EdgeInsetsDirectional.only(start: 20, top: 2, bottom: 10),
              child: Text(l.receiptsCount(cat.receipts),
                style: NxType.body(11.5, weight: FontWeight.w400, color: c.muted)),
            ),
          ],
        ])),
        const SizedBox(height: 16),

        // 6. Months: columns (the month in progress in gold), then the rows
        _card(c, key: const ValueKey('report-months'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.byMonth, c),
          ColumnChart(
            key: ValueKey('months-${_request.cacheKey}'),
            items: [
              for (final m in r.byMonth)
                ColumnItem(fmt.monthKeyShort(m.month), m.total, formatJd(m.total, decimals: 0), highlight: m.partial),
            ],
          ),
          const SizedBox(height: 14),
          for (final m in r.byMonth)
            _row('${arabic ? fmt.monthKeyYear(m.month) : m.label}${m.partial ? l.soFarSuffix : ''}',
              '${formatJd(m.total)}${l.unitSuffix}', c),
        ])),
        const SizedBox(height: 16),

        // 7. Stores (bars) and biggest receipts
        _card(c, key: const ValueKey('report-stores'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.topStores, c),
          BarList(
            key: ValueKey('stores-${_request.cacheKey}'),
            items: [
              for (final s in r.topStores) BarItem(s.storeName, s.total, '${formatJd(s.total)}${l.unitSuffix}'),
            ],
          ),
          const SizedBox(height: 12),
          _title(l.biggestReceipts, c),
          for (final b in r.biggestReceipts)
            _row('${fmt.dayMonth(b.date)} · ${context.asSent(b.storeName)} · '
                '${context.asSent(categoryLabel(l, b.category))}',
              '${formatJd(b.total)}${l.unitSuffix}', c),
        ])),
      ],
      const SizedBox(height: 20),

      // 8. Email
      SizedBox(
        width: double.infinity,
        child: OutlinedButton.icon(
          onPressed: _offline || _emailing
              ? null
              : verified ? _email : () => VerifyEmailScreen.open(context),
          icon: _emailing
              ? const SizedBox(width: 16, height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
              : const Icon(Icons.mail_outline_rounded),
          label: Text(verified ? l.emailMeReport : l.verifyToGetReports),
          style: OutlinedButton.styleFrom(
            backgroundColor: c.dark ? AppColors.lime : AppColors.ink,
            foregroundColor: c.dark ? AppColors.ink : Colors.white,
            disabledBackgroundColor: (c.dark ? AppColors.lime : AppColors.ink)
                .withValues(alpha: 0.4),
            side: BorderSide.none,
            minimumSize: const Size(0, 54),
            textStyle: NxType.body(15, weight: FontWeight.w700),
            shape: const StadiumBorder(),
          ),
        ),
      ),
    ];
  }

  Widget _aiSummary(ReportAi ai, _C c) {
    final l = context.l10n;
    final header = Text(l.aiSummary, style: NxType.mono(12, color: c.muted, weight: FontWeight.w500));
    final Widget body = switch (ai.status) {
      ReportAiStatus.ready => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(ai.headline, style: NxType.display(19, color: c.primary,
            weight: FontWeight.w700, height: 1.25, letterSpacing: -0.3)),
          const SizedBox(height: 8),
          Text(ai.narrative, style: NxType.body(13.5, weight: FontWeight.w400, color: c.primary, height: 1.5)),
          const SizedBox(height: 10),
          for (final tip in ai.tips)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Container(
                  margin: const EdgeInsets.only(top: 1),
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(
                    color: c.dark ? AppColors.lime : AppColors.ink,
                    borderRadius: BorderRadius.circular(5)),
                  child: Text(l.tip, style: NxType.mono(12,
                    color: c.dark ? AppColors.ink : Colors.white,
                    weight: FontWeight.w500, letterSpacing: 1)),
                ),
                const SizedBox(width: 8),
                Expanded(child: Text(tip, style: NxType.body(13, weight: FontWeight.w400, color: c.primary, height: 1.45))),
              ]),
            ),
          const SizedBox(height: 4),
          Text(l.aiGeneratedNumbersByNexus,
            style: NxType.body(11.5, weight: FontWeight.w400, color: c.muted)),
        ]),
      ReportAiStatus.notEnoughData => Text(
          l.reportAiAfter(ai.minReceipts),
          style: NxType.body(13.5, weight: FontWeight.w400, color: c.muted)),
      ReportAiStatus.unavailable => Text(context.asSent(ai.error ?? l.aiSummaryUnavailable),
          style: NxType.body(13.5, weight: FontWeight.w400, color: c.muted)),
    };
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [header, const SizedBox(height: 12), body]);
  }

  Widget _card(_C c, {Key? key, required Widget child}) => Container(
    key: key,
    width: double.infinity,
    padding: const EdgeInsetsDirectional.fromSTEB(20, 18, 20, 16),
    decoration: BoxDecoration(
      color: c.surface,
      borderRadius: BorderRadius.circular(18),
      border: c.dark ? null : Border.all(color: c.border, width: 2),
    ),
    child: child,
  );

  Widget _title(String text, _C c) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Text(text, style: NxType.display(18, color: c.primary, weight: FontWeight.w700, letterSpacing: -0.3)),
  );

  Widget _row(String label, String value, _C c) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Expanded(child: Text(label, style: NxType.body(13.5, weight: FontWeight.w400, color: c.primary))),
      const SizedBox(width: 12),
      Text(value, style: NxType.mono(13, weight: FontWeight.w500, color: c.primary)),
    ]),
  );
}

class _C {
  final bool dark;
  final Color surface, border, primary, muted;
  _C(bool isDark)
      : dark = isDark,
        surface = isDark ? AppColors.surface : Colors.white,
        border = isDark ? AppColors.border : AppColors.ink,
        primary = isDark ? AppColors.textPrimary : AppColors.textPrimaryLight,
        muted = isDark ? AppColors.textMuted : AppColors.textMutedLight;
}
