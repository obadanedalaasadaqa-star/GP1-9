// Words that say what a change is compared with, so "−43%" on Trends and
// "+8%" in the Report never look like they contradict each other.
import 'ai_models.dart';
import 'formatting.dart';
import 'l10n.dart';

/// Suffix of the Trends "This month" chip. While the month is in progress the
/// comparison is with the whole previous month: "vs all of October".
/// Arabic joins the preposition: «مقارنة بأكتوبر».
String trendsVsLabel({required String previousMonth, required bool monthInProgress,
    AppLocalizations? l10n}) {
  final l = l10n ?? AppStrings.current;
  return monthInProgress ? l.trendsVsAllOf(previousMonth) : l.trendsVs(previousMonth);
}

/// A report range label: the server's English label, or in Arabic one built
/// from the machine dates (the server labels stay English, plan 3.4).
String reportRangeLabel(ReportRange r, [AppLocalizations? l10n]) {
  final l = l10n ?? AppStrings.current;
  if (l.localeName != 'ar') return r.label;
  final a = DateTime.tryParse(r.from);
  final b = DateTime.tryParse(r.to);
  if (a == null || b == null) return r.label;
  return Fmt(l).range(DateTime(a.year, a.month, a.day), DateTime(b.year, b.month, b.day));
}

/// The subtitle under the Report title: which dates the report compares with.
/// Presets compare with the same days N months earlier; a custom range with
/// the same number of days right before it.
String reportComparedWith(ReportRange range, ReportRange previous, [AppLocalizations? l10n]) {
  final l = l10n ?? AppStrings.current;
  final why = switch (range.period) {
    '1m' => l.reportWhy1m,
    '3m' => l.reportWhy3m,
    '6m' => l.reportWhy6m,
    '1y' => l.reportWhy1y,
    _ => range.days == 1 ? l.reportWhyDayBefore : l.reportWhyDaysBefore(range.days),
  };
  return l.reportComparedWith(reportRangeLabel(previous, l), why);
}
