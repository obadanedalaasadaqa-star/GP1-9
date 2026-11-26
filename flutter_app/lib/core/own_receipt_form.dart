import 'dart:convert';

import 'package:flutter/services.dart';

import '../l10n/app_localizations.dart';
import 'constants.dart';
import 'receipt_model.dart';

/// Invisible bidi and format characters the server refuses in own receipts:
/// U+061C, U+200B-U+200F, U+202A-U+202E, U+2066-U+2069. The same set as
/// INVISIBLE_RE in backend/src/lib/textRules.js.
final kInvisibleChars = RegExp(r'[\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069]');

/// Silently drops [kInvisibleChars] as the user types or pastes (design D7):
/// pasted Arabic often carries a hidden right-to-left mark.
class StripInvisibleFormatter extends TextInputFormatter {
  const StripInvisibleFormatter();

  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    if (!kInvisibleChars.hasMatch(newValue.text)) return newValue;
    final end = newValue.selection.end.clamp(0, newValue.text.length);
    final before = newValue.text.substring(0, end).replaceAll(kInvisibleChars, '');
    final text = newValue.text.replaceAll(kInvisibleChars, '');
    return TextEditingValue(text: text, selection: TextSelection.collapsed(offset: before.length));
  }
}

/// Turns newlines and tabs into spaces: the description is one paragraph.
class SingleLineFormatter extends TextInputFormatter {
  const SingleLineFormatter();

  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    final text = newValue.text.replaceAll(RegExp(r'[\n\r\t]'), ' ');
    return text == newValue.text ? newValue : newValue.copyWith(text: text);
  }
}

enum OwnMode { amount, items }

/// One item line as typed (text, so the fields keep what the user wrote).
class OwnLine {
  String name;
  String qty;
  String price;
  OwnLine({this.name = '', this.qty = '1', this.price = ''});
}

/// Field errors from [OwnReceiptForm.validate]; [isEmpty] when it can be sent.
class OwnFormErrors {
  String? store, category, note, amount, total;
  final lines = <int, String>{};
  bool get isEmpty =>
      store == null && category == null && note == null && amount == null && total == null && lines.isEmpty;
}

const _maxStore = 60;
const _maxNote = 200;
const _maxLines = 100;
const _maxAmount = 10000.0;

/// Fils of a typed JD value, or null when it isn't a number with at most
/// 3 decimals. 0.1 + 0.2 stays 300 fils.
int? _fils(String raw) {
  final t = raw.trim();
  if (!RegExp(r'^\d+(\.\d{0,3})?$|^\.\d{1,3}$').hasMatch(t)) return null;
  final v = double.tryParse(t);
  return v == null ? null : (v * 1000).round();
}

bool _tooManyDecimals(String raw) => RegExp(r'\.\d{4,}$').hasMatch(raw.trim());

/// '1.25', '23.4', '7' — a number as the user would type it.
String _numText(double v) {
  final s = v.toStringAsFixed(3);
  return s.contains('.') ? s.replaceFirst(RegExp(r'\.?0+$'), '') : s;
}

DateTime _day(DateTime d) => DateTime(d.year, d.month, d.day);

/// An ISO instant with milliseconds at most (the server reads 1-3 decimals).
String _iso(DateTime d) =>
    DateTime.fromMillisecondsSinceEpoch(d.millisecondsSinceEpoch, isUtc: true).toIso8601String();

/// The state of the own-receipt form (Add, Scan review, Edit). Holds the raw
/// text the user typed; nothing from asSent/isolateAuto ever enters it.
class OwnReceiptForm {
  OwnMode mode;
  String storeName;
  String? category;
  DateTime day;
  String note;
  String amount;
  final List<OwnLine> lines;

  /// The saved instant in Edit: an unchanged day sends it back as is.
  final DateTime? storedCreatedAt;
  late final String _start;

  OwnReceiptForm({
    this.mode = OwnMode.amount,
    this.storeName = '',
    this.category,
    DateTime? day,
    this.note = '',
    this.amount = '',
    List<OwnLine>? lines,
    this.storedCreatedAt,
  })  : day = _day(day ?? DateTime.now()),
        lines = lines ?? [OwnLine()] {
    _start = _signature(); // the starting point for isDirty
  }

  /// Edit mode, from a saved own receipt.
  factory OwnReceiptForm.fromReceipt(Receipt r) {
    final saved = r.lineItems ?? const <LineItem>[];
    return OwnReceiptForm(
      mode: saved.isNotEmpty ? OwnMode.items : OwnMode.amount,
      storeName: r.storeName,
      category: allCategories.contains(r.category) ? r.category : null,
      day: r.date,
      note: r.note ?? '',
      amount: saved.isEmpty ? _numText(r.totalAmount) : '',
      lines: saved.isEmpty
          ? null
          : [for (final l in saved) OwnLine(name: l.name, qty: '${l.qty}', price: _numText(l.unitPrice))],
      storedCreatedAt: r.date,
    );
  }

