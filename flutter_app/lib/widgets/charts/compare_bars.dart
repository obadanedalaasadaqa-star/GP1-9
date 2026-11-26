import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../../core/constants.dart';
import '../../core/design.dart';
import '../../core/l10n.dart';
import '../../core/money.dart';
import '../../core/theme_provider.dart';
import 'bar_list.dart';

/// "New" for 'new', a real minus sign for '-8%'; other values unchanged.
/// [change] is the server's machine string (`new`, `+12%`, `-8%`, `0%`);
/// only the shown text is translated.
String compareChangeText(AppLocalizations l, String change) =>
    change == 'new' ? l.compareChangeNew : change.startsWith('-') ? '−${change.substring(1)}' : change;

/// Two bars on the same scale: period A (cobalt) and period B (muted), with
/// optional values and a change chip (up is alert, down is mint, as on Trends).
class CompareBars extends StatelessWidget {
  final String aLabel;
  final double aValue;
  final String bLabel;
  final double bValue;
  final String? change;
  final bool showValues;
  final bool showChange;

  const CompareBars({
    super.key,
    required this.aLabel,
    required this.aValue,
    required this.bLabel,
    required this.bValue,
    this.change,
    this.showValues = true,
    this.showChange = true,
  });

  @override
  Widget build(BuildContext context) {
    final isDark = context.watch<ThemeProvider>().isDark;
    final textMuted = isDark ? AppColors.textMuted : AppColors.textMutedLight;
    final l = context.l10n;
    final c = change;
    final chip = showChange && c != null && c != 'none';
    final text = chip ? compareChangeText(l, c) : '';
    // Colour from the machine value, never from the shown text.
    final color = !chip || c == '0%'
        ? textMuted
        : c.startsWith('-') ? AppColors.mint : AppColors.alert;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        BarList(
          showValues: showValues,
          items: [
            BarItem(aLabel, aValue, '${formatJd(aValue)}${l.unitSuffix}', color: Theme.of(context).brightness == Brightness.dark
                ? AppColors.cobaltLight : AppColors.cobalt),
            BarItem(bLabel, bValue, '${formatJd(bValue)}${l.unitSuffix}', color: textMuted.withValues(alpha: 0.6)),
          ],
        ),
        if (chip) ...[
          const SizedBox(height: 6),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(20),
            ),
            // A signed number: left to right in Arabic too.
            child: Text(text,
              textDirection: c == 'new' ? null : TextDirection.ltr,
              style: NxType.body(11.5, weight: FontWeight.w700, color: color)),
          ),
        ],
      ],
    );
  }
}
