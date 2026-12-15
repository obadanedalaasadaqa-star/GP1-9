import 'l10n.dart';
import 'money.dart';
import 'receipt_model.dart';

final _number = RegExp(r'^\d+(\.\d*)?$');

/// Whether [r] matches what the user typed in the Archive search: the store name or an
/// item contains it, or it is a number and the amount paid or the total starts with it
/// ("12.5" finds 12.50; "1,250" finds 1250.00). Plain `contains`/`startsWith` only, never a
/// RegExp built from [query] (S122). An empty query matches everything.
bool matchesReceipt(Receipt r, String query) {
  String norm(String s) => asciiDigits(s.toLowerCase()); // both sides in the same digits
  final q = norm(query.trim());
  if (q.isEmpty) return true;
  if (norm(r.storeName).contains(q)) return true;
  if (r.items.any((i) => norm(i).contains(q))) return true;
  final n = q.replaceAll(',', '');
  return _number.hasMatch(n) && (formatJd(r.spent).startsWith(n) || formatJd(r.totalAmount).startsWith(n));
}
