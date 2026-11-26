import 'dart:math' as math;

import 'package:fl_chart/fl_chart.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/constants.dart';
import '../../core/design.dart';
import '../../core/l10n.dart';
import '../../core/theme_provider.dart';
import 'chart_anim.dart';

/// One column: [topLabel] above it, [label] (short month) below it.
/// [highlight] (the month in progress) is cobalt (lime on ink).
class ColumnItem {
  final String label;
  final double value;
  final String topLabel;
  final bool highlight;

  const ColumnItem(this.label, this.value, this.topLabel, {this.highlight = false});
}

/// Vertical columns that grow once. Over 12 columns, each is 28 px wide and
/// the chart scrolls sideways. Labels are plain Text rows above and below
/// the chart, one cell per column, shrunk to fit instead of overflowing.
///
/// Time reads oldest on the left in every language, so the chart is an LTR
/// island (design 3.4). In Arabic (from the locale, not `Directionality`)
/// every cell is at least [minArabicCell] wide; when they don't fit, the
/// chart scrolls and opens on the newest month (design 4.10, fix #15).
/// [fitAll] (the PDF, which can't scroll): never scroll; every column gets
/// an equal share of the width and the labels shrink to fit.
class ColumnChart extends StatelessWidget {
  static const columnWidth = 28.0;
  static const chartHeight = 110.0;
  static const minArabicCell = 44.0;

  final List<ColumnItem> items;
  final bool fitAll;

  const ColumnChart({super.key, required this.items, this.fitAll = false});

  @override
  Widget build(BuildContext context) {
    if (items.isEmpty) return const SizedBox.shrink();
    final isDark = context.watch<ThemeProvider>().isDark;
    final textMuted = isDark ? AppColors.textMuted : AppColors.textMutedLight;
    var maxY = items.fold<double>(0, (m, i) => math.max(m, i.value));
    if (maxY <= 0) maxY = 1;
    final scrolls = items.length > 12;

    Widget content(double width) {
      final cellWidth = width / items.length;
      Widget labels(String Function(ColumnItem) text, double fontSize, {bool bold = false}) => Row(
        children: [
          for (final i in items)
            SizedBox(
              width: cellWidth,
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: Text(text(i), maxLines: 1,
                  style: NxType.body(fontSize, weight: bold ? FontWeight.w700 : FontWeight.w400, color: i.highlight ? (Theme.of(context).brightness == Brightness.dark ? AppColors.lime : AppColors.cobalt) : textMuted)),
              ),
            ),
        ],
      );
      return SizedBox(
        width: width,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            labels((i) => i.topLabel, 9.5, bold: true),
            const SizedBox(height: 4),
            SizedBox(
              height: chartHeight,
              child: ChartGrow(
                dataKey: Object.hashAll(items.map((i) => Object.hash(i.label, i.value))),
                builder: (context, t) => BarChart(
                  BarChartData(
                    alignment: BarChartAlignment.spaceAround,
                    minY: 0,
                    maxY: maxY,
                    titlesData: const FlTitlesData(show: false),
                    gridData: const FlGridData(show: false),
                    borderData: FlBorderData(show: false),
                    barTouchData: BarTouchData(enabled: false),
                    barGroups: [
                      for (var k = 0; k < items.length; k++)
                        BarChartGroupData(x: k, barRods: [
                          BarChartRodData(
                            toY: items[k].value * t,
                            width: math.min(cellWidth * 0.6, 18),
                            color: items[k].highlight
                                ? (Theme.of(context).brightness == Brightness.dark ? AppColors.lime : AppColors.cobalt)
                                : AppColors.lavender,
                            borderRadius: const BorderRadius.vertical(top: Radius.circular(5)),
                          ),
                        ]),
                    ],
                  ),
                  duration: Duration.zero,
                ),
              ),
            ),
            const SizedBox(height: 6),
            labels((i) => i.label, 9.5),
          ],
        ),
      );
    }

    final arabic = context.isArabic;
    final Widget chart;
    if (fitAll) {
      chart = LayoutBuilder(builder: (context, c) => content(c.maxWidth));
    } else if (!arabic) {
      chart = scrolls
          ? SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: content(items.length * columnWidth),
            )
          : LayoutBuilder(builder: (context, c) => content(c.maxWidth));
    } else {
      chart = LayoutBuilder(builder: (context, c) {
        final minWidth = items.length * minArabicCell;
        if (minWidth <= c.maxWidth) return content(c.maxWidth);
        return SingleChildScrollView(
          key: const ValueKey('column-chart-scroll'),
          scrollDirection: Axis.horizontal,
          // Inside the LTR island: starts at the right end, on the newest month.
          reverse: true,
          child: content(minWidth),
        );
      });
    }

    return Semantics(
      label: items.map((i) => '${i.label} ${i.topLabel}').join(', '),
      child: ExcludeSemantics(
        child: Directionality(textDirection: TextDirection.ltr, child: chart),
      ),
    );
  }
}