  /// Scan review, from the server's draft. Unknown keys are ignored; a
  /// missing date means today, an unknown category none.
  factory OwnReceiptForm.fromScanDraft(Map<String, dynamic> d) {
    final items = (d['items'] is List ? d['items'] as List : const [])
        .whereType<Map>()
        .map((m) => OwnLine(
              name: m['name'] is String ? m['name'] as String : '',
              qty: m['qty'] is num ? '${(m['qty'] as num).toInt()}' : '1',
              price: m['unitPrice'] is num ? _numText((m['unitPrice'] as num).toDouble()) : '',
            ))
        .toList();
    final parsed = d['date'] is String ? DateTime.tryParse(d['date'] as String) : null;
    // A date after local today (misread, or the server's +1 day zone room) is missing.
    final date = parsed != null && parsed.isAfter(_day(DateTime.now())) ? null : parsed;
    final total = d['totalAmount'];
    final category = d['category'];
    return OwnReceiptForm(
      mode: d['kind'] == 'items' && items.isNotEmpty ? OwnMode.items : OwnMode.amount,
      storeName: d['storeName'] is String ? d['storeName'] as String : '',
      category: allCategories.contains(category) ? category as String : null,
      day: date,
      amount: total is num ? _numText(total.toDouble()) : '',
      lines: items.isEmpty ? null : items,
    );
  }

  bool get canAddLine => lines.length < _maxLines;

  void addLine() {
    if (canAddLine) lines.add(OwnLine());
  }

  void removeLine(int i) {
    if (lines.length > 1) lines.removeAt(i);
  }

  /// Fils of one line, or null while it's incomplete.
  int? lineFils(OwnLine l) {
    final q = int.tryParse(l.qty.trim());
    final p = _fils(l.price);
    return q == null || p == null ? null : q * p;
  }

  /// Sum of the item quantities (for "TOTAL · 4 items").
  int get qtySum => lines.fold(0, (s, l) => s + (int.tryParse(l.qty.trim()) ?? 0));

  /// The total in fils for the visible mode (incomplete lines count 0).
  int get totalFils => mode == OwnMode.amount
      ? (_fils(amount) ?? 0)
      : lines.fold(0, (s, l) => s + (lineFils(l) ?? 0));

  /// The field texts of design 4.7 (from the ARB keys), first problem only per field.
  OwnFormErrors validate(AppLocalizations l) {
    final e = OwnFormErrors();
    final store = storeName.trim();
    if (store.isEmpty) {
      e.store = l.ownErrWhereEmpty;
    } else if (store.runes.length > _maxStore) {
      e.store = l.ownErrWhereLong;
    }
    if (category == null) e.category = l.ownErrCategory;
    if (note.trim().runes.length > _maxNote) e.note = l.ownErrNoteLong;
    if (mode == OwnMode.amount) {
      final f = _fils(amount);
      if (_tooManyDecimals(amount)) {
        e.amount = l.ownErrDecimals;
      } else if (f == null || f < 1 || f > _maxAmount * 1000) {
        e.amount = l.ownErrAmount;
      }
    } else {
      for (var i = 0; i < lines.length; i++) {
        final line = lines[i];
        final q = int.tryParse(line.qty.trim());
        final p = _fils(line.price);
        if (line.name.trim().isEmpty) {
          e.lines[i] = l.ownErrItemName;
        } else if (q == null || q < 1 || q > 999) {
          e.lines[i] = l.ownErrQty;
        } else if (_tooManyDecimals(line.price)) {
          e.lines[i] = l.ownErrDecimals;
        } else if (p == null || p < 1 || p > _maxAmount * 1000) {
          e.lines[i] = l.ownErrPrice;
        }
      }
      if (e.lines.isEmpty && totalFils > _maxAmount * 1000) e.total = l.ownErrTotal;
    }
    return e;
  }

  /// The instant sent as `date`: the stored one when the day didn't change
  /// (Edit), now for today, else local noon of the picked day.
  String dateIso([DateTime? now]) {
    final n = now ?? DateTime.now();
    final stored = storedCreatedAt;
    if (stored != null && _day(stored.toLocal()) == day) return _iso(stored);
    if (day == _day(n)) return _iso(n);
    return _iso(DateTime(day.year, day.month, day.day, 12));
  }

  /// The body for POST/PATCH /user/receipts: only the visible mode is sent.
  Map<String, dynamic> toJson([DateTime? now]) {
    final noteText = note.trim();
    final base = <String, dynamic>{
      'kind': mode == OwnMode.amount ? 'amount' : 'items',
      'storeName': storeName.trim(),
      'category': category,
      'note': noteText.isEmpty ? null : noteText,
      'date': dateIso(now),
    };
    if (mode == OwnMode.amount) return {...base, 'totalAmount': totalFils / 1000};
    return {
      ...base,
      'items': [
        for (final l in lines)
          {'name': l.name.trim(), 'qty': int.parse(l.qty.trim()), 'unitPrice': (_fils(l.price) ?? 0) / 1000},
      ],
      'totalAmount': totalFils / 1000,
    };
  }

  String _signature() => jsonEncode([
        mode.name, storeName, category, day.toIso8601String(), note, amount,
        [for (final l in lines) [l.name, l.qty, l.price]],
      ]);

  /// Any field differs from how the screen opened.
  bool get isDirty => _signature() != _start;
}
