// The only place for month and weekday names and date patterns. The names
// come from the ARB files (`month{n}Short/Long`, `weekday{n}Short/Long`), so
// English stays byte-identical to the old per-screen tables and Arabic uses
// the Gregorian month names (Q11). Digits are always 0–9 (Q2).
import 'package:flutter/widgets.dart';

import 'l10n.dart';
import 'money.dart';

extension FmtContext on BuildContext {
  /// Dates, amounts and points in this context's language.
  Fmt get fmt => Fmt(l10n);
}

class Fmt {
  final AppLocalizations l;
  const Fmt(this.l);

  bool get isArabic => l.localeName == 'ar';

  /// 'Nov' / «نوفمبر» (Arabic has no short month form). [m] is 1–12.
  String monthShort(int m) => switch (m) {
        1 => l.month1Short, 2 => l.month2Short, 3 => l.month3Short,
        4 => l.month4Short, 5 => l.month5Short, 6 => l.month6Short,
        7 => l.month7Short, 8 => l.month8Short, 9 => l.month9Short,
        10 => l.month10Short, 11 => l.month11Short, _ => l.month12Short,
      };

  /// 'November' / «نوفمبر». [m] is 1–12.
  String monthLong(int m) => switch (m) {
        1 => l.month1Long, 2 => l.month2Long, 3 => l.month3Long,
        4 => l.month4Long, 5 => l.month5Long, 6 => l.month6Long,
        7 => l.month7Long, 8 => l.month8Long, 9 => l.month9Long,
        10 => l.month10Long, 11 => l.month11Long, _ => l.month12Long,
      };

  /// 'Sun' / «الأحد». [wd] is `DateTime.weekday` (1 = Monday).
  String weekdayShort(int wd) => switch (wd) {
        1 => l.weekday1Short, 2 => l.weekday2Short, 3 => l.weekday3Short,
        4 => l.weekday4Short, 5 => l.weekday5Short, 6 => l.weekday6Short,
        _ => l.weekday7Short,
      };

  /// English upper-cases the till-slip labels; Arabic has no case.
  String _up(String s) => s.toUpperCase();

  /// '8 Nov' / «8 نوفمبر».
  String dayMonth(DateTime d) => l.dateDayMonth(d.day, monthShort(d.month));

  /// '8 Nov 2026' / «8 نوفمبر 2026».
  String dayMonthYear(DateTime d) =>
      l.dateDayMonthYear(d.day, monthShort(d.month), d.year.toString());

  /// 'November 2026' / «نوفمبر 2026».
  String monthYear(DateTime d) => l.dateMonthYear(monthLong(d.month), d.year.toString());

  /// 'Nov 2026' / «نوفمبر 2026».
  String monthShortYear(DateTime d) =>
      l.dateMonthYear(monthShort(d.month), d.year.toString());

  /// 'Nov' for '2026-11' (unknown text comes back unchanged).
  String monthKeyShort(String ym) {
    final m = int.tryParse(ym.length >= 7 ? ym.substring(5, 7) : '');
    return m == null || m < 1 || m > 12 ? ym : monthShort(m);
  }

  /// 'November 2026' for '2026-11'.
  String monthKeyYear(String ym) {
    final y = int.tryParse(ym.length >= 4 ? ym.substring(0, 4) : '');
    final m = int.tryParse(ym.length >= 7 ? ym.substring(5, 7) : '');
    if (y == null || m == null || m < 1 || m > 12) return ym;
    return monthYear(DateTime(y, m));
  }

  /// 'Sun, 8 Nov 2026' / «الأحد، 8 نوفمبر 2026».
  String weekdayDate(DateTime d) => l.dateWeekdayDayMonthYear(
      weekdayShort(d.weekday), d.day, monthShort(d.month), d.year.toString());

  /// 'Sun, 8 Nov 2026 · 23:39' / «الأحد، 8 نوفمبر 2026 · 23:39».
  String dateTime(DateTime d) {
    final hh = d.hour.toString().padLeft(2, '0');
    final mm = d.minute.toString().padLeft(2, '0');
    return l.dateTimeLong(weekdayDate(d), '$hh:$mm');
  }

  /// 'SUN 8 NOV' / «الأحد 8 نوفمبر» (Home date line, receipt slip).
  String dayLine(DateTime d) => l.dateWeekdayDayMonth(
      _up(weekdayShort(d.weekday)), d.day, _up(monthShort(d.month)));

  /// "1 – 7 Nov 2026", "29 Nov – 5 Dec 2026", "28 Dec 2025 – 3 Jan 2026".
  String range(DateTime a, DateTime b) {
    if (a == b) return dayMonthYear(a);
    if (a.year != b.year) return '${dayMonthYear(a)} – ${dayMonthYear(b)}';
    if (a.month != b.month) return '${dayMonth(a)} – ${dayMonthYear(b)}';
    return '${a.day} – ${dayMonthYear(b)}';
  }

  // ── Amounts ───────────────────────────────────────────────────────────────

  /// '52.40 JD' / «52.40 د.أ» (Arabic with a no-break space; not an LTR
  /// island, design 3.3). English is unchanged ('52.40 JD').
  String amountText(double v, {int decimals = 2}) =>
      '${formatJd(v, decimals: decimals)}${l.unitSuffix}';

  /// «52.40 دينار» for VoiceOver in Arabic; null in English (unchanged).
  String? amountSemantics(double v, {int decimals = 2}) =>
      isArabic ? l.amountSpoken(formatJd(v, decimals: decimals)) : null;

  /// '12 points' / «12 نقطة» (ICU plural).
  String pointsText(int n) => l.pointsCount(n, formatPoints(n));

  /// «12 نقطة» for VoiceOver in Arabic; null in English.
  String? pointsSemantics(int n) => isArabic ? pointsText(n) : null;
}

/// The eight known categories in the current language; others as sent.
String categoryLabel(AppLocalizations l, String key) => switch (key) {
      'Supermarket' => l.categorySupermarket,
      'Food' => l.categoryFood,
      'Pharmacy' => l.categoryPharmacy,
      'Clothing' => l.categoryClothing,
      'Electronics' => l.categoryElectronics,
      'Services' => l.categoryServices,
      'Bills' => l.categoryBills,
      'Other' => l.categoryOther,
      _ => key,
    };

/// A raw store name cut to [max] characters + "…" for a sentence (snackbar,
/// dialog). Cut by grapheme, so no emoji or harakah is split. Clip first,
/// then isolate: never clip an asSent string (its closing mark would go).
String clipName(String s, [int max = 24]) =>
    s.characters.length <= max ? s : '${s.characters.take(max)}…';
