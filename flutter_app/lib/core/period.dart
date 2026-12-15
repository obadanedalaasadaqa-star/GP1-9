import 'formatting.dart';
import 'l10n.dart';

enum PeriodType { day, week, month, year, custom }

/// A time window for filtering receipts: [start] inclusive, [end] exclusive,
/// both at local midnight. Weeks run Sunday → Saturday.
class Period {
  final PeriodType type;
  final DateTime start;
  final DateTime end;

  const Period._(this.type, this.start, this.end);

  /// The period of [type] that contains [date] (custom falls back to the month).
  factory Period.containing(PeriodType type, DateTime date) {
    final d = DateTime(date.year, date.month, date.day);
    switch (type) {
      case PeriodType.day:
        return Period._(type, d, DateTime(d.year, d.month, d.day + 1));
      case PeriodType.week:
        final s = DateTime(d.year, d.month, d.day - d.weekday % 7);
        return Period._(type, s, DateTime(s.year, s.month, s.day + 7));
      case PeriodType.month:
      case PeriodType.custom:
        return Period._(PeriodType.month,
          DateTime(d.year, d.month), DateTime(d.year, d.month + 1));
      case PeriodType.year:
        return Period._(type, DateTime(d.year), DateTime(d.year + 1));
    }
  }

  /// A custom range covering [first] through [last], both days included.
  factory Period.custom(DateTime first, DateTime last) => Period._(
    PeriodType.custom,
    DateTime(first.year, first.month, first.day),
    DateTime(last.year, last.month, last.day + 1),
  );

  /// The same kind of period moved [steps] forward (or back if negative).
  /// Custom ranges are not navigable and are returned unchanged.
  Period shift(int steps) {
    switch (type) {
      case PeriodType.day:
        return Period.containing(type,
          DateTime(start.year, start.month, start.day + steps));
      case PeriodType.week:
        return Period.containing(type,
          DateTime(start.year, start.month, start.day + 7 * steps));
      case PeriodType.month:
        return Period.containing(type,
          DateTime(start.year, start.month + steps));
      case PeriodType.year:
        return Period.containing(type, DateTime(start.year + steps));
      case PeriodType.custom:
        return this;
    }
  }

  /// The last day included in the period.
  DateTime get lastDay => DateTime(end.year, end.month, end.day - 1);

  /// Whether the next period would start in the future relative to [now].
  bool isLatest(DateTime now) => end.isAfter(now);

  /// This period, or the one containing [now] if it was the latest at [checked] and no longer is
  /// (the day, month or year turned). A custom range and a period the user went back to stay.
  Period rolledOver(DateTime checked, DateTime now) =>
      type != PeriodType.custom && isLatest(checked) && !isLatest(now) ? Period.containing(type, now) : this;

  /// "Today", "Sun, 8 Nov 2026", "1 – 7 Nov 2026", "November 2026", "2026"
  /// in [l10n]'s language (default: the app's current language).
  String label(DateTime now, [AppLocalizations? l10n]) {
    final l = l10n ?? AppStrings.current;
    final f = Fmt(l);
    switch (type) {
      case PeriodType.day:
        final today = DateTime(now.year, now.month, now.day);
        if (start == today) return l.today;
        if (start == DateTime(today.year, today.month, today.day - 1)) {
          return l.yesterday;
        }
        return f.weekdayDate(start);
      case PeriodType.week:
      case PeriodType.custom:
        return f.range(start, lastDay);
      case PeriodType.month:
        return f.monthYear(start);
      case PeriodType.year:
        return '${start.year}';
    }
  }
}
