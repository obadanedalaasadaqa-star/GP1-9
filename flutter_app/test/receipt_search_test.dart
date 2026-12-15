import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/receipt_search.dart';

Receipt r(String store, {double total = 10, double refunded = 0, List<String> items = const []}) => Receipt(
    id: store, storeName: store, category: 'Food', totalAmount: total, refundedAmount: refunded,
    items: items, date: DateTime(2026, 1, 1));

void main() {
  test('store and item match in any letter case', () {
    final a = r('Carrefour Mecca', items: ['Milk x2', 'Rice 2kg']);
    expect(matchesReceipt(a, 'carre'), isTrue);
    expect(matchesReceipt(a, 'MECCA'), isTrue);
    expect(matchesReceipt(a, 'rice'), isTrue);
    expect(matchesReceipt(a, 'bread'), isFalse);
    expect(matchesReceipt(a, '  '), isTrue); // empty after trim: everything
  });

  test('Arabic text and Arabic digits', () {
    final a = r('كارفور', total: 12.5, items: ['حليب']);
    expect(matchesReceipt(a, 'كار'), isTrue);
    expect(matchesReceipt(a, 'حليب'), isTrue);
    expect(matchesReceipt(a, '١٢'), isTrue); // 12
    expect(matchesReceipt(a, '١٢٫٥'), isTrue); // 12.5
    expect(matchesReceipt(a, '٩'), isFalse);
  });

  test('Arabic digits in the store name or an item are found, typed in either digits', () {
    final a = r('مطعم ٧', items: ['حليب ٢ لتر']);
    for (final q in ['٧', '7', '٢ لتر', '2 لتر']) {
      expect(matchesReceipt(a, q), isTrue, reason: q);
    }
    expect(matchesReceipt(a, '٨'), isFalse);
  });

  test('amounts: "12.5" finds 12.50, "1,250" finds 1250.00, a refunded receipt by either figure', () {
    expect(matchesReceipt(r('A', total: 12.5), '12.5'), isTrue);
    expect(matchesReceipt(r('A', total: 12.5), '12.50'), isTrue);
    expect(matchesReceipt(r('A', total: 12.5), '13'), isFalse);
    expect(matchesReceipt(r('A', total: 1250), '1,250'), isTrue);
    final refunded = r('A', total: 30, refunded: 10); // paid 20
    expect(matchesReceipt(refunded, '20'), isTrue);
    expect(matchesReceipt(refunded, '30'), isTrue);
    expect(matchesReceipt(refunded, '25'), isFalse);
  });

  test('regex characters in the query are plain text (S122)', () {
    expect(matchesReceipt(r('A.B'), '.*'), isFalse);
    expect(matchesReceipt(r('A(B'), '('), isTrue);
    expect(matchesReceipt(r('A'), '[a-z]+'), isFalse);
  });
}
