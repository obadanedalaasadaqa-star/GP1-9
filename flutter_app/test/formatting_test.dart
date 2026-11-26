// T-A7 (Phase 14): dates, amounts and points in both languages.
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_app/core/comparison_labels.dart';
import 'package:nexus_app/core/formatting.dart';
import 'package:nexus_app/core/money.dart';
import 'package:nexus_app/l10n/app_localizations.dart';
import 'package:nexus_app/widgets/charts/chat_chart_view.dart' show pluralCountOf, formatQty;

void main() {
  final ar = Fmt(lookupAppLocalizations(const Locale('ar')));
  final en = Fmt(lookupAppLocalizations(const Locale('en')));
  const gregorian = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  test('month and weekday names', () {
    for (var m = 1; m <= 12; m++) {
      expect(ar.monthLong(m), gregorian[m - 1]);
      expect(ar.monthShort(m), gregorian[m - 1]);
    }
    expect(en.monthShort(11), 'Nov');
    expect(en.monthLong(11), 'November');
    expect(ar.weekdayShort(DateTime(2026, 11, 8).weekday), 'الأحد');
    expect(en.weekdayShort(DateTime(2026, 11, 8).weekday), 'Sun');
  });

  test('the Arabic patterns', () {
    expect(ar.dayLine(DateTime(2026, 11, 8)), 'الأحد 8 نوفمبر');
    expect(ar.monthYear(DateTime(2026, 11)), 'نوفمبر 2026');
    expect(ar.range(DateTime(2026, 11, 1), DateTime(2026, 11, 7)), '1 – 7 نوفمبر 2026');
    expect(ar.range(DateTime(2026, 11, 29), DateTime(2026, 12, 5)), '29 نوفمبر – 5 ديسمبر 2026');
    expect(ar.range(DateTime(2025, 12, 28), DateTime(2026, 1, 3)), '28 ديسمبر 2025 – 3 يناير 2026');
    expect(ar.dateTime(DateTime(2026, 11, 8, 23, 39)), 'الأحد، 8 نوفمبر 2026 · 23:39');
  });

  test('English output is as before', () {
    expect(en.dayLine(DateTime(2026, 11, 8)), 'SUN 8 NOV');
    expect(en.dateTime(DateTime(2026, 11, 8, 23, 39)), 'Sun, 8 Nov 2026 · 23:39');
    expect(en.range(DateTime(2025, 12, 28), DateTime(2026, 1, 3)), '28 Dec 2025 – 3 Jan 2026');
    expect(en.monthShortYear(DateTime(2026, 11)), 'Nov 2026');
  });

  test('the joined preposition: «مقارنة بأكتوبر»', () {
    expect(trendsVsLabel(previousMonth: 'أكتوبر', monthInProgress: false, l10n: ar.l), 'مقارنة بأكتوبر');
    expect(trendsVsLabel(previousMonth: 'أكتوبر', monthInProgress: true, l10n: ar.l), 'مقارنة بكامل أكتوبر');
    expect(trendsVsLabel(previousMonth: 'October', monthInProgress: true, l10n: en.l), 'vs all of October');
  });

  test('amounts: 0-9, a no-break space and «د.أ» in Arabic; English unchanged', () {
    expect(ar.amountText(52.4), '52.40\u00A0د.أ');
    expect(ar.amountText(52.4), isNot(matches(RegExp('[٠-٩]'))));
    expect(en.amountText(52.4), '52.40 JD');
    expect(ar.amountSemantics(52.4), '52.40 دينار');
    expect(en.amountSemantics(52.4), isNull);
    expect(formatJd(52.4), '52.40');
  });

  test('points', () {
    expect(ar.pointsSemantics(12), '12 نقطة');
    expect(en.pointsSemantics(12), isNull);
    expect(en.pointsText(1), '1 point');
    expect(en.pointsText(1240), '1,240 points');
  });

  test('pointsShort and unitPieces are plural (design review #1, #2)', () {
    final lar = lookupAppLocalizations(const Locale('ar'));
    final len = lookupAppLocalizations(const Locale('en'));
    expect(lar.pointsShort(3, '3'), '3 نقاط');
    expect(lar.pointsShort(7, '+7'), '+7 نقاط');
    expect(lar.pointsShort(52, '+52'), '+52 نقطة');
    expect(lar.pointsShort(1, '1'), '1 نقطة');
    expect(lar.pointsShort(2, '+2'), 'نقطتان'); // formal dual (Obada's sign-off)
    expect(len.pointsShort(7, '+7'), '+7 pts');
    String pieces(AppLocalizations l, double v) => l.unitPieces(pluralCountOf(v), formatQty(v));
    expect(pieces(lar, 3), '3 قطع');
    expect(pieces(lar, 12), '12 قطعة');
    expect(pieces(lar, 2), 'قطعتان'); // formal dual (Obada's sign-off)
    expect(pieces(lar, 2.5), '2.5 قطعة'); // a fraction keeps the figure
    expect(pieces(lar, 1.5), '1.5 قطعة');
    expect(pieces(lar, 3.5), '3.5 قطعة'); // a fraction never takes «قطع»
    expect(pieces(len, 1.5), '1.5 pcs');
    expect(pieces(len, 12), '12 pcs');
  });
}
