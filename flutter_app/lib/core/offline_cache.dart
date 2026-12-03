import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';
import 'ai_models.dart';
import 'budget_models.dart';
import 'receipt_model.dart';
import 'stats_model.dart';
import 'user_model.dart';

/// Keeps the signed-in user's profile, receipts, trends, budgets and AI insight/report on the phone, so
/// the app still shows them with no internet. Cleared on logout and when
/// another account signs in, so one account never sees another's data.
class OfflineCache {
  static const _userKey     = 'nexus_cache_user';
  static const _receiptsKey = 'nexus_cache_receipts';
  static const _savedAtKey  = 'nexus_cache_saved_at';
  static const _statsKey        = 'nexus_cache_stats';
  static const _statsSavedAtKey = 'nexus_cache_stats_saved_at';
  static const _insightKey        = 'nexus_cache_insight';
  static const _insightSavedAtKey = 'nexus_cache_insight_saved_at';
  static const _reportKey         = 'nexus_cache_report';
  static const _reportSavedAtKey  = 'nexus_cache_report_saved_at';
  static const _budgetsKey        = 'nexus_cache_budgets';
  static const _budgetsSavedAtKey = 'nexus_cache_budgets_saved_at';

  // Goes up on every [clear] and owner change. A load captures it before its
  // request and passes it to the save, so an answer that arrives after a
  // logout (or after another account signed in) is never written.
  static int _generation = 0;
  static int get generation => _generation;

  // Everything that belongs to one account (all but the profile itself).
  static const _accountKeys = [
    _receiptsKey, _savedAtKey, _statsKey, _statsSavedAtKey,
    _insightKey, _insightSavedAtKey, _reportKey, _reportSavedAtKey,
    _budgetsKey, _budgetsSavedAtKey,
  ];

  // ── User ───────────────────────────────────────────────────────
  /// Save the profile. A different account than the cached one (or no cached
  /// profile at all, so any account data left is an orphan) wipes the cached
  /// receipts, trends, budgets and AI insight/report first.
  static Future<void> saveUser(User user) async {
    final prefs = await SharedPreferences.getInstance();
    final old = _decodeUser(prefs.getString(_userKey));
    if (old == null || old.id != user.id) {
      if (old != null) _generation++;
      for (final key in _accountKeys) {
        await prefs.remove(key);
      }
    }
    await prefs.setString(_userKey, jsonEncode(user.toJson()));
  }

  static Future<User?> loadUser() async {
    final prefs = await SharedPreferences.getInstance();
    return _decodeUser(prefs.getString(_userKey));
  }

  static User? _decodeUser(String? raw) {
    if (raw == null) return null;
    try {
      return User.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return null; // old or broken entry: treat as no cache
    }
  }

  // ── Receipts ───────────────────────────────────────────────────
  /// Merge receipts fresh from the server. With a range, the server's answer
  /// is the full truth for [from, to), so cached ones in it are replaced.
  ///
  /// [generation]: [OfflineCache.generation] captured before the request.
  /// Nothing is written when it changed since (logout or another account).
  static Future<void> saveReceipts(List<Receipt> fresh,
      {DateTime? from, DateTime? to, required int generation}) async {
    final prefs = await SharedPreferences.getInstance();
    if (generation != _generation) return;
    final byId = {for (final r in _decodeReceipts(prefs.getString(_receiptsKey)) ?? <Receipt>[]) r.id: r};
    if (from != null && to != null) {
      byId.removeWhere((_, r) => _inRange(r, from, to));
    }
    for (final r in fresh) {
      byId[r.id] = r;
    }
    // Checked right before each write: clear() may run between two awaits. A
    // savedAt written without its data is harmless (loaders need the data key,
    // and the next clear or owner change removes it).
    if (generation != _generation) return;
    await prefs.setString(
        _receiptsKey, jsonEncode(byId.values.map((r) => r.toJson()).toList()));
    if (generation != _generation) return;
    await prefs.setString(_savedAtKey, DateTime.now().toUtc().toIso8601String());
  }

  /// Drop one receipt (an own receipt the user deleted). Same [generation]
  /// rule as [saveReceipts]: nothing is written after a logout or switch.
  static Future<void> removeReceipt(String id, {required int generation}) async {
    final prefs = await SharedPreferences.getInstance();
    if (generation != _generation) return;
    final all = _decodeReceipts(prefs.getString(_receiptsKey));
    if (all == null) return;
    if (generation != _generation) return;
    await prefs.setString(
        _receiptsKey, jsonEncode(all.where((r) => r.id != id).map((r) => r.toJson()).toList()));
  }

