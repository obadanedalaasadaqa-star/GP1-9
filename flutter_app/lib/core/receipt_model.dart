/// One line of a store receipt: [qty] x [name] at [unitPrice] JD each.
class LineItem {
  final String name;
  final int qty;
  final double unitPrice;

  /// 'tax' for the qty-1 tax line of a POS bill whose prices exclude tax, 'discount' for its sale discount,
  /// 'credit' for a points reward; null for a real item.
  final String? kind;

  const LineItem({required this.name, required this.qty, required this.unitPrice, this.kind});

  /// qty x unitPrice, summed in whole fils so float noise can't creep in.
  double get lineTotal => qty * (unitPrice * 1000).round() / 1000;

  factory LineItem.fromJson(Map<String, dynamic> j) => LineItem(
    name: j['name'] as String,
    qty: (j['qty'] as num).toInt(),
    unitPrice: (j['unitPrice'] as num).toDouble(),
    kind: j['kind'] as String?,
  );

  Map<String, dynamic> toJson() => {
    'name': name, 'qty': qty, 'unitPrice': unitPrice,
    if (kind != null) 'kind': kind,
  };
}

/// What a POS bill did to the shopper's points at that one store (extra 1). A fact about the
/// bill, not a stored value: it is never written to the phone (see [Receipt.toJson]).
class StorePoints {
  final int earned;
  final int spent;

  /// Signed sum of the refunds: negative = taken back, positive = spent points returned.
  final int refunded;

  /// The balance at that store now, not on the day of the sale.
  final int balance;

  const StorePoints({required this.earned, required this.spent, required this.refunded, required this.balance});

  /// Null for a missing or wrong-shaped value, so one bad field can't drop a list (S122).
  static StorePoints? fromJson(Object? j) {
    if (j is! Map) return null;
    final e = j['earned'], s = j['spent'], r = j['refunded'], b = j['balance'];
    if (e is! num || s is! num || r is! num || b is! num) return null;
    return StorePoints(earned: e.toInt(), spent: s.toInt(), refunded: r.toInt(), balance: b.toInt());
  }
}

class Receipt {
  final String id;
  final String storeName;
  final String category;

  /// The store's own line under its name ("Pet shop"), or null. Plain text from the store.
  final String? storeSpecialty;
  final double totalAmount;

  /// Money handed back by refunds (Phase 19), 0 for most receipts.
  final double refundedAmount;
  final List<String> items;
  final DateTime date;
  final int pointsEarned;

  /// Full lines with prices. Only store receipts have them; null for older
  /// receipts, which only carry the "Milk x2" strings in [items].
  final List<LineItem>? lineItems;

  /// 'user' = added by the user himself (Phase 13: no points, editable);
  /// 'store' for everything else, and for old cache entries without it.
  final String source;

  /// The user's description of an own receipt, or null.
  final String? note;

  /// When an own receipt was written to the server (date is the purchase date).
  final DateTime? addedAt;

  /// Store points of a POS receipt, or null (own, /store simulator, old, offline).
  final StorePoints? storePoints;

  /// Reminder days (Extra 4): the last day to return the goods, and when the warranty ends. Plain dates,
  /// local midnight with no time-zone conversion; null when not set.
  final DateTime? returnBy;
  final DateTime? warrantyUntil;

  /// "Added by you", Edit and Delete depend on this only, never on storeId.
  bool get isOwn => source == 'user';

  /// What the shopper really paid: the total minus refunds. Every sum uses this.
  double get spent => totalAmount - refundedAmount;
  bool get refunded => refundedAmount > 0;
  bool get fullyRefunded => refunded && spent <= 0.0005;

  const Receipt({
    required this.id,
    required this.storeName,
    required this.category,
    this.storeSpecialty,
    required this.totalAmount,
    this.refundedAmount = 0,
    required this.items,
    required this.date,
    this.pointsEarned = 0,
    this.lineItems,
    this.source = 'store',
    this.note,
    this.addedAt,
    this.storePoints,
    this.returnBy,
    this.warrantyUntil,
  });

  /// A copy with only the two reminder days replaced (the server's reply doesn't carry [storePoints]).
  Receipt withReminders({DateTime? returnBy, DateTime? warrantyUntil}) => Receipt(
    id: id, storeName: storeName, category: category, storeSpecialty: storeSpecialty, totalAmount: totalAmount,
    refundedAmount: refundedAmount, items: items, date: date, pointsEarned: pointsEarned, lineItems: lineItems,
    source: source, note: note, addedAt: addedAt, storePoints: storePoints,
    returnBy: returnBy, warrantyUntil: warrantyUntil,
  );

  /// 'YYYY-MM-DD' → that day at local midnight; the first 10 characters only, so a time zone can't move it.
  static DateTime? _day(Object? v) {
    if (v is! String || v.length < 10) return null;
    final p = v.substring(0, 10).split('-');
    if (p.length != 3) return null;
    final y = int.tryParse(p[0]), m = int.tryParse(p[1]), d = int.tryParse(p[2]);
    return y == null || m == null || d == null ? null : DateTime(y, m, d);
  }

  /// 'YYYY-MM-DD' of a plain day, for the server and the offline copy.
  static String dayText(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  factory Receipt.fromJson(Map<String, dynamic> json) => Receipt(
    id: json['id'] as String,
    storeName: json['storeName'] as String,
    category: json['category'] as String,
    storeSpecialty: json['storeSpecialty'] as String?,
    totalAmount: (json['totalAmount'] as num).toDouble(),
    refundedAmount: (json['refundedAmount'] as num?)?.toDouble() ?? 0,
    items: (json['items'] as List<dynamic>).map((e) => e as String).toList(),
    // Local time, so month/day grouping and shown dates follow the phone (Jordan), not UTC.
    date: DateTime.parse(json['createdAt'] as String).toLocal(),
    pointsEarned: (json['pointsEarned'] as num?)?.toInt() ?? 0,
    lineItems: (json['lineItems'] as List<dynamic>?)
        ?.map((e) => LineItem.fromJson(e as Map<String, dynamic>))
        .toList(),
    source: json['source'] as String? ?? 'store',
    note: json['note'] as String?,
    addedAt: json['addedAt'] == null ? null : DateTime.parse(json['addedAt'] as String).toLocal(),
    storePoints: StorePoints.fromJson(json['storePoints']),
    returnBy: _day(json['returnBy']),
    warrantyUntil: _day(json['warrantyUntil']),
  );

  // storePoints is left out on purpose: toJson is what OfflineCache writes, and a balance is never saved (S59, S122).
  Map<String, dynamic> toJson() => {
    'id': id,
    'storeName': storeName,
    'category': category,
    if (storeSpecialty != null) 'storeSpecialty': storeSpecialty,
    'totalAmount': totalAmount,
    'refundedAmount': refundedAmount,
    'items': items,
    'createdAt': date.toUtc().toIso8601String(),
    'pointsEarned': pointsEarned,
    if (lineItems != null) 'lineItems': lineItems!.map((l) => l.toJson()).toList(),
    'source': source,
    'note': note,
    if (addedAt != null) 'addedAt': addedAt!.toUtc().toIso8601String(),
    if (returnBy != null) 'returnBy': dayText(returnBy!),
    if (warrantyUntil != null) 'warrantyUntil': dayText(warrantyUntil!),
  };

  // Aggregate totals by category from a list
  static Map<String, double> totalsByCategory(List<Receipt> receipts) {
    final map = <String, double>{};
    for (final r in receipts) {
      map[r.category] = (map[r.category] ?? 0) + r.spent;
    }
    return map;
  }
}
