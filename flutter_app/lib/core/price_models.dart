// Compare prices (Extra 4): GET /user/prices. Never saved on the phone.

/// The latest price of one item at one store.
class StorePrice {
  final String storeName;
  final double price;
  final DateTime date;

  const StorePrice({required this.storeName, required this.price, required this.date});

  factory StorePrice.fromJson(Map<String, dynamic> j) => StorePrice(
        storeName: j['storeName'] as String,
        price: (j['price'] as num).toDouble(),
        date: DateTime.parse(j['date'] as String).toLocal(),
      );
}

/// One item bought at two or more stores, [stores] cheapest first.
class PriceProduct {
  final String name;
  final List<StorePrice> stores;

  const PriceProduct({required this.name, required this.stores});

  factory PriceProduct.fromJson(Map<String, dynamic> j) => PriceProduct(
        name: j['name'] as String,
        stores: [for (final s in j['stores'] as List) StorePrice.fromJson(s as Map<String, dynamic>)],
      );

  /// Prices are in whole fils, so equal prices compare equal.
  static int _fils(double p) => (p * 1000).round();

  double get lowest => stores.map((s) => s.price).reduce((a, b) => _fils(a) <= _fils(b) ? a : b);

  /// Every store at the lowest price is marked; none when all stores cost the same.
  bool get allSame => stores.every((s) => _fils(s.price) == _fils(stores.first.price));
  bool isCheapest(StorePrice s) => !allSame && _fils(s.price) == _fils(lowest);
}