  /// Cached receipts, newest first: those in [from, to), or the latest 50.
  /// Null when nothing was ever saved (so the caller can show an error).
  static Future<List<Receipt>?> loadReceipts({DateTime? from, DateTime? to}) async {
    final prefs = await SharedPreferences.getInstance();
    final all = _decodeReceipts(prefs.getString(_receiptsKey));
    if (all == null) return null;
    final list = (from != null && to != null)
        ? all.where((r) => _inRange(r, from, to)).toList()
        : all.toList();
    list.sort((a, b) => b.date.compareTo(a.date));
    return (from == null || to == null) ? list.take(50).toList() : list;
  }

  /// When receipts were last saved from the server.
  static Future<DateTime?> savedAt() => _savedAtOf(_savedAtKey);

  // ── Trends ─────────────────────────────────────────────────────
  /// One slot: the latest stats replace the older ones. Each period keeps
  /// its own from/to, so old stats are still labelled with the right months.
  static Future<void> saveStats(SpendingStats stats, {required int generation}) =>
      _saveSlot(_statsKey, _statsSavedAtKey, stats.toJson(), generation);

  /// The saved stats, or null when missing or broken.
  static Future<SpendingStats?> loadStats() => _loadSlot(_statsKey, SpendingStats.fromJson);

  /// When the stats were last saved from the server.
  static Future<DateTime?> statsSavedAt() => _savedAtOf(_statsSavedAtKey);

  // ── AI insight ─────────────────────────────────────────────────
  /// One slot: the latest insight (or "not enough data") replaces the older one.
  static Future<void> saveInsight(Insight insight, {required int generation}) =>
      _saveSlot(_insightKey, _insightSavedAtKey, insight.toJson(), generation);

  /// The saved insight, or null when missing or broken.
  static Future<Insight?> loadInsight() => _loadSlot(_insightKey, Insight.fromJson);

  static Future<DateTime?> insightSavedAt() => _savedAtOf(_insightSavedAtKey);

  // ── AI report ──────────────────────────────────────────────────
  /// One slot: the last report loaded, with the request key it belongs to.
  static Future<void> saveReport(String key, SpendingReport report, {required int generation}) =>
      _saveSlot(_reportKey, _reportSavedAtKey, {'key': key, 'report': report.toJson()}, generation);

  /// The saved report for [key], or null when missing, broken or for another period.
  static Future<SpendingReport?> loadReport(String key) => _loadSlot(_reportKey,
      (data) => data['key'] != key ? null : SpendingReport.fromJson(data['report'] as Map<String, dynamic>));

  static Future<DateTime?> reportSavedAt() => _savedAtOf(_reportSavedAtKey);

  // ── Budgets ────────────────────────────────────────────────────
  /// One slot: the latest budget list. It keeps its month, so callers can
  /// tell a list from last month apart ([BudgetList.isMonthOf]).
  static Future<void> saveBudgets(BudgetList list, {required int generation}) =>
      _saveSlot(_budgetsKey, _budgetsSavedAtKey, list.toJson(), generation);

  /// The saved budget list, or null when missing or broken.
  static Future<BudgetList?> loadBudgets() => _loadSlot(_budgetsKey, BudgetList.fromJson);

  static Future<DateTime?> budgetsSavedAt() => _savedAtOf(_budgetsSavedAtKey);

  static Future<void> clear() async {
    // First, so a save that is already past its own check stops at the next one.
    _generation++;
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_userKey);
    for (final key in _accountKeys) {
      await prefs.remove(key);
    }
  }

  // ── One-slot helpers (stats, insight, report, budgets) ─────────
  static Future<void> _saveSlot(String key, String savedAtKey, Object json, int generation) async {
    final prefs = await SharedPreferences.getInstance();
    if (generation != _generation) return; // see saveReceipts
    await prefs.setString(key, jsonEncode(json));
    if (generation != _generation) return;
    await prefs.setString(savedAtKey, DateTime.now().toUtc().toIso8601String());
  }

  /// The slot parsed by [parse], or null when missing or broken.
  static Future<T?> _loadSlot<T>(String key, T? Function(Map<String, dynamic>) parse) async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(key);
    if (raw == null) return null;
    try {
      return parse(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  static Future<DateTime?> _savedAtOf(String key) async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(key);
    return raw == null ? null : DateTime.tryParse(raw)?.toLocal();
  }

  static bool _inRange(Receipt r, DateTime from, DateTime to) =>
      !r.date.isBefore(from) && r.date.isBefore(to);

  static List<Receipt>? _decodeReceipts(String? raw) {
    if (raw == null) return null;
    try {
      return (jsonDecode(raw) as List<dynamic>)
          .map((e) => Receipt.fromJson(e as Map<String, dynamic>))
          .toList();
    } catch (_) {
      return null;
    }
  }
}
