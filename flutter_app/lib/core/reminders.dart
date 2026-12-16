// Reminders on Home and the date picker's start (Extra 4). Pure functions, so they are easy to test.
import 'package:flutter/material.dart';
import 'receipt_model.dart';

/// Returns are listed this many days ahead, warranties this many.
const kReturnReminderDays = 3;
const kWarrantyReminderDays = 30;
const kMaxHomeReminders = 5;

/// One line of the Home "Reminders" section: a [date] of [receipt], [days] from today (0 = today).
class ReminderRow {
  final Receipt receipt;
  final bool warranty;
  final DateTime date;
  final int days;
  const ReminderRow(this.receipt, {required this.warranty, required this.date, required this.days});
}

/// Whole calendar days from [from] to [to] (both plain days), safe across a daylight-saving change.
int daysBetween(DateTime from, DateTime to) =>
    DateTime.utc(to.year, to.month, to.day).difference(DateTime.utc(from.year, from.month, from.day)).inDays;

/// The rows for Home by the phone's date: a return due within 3 days, a warranty ending within 30, soonest
/// first, at most 5. A date that has passed is hidden, and so is a fully refunded receipt. A receipt with
/// both dates gives two rows.
List<ReminderRow> homeReminders(List<Receipt> receipts, DateTime now) {
  final rows = <ReminderRow>[];
  for (final r in receipts) {
    if (r.fullyRefunded) continue;
    for (final (date, warranty, limit) in [
      (r.returnBy, false, kReturnReminderDays),
      (r.warrantyUntil, true, kWarrantyReminderDays),
    ]) {
      if (date == null) continue;
      final days = daysBetween(now, date);
      if (days >= 0 && days <= limit) rows.add(ReminderRow(r, warranty: warranty, date: date, days: days));
    }
  }
  rows.sort((a, b) => a.days != b.days ? a.days.compareTo(b.days) : b.receipt.date.compareTo(a.receipt.date));
  return rows.take(kMaxHomeReminders).toList();
}

/// The first day the reminder picker opens on: today, but moved into [receiptDay] .. 10 years after it.
/// `showDatePicker` asserts that the start lies in its range, so a receipt dated after today (a phone
/// clock that is behind, or another time zone) or one over 10 years old would otherwise crash it.
DateTime reminderInitialDate(DateTime receiptDay, DateTime today) {
  final first = DateUtils.dateOnly(receiptDay);
  final last = reminderLastDate(first);
  final t = DateUtils.dateOnly(today);
  return t.isBefore(first) ? first : (t.isAfter(last) ? last : t);
}

/// The last pickable day: 10 years after the receipt's day.
DateTime reminderLastDate(DateTime receiptDay) =>
    DateTime(receiptDay.year + 10, receiptDay.month, receiptDay.day);
