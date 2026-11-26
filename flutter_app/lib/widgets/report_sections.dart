import 'package:flutter/material.dart';
import '../core/ai_models.dart';
import '../core/comparison_labels.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/money.dart';
import 'charts/bar_list.dart';
import 'charts/column_chart.dart';
import 'charts/compare_bars.dart';
import 'charts/count_up_text.dart';
import 'charts/donut_chart.dart';

/// The blocks of a spending report, in order. The Report tab stacks them with
/// a 16 gap; the PDF (report_pdf.dart) captures each one as its own image, so
/// a page never splits a card.
enum ReportSectionKind { title, ai, empty, totals, compare, categories, months, stores, receipts }

/// The sections [r] shows: the range title and the AI card always; then the
/// "no receipts" card, or the six number cards.
List<ReportSectionKind> reportSectionKinds(SpendingReport r) => r.totals.receipts == 0
    ? const [ReportSectionKind.title, ReportSectionKind.ai, ReportSectionKind.empty]
    : const [
        ReportSectionKind.title, ReportSectionKind.ai, ReportSectionKind.totals, ReportSectionKind.compare,
        ReportSectionKind.categories, ReportSectionKind.months, ReportSectionKind.stores,
        ReportSectionKind.receipts,
      ];

/// One block of the report. Every number comes from the server and is printed
/// with formatJd; the AI only adds the summary. Colours follow the nearest
/// Theme, so the PDF can draw it light whatever the app theme is.
/// [cacheKey]: the request's key, so the charts and the counting total
/// animate once per period.
/// [forPrint]: drawn for the PDF (report_pdf.dart): the months chart shows
/// every month without scrolling, and the donut sits beside its legend.
class ReportSection extends StatelessWidget {
  final SpendingReport report;
  final ReportSectionKind kind;
  final String cacheKey;
  final bool forPrint;

  const ReportSection({super.key, required this.report, required this.kind, required this.cacheKey,
      this.forPrint = false});

  @override
  Widget build(BuildContext context) {
    final c = ReportColors(Nx.of(context).dark);
    final r = report;
    final l = context.l10n;
    final fmt = context.fmt;

    switch (kind) {
      // 1. Range
      // (The PDF prints the range in its header on every page, so not again here.)
      case ReportSectionKind.title:
        return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (!forPrint) ...[
            Text(reportRangeLabel(r.range, l),
              style: NxType.display(26, color: c.primary, letterSpacing: -0.8)),
            const SizedBox(height: 2),
          ],
          // On the pink page the grey caption was 3.3:1; ink reads at 9:1.
          Text(reportComparedWith(r.range, r.previous, l), style: NxType.body(13, weight: FontWeight.w600, color: c.dark ? c.muted : AppColors.ink)),
        ]);

      // 2. AI summary
      case ReportSectionKind.ai:
        return _card(c, child: _aiSummary(context, r.ai, c));

      case ReportSectionKind.empty:
        return _card(c, child: Text(l.reportNoReceipts,
          style: NxType.body(14, weight: FontWeight.w400, color: c.primary)));

