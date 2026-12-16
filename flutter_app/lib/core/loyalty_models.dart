// Per-store points (Phase 18): GET /user/loyalty, the waiting requests and the socket's `loyalty:request`.
// Never saved on the phone (S59): not in OfflineCache, SharedPreferences or logs.

/// One reward a store offers: [kind] 'credit' ([valueFils] off the bill) or 'item' ([itemName] free).
class LoyaltyReward {
  final String id;
  final String kind;
  final int pointsCost;
  final int? valueFils;
  final String? itemName;

  const LoyaltyReward({required this.id, required this.kind, required this.pointsCost, this.valueFils, this.itemName});

  bool get isCredit => kind == 'credit';

  /// The credit in JD (fils / 1000), or null for an item reward.
  double? get valueJd => valueFils == null ? null : valueFils! / 1000;

  factory LoyaltyReward.fromJson(Map<String, dynamic> j) => LoyaltyReward(
        id: j['id'] as String,
        kind: j['kind'] as String,
        pointsCost: (j['pointsCost'] as num).toInt(),
        valueFils: (j['valueFils'] as num?)?.toInt(),
        itemName: j['itemName'] as String?,
      );
}

/// This customer's points at one store, with that store's rewards (cheapest first).
class LoyaltyCard {
  final String businessId;
  final String name;
  final String? specialty;
  final String category;

  /// False when the store is suspended: the points are kept but can't be spent.
  final bool active;
  final int points;
  final List<LoyaltyReward> rewards;

  const LoyaltyCard({
    required this.businessId,
    required this.name,
    this.specialty,
    required this.category,
    required this.active,
    required this.points,
    required this.rewards,
  });

  factory LoyaltyCard.fromJson(Map<String, dynamic> j) => LoyaltyCard(
        businessId: j['businessId'] as String,
        name: j['name'] as String,
        specialty: j['specialty'] as String?,
        category: j['category'] as String,
        active: j['active'] as bool,
        points: (j['points'] as num).toInt(),
        rewards: [
          for (final r in j['rewards'] as List) LoyaltyReward.fromJson(r as Map<String, dynamic>),
        ]..sort((a, b) => a.pointsCost.compareTo(b.pointsCost)),
      );
}

/// A cashier's request to use points on an open bill, waiting for this customer's answer.
class RedeemRequest {
  final String id;
  final String businessName;
  final String? specialty;
  final String kind;
  final String? itemName;
  final int valueFils;
  final int points;

  /// The balance before the request is approved.
  final int balance;
  final int totalFils;
  final DateTime until;

  const RedeemRequest({
    required this.id,
    required this.businessName,
    this.specialty,
    required this.kind,
    this.itemName,
    required this.valueFils,
    required this.points,
    required this.balance,
    required this.totalFils,
    required this.until,
  });

  bool get isCredit => kind == 'credit';
  int get balanceAfter => balance - points;

  factory RedeemRequest.fromJson(Map<String, dynamic> j) => RedeemRequest(
        id: j['id'] as String,
        businessName: j['businessName'] as String,
        specialty: j['specialty'] as String?,
        kind: j['kind'] as String,
        itemName: j['itemName'] as String?,
        valueFils: (j['valueFils'] as num).toInt(),
        points: (j['points'] as num).toInt(),
        balance: (j['balance'] as num).toInt(),
        totalFils: (j['totalFils'] as num).toInt(),
        until: DateTime.parse(j['until'] as String),
      );
}

/// One line of the points history at a store (Extra 4): [kind] 'earn', 'redeem' or 'refund'; [points] signed
/// as the server stores it. Never saved on the phone.
class PointsEntry {
  final String id;
  final String kind;
  final int points;
  final DateTime createdAt;

  const PointsEntry({required this.id, required this.kind, required this.points, required this.createdAt});

  factory PointsEntry.fromJson(Map<String, dynamic> j) => PointsEntry(
        id: j['id'] as String,
        kind: j['kind'] as String,
        points: (j['points'] as num).toInt(),
        createdAt: DateTime.parse(j['createdAt'] as String).toLocal(),
      );
}
