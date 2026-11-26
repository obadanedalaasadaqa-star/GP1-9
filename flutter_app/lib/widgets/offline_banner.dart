import 'package:flutter/material.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/l10n.dart';

/// "You're offline" strip shown above lists that come from the phone's cache.
class OfflineBanner extends StatelessWidget {
  final DateTime? savedAt;

  /// What is shown from the cache: "receipts", "trends", "budgets",
  /// "report" or "insight". Each has its own whole sentence (design 6.1 #4).
  final String what;
  const OfflineBanner({super.key, this.savedAt, this.what = 'receipts'});

  /// "just now", "5 min ago", "2 h ago" or "3 d ago".
  static String ago(DateTime t, [AppLocalizations? l10n]) {
    final l = l10n ?? AppStrings.current;
    final d = DateTime.now().difference(t);
    if (d.inMinutes < 1) return l.agoJustNow;
    if (d.inHours < 1) return l.agoMinutes(d.inMinutes);
    if (d.inDays < 1) return l.agoHours(d.inHours);
    return l.agoDays(d.inDays);
  }

  static String _sentence(AppLocalizations l, String what, String when) => switch (what) {
    'trends' => l.offlineTrends(when),
    'budgets' => l.offlineBudgets(when),
    'report' => l.offlineReport(when),
    'insight' => l.offlineInsight(when),
    _ => l.offlineReceipts(when),
  };

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final when = savedAt == null ? '' : l.offlineUpdated(ago(savedAt!, l));
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.amber,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.ink, width: 2),
      ),
      child: Row(
        children: [
          const Icon(Icons.cloud_off_rounded, color: AppColors.ink, size: 18),
          const SizedBox(width: 10),
          Expanded(
            child: Text(_sentence(l, what, when),
              style: NxType.body(12.5, weight: FontWeight.w600,
                color: AppColors.ink, height: 1.35)),
          ),
        ],
      ),
    );
  }
}