      // 3. Totals (counts up once)
      case ReportSectionKind.totals:
        return _card(c, child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          CountUpText(r.totals.total, key: ValueKey('total-$cacheKey'), suffix: l.unitSuffix,
            style: NxType.display(40, color: c.primary, letterSpacing: -1.5)),
          const SizedBox(height: 6),
          Text(l.reportTotalsLine(l.receiptsCount(r.totals.receipts),
              '${formatJd(r.totals.average)}${l.unitSuffix}'),
            style: NxType.body(13, weight: FontWeight.w400, color: c.muted)),
        ]));

      // 4. Comparison: two bars, the exact numbers stay as rows below
      case ReportSectionKind.compare:
        final diff = r.comparison.difference;
        return _card(c, key: const ValueKey('report-compare'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.reportThisVsBefore, c),
          CompareBars(
            key: ValueKey('compare-$cacheKey'),
            aLabel: l.reportThisPeriod, aValue: r.totals.total,
            bLabel: l.reportBefore, bValue: r.comparison.previousTotal,
            showValues: false, showChange: false,
          ),
          const SizedBox(height: 12),
          _row(l.reportPreviousTotal, '${formatJd(r.comparison.previousTotal)}${l.unitSuffix}', c),
          _row(l.reportDifference,
            '${context.ltr('${diff > 0 ? '+' : diff < 0 ? '−' : ''}${formatJd(diff.abs())}')}${l.unitSuffix}', c),
          _row(l.reportChange, context.ltr(r.comparison.changeLabelFor(l)), c),
        ]));

      // 5. Categories: donut + one legend row per category. Stacked on the
      // phone; side by side in the PDF, where the card is wide enough.
      case ReportSectionKind.categories:
        final donut = DonutChart(
          key: ValueKey('donut-$cacheKey'),
          slices: [
            for (final cat in r.byCategory)
              DonutSlice(categoryLabel(l, cat.category), cat.total, CategoryColors.of(cat.category)),
          ],
          center: Text(
            l.categoriesCount(r.byCategory.length),
            style: NxType.body(12, weight: FontWeight.w600, color: c.muted)),
        );
        final legend = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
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
        ]);
        return _card(c, key: const ValueKey('report-donut'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.byCategory, c),
          if (forPrint)
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              donut,
              const SizedBox(width: 16),
              Expanded(child: legend),
            ])
          else ...[
            Center(child: donut),
            const SizedBox(height: 16),
            legend,
          ],
        ]));

      // 6. Months: columns (the month in progress in gold), then the rows
      case ReportSectionKind.months:
        final arabic = context.isArabic;
        return _card(c, key: const ValueKey('report-months'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.byMonth, c),
          ColumnChart(
            key: ValueKey('months-$cacheKey'),
            // Paper can't scroll: every month fits (Arabic labels shrink a little).
            fitAll: forPrint,
            items: [
              for (final m in r.byMonth)
                ColumnItem(fmt.monthKeyShort(m.month), m.total, formatJd(m.total, decimals: 0), highlight: m.partial),
            ],
          ),
          const SizedBox(height: 14),
          for (final m in r.byMonth)
            _row('${arabic ? fmt.monthKeyYear(m.month) : m.label}${m.partial ? l.soFarSuffix : ''}',
              '${formatJd(m.total)}${l.unitSuffix}', c),
        ]));

      // 7. Stores (bars)
      case ReportSectionKind.stores:
        return _card(c, key: const ValueKey('report-stores'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.topStores, c),
          BarList(
            key: ValueKey('stores-$cacheKey'),
            items: [
              for (final s in r.topStores) BarItem(s.storeName, s.total, '${formatJd(s.total)}${l.unitSuffix}'),
            ],
          ),
        ]));

      // 8. Biggest receipts
      case ReportSectionKind.receipts:
        return _card(c, key: const ValueKey('report-receipts'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _title(l.biggestReceipts, c),
          for (final b in r.biggestReceipts)
            _row('${fmt.dayMonth(b.date)} · ${context.asSent(b.storeName)} · '
                '${context.asSent(categoryLabel(l, b.category))}',
              '${formatJd(b.total)}${l.unitSuffix}', c),
        ]));
    }
  }

  Widget _aiSummary(BuildContext context, ReportAi ai, ReportColors c) {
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

  Widget _card(ReportColors c, {Key? key, required Widget child}) => Container(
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

  Widget _title(String text, ReportColors c) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Text(text, style: NxType.display(18, color: c.primary, weight: FontWeight.w700, letterSpacing: -0.3)),
  );

  Widget _row(String label, String value, ReportColors c) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Expanded(child: Text(label, style: NxType.body(13.5, weight: FontWeight.w400, color: c.primary))),
      const SizedBox(width: 12),
      Text(value, style: NxType.mono(13, weight: FontWeight.w500, color: c.primary)),
    ]),
  );
}

/// The report's colours for light or dark.
class ReportColors {
  final bool dark;
  final Color surface, border, primary, muted;
  ReportColors(bool isDark)
      : dark = isDark,
        surface = isDark ? AppColors.surface : Colors.white,
        border = isDark ? AppColors.border : AppColors.ink,
        primary = isDark ? AppColors.textPrimary : AppColors.textPrimaryLight,
        muted = isDark ? AppColors.textMuted : AppColors.textMutedLight;
}
