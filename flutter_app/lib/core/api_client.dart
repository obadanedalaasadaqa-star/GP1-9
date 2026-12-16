import 'dart:convert';
import 'dart:typed_data';
import 'package:http/http.dart' as http;
import 'ai_models.dart';
import 'budget_models.dart';
import 'chat_chart.dart';
import 'constants.dart';
import 'l10n.dart';
import 'locale_provider.dart';
import 'google_sign_in_result.dart';
import 'login_challenge.dart';
import 'loyalty_models.dart';
import 'price_models.dart';
import 'offline_cache.dart';
import 'receipt_event.dart';
import 'receipt_model.dart';
import 'stats_model.dart';
import 'token_store.dart';
import 'user_model.dart';

const _kTimeout = Duration(seconds: 15);
// The client's own messages, in the app's current language.
String get _kWaking => AppStrings.current.apiWaking;
String get _kUnreachable => AppStrings.current.apiUnreachable;

// AI calls can take a while (the model thinks, the chat calls tools).
const _kInsightTimeout = Duration(seconds: 40);
String get _kInsightSlow => AppStrings.current.apiInsightSlow;
const _kChatTimeout = Duration(seconds: 60);
String get _kChatSlow => AppStrings.current.apiChatSlow;
const _kReportTimeout = Duration(seconds: 60);
String get _kReportSlow => AppStrings.current.apiReportSlow;
// The email may still arrive after a timeout, so don't invite a resend.
String get _kEmailSlow => AppStrings.current.apiEmailSlow;

/// The server's `take` for a receipts request with a range (routes/user.js). A reply this long
/// may be cut off, so only the part it covers is complete.
const kMaxRangedReceipts = 500;

/// Receipts plus where they came from. [offline]: the server couldn't be
/// reached, so these are the copies saved on the phone (from [savedAt]).
typedef ReceiptsResult = ({List<Receipt> receipts, bool offline, DateTime? savedAt});

/// Trends stats plus where they came from (same rules as [ReceiptsResult]).
typedef StatsResult = ({SpendingStats stats, bool offline, DateTime? savedAt});

/// The AI insight plus where it came from. [offline]: the server couldn't be
/// reached. [stale]: the server was too slow (or failed), so the saved insight
/// is shown. Both come with [savedAt].
typedef InsightResult = ({Insight insight, bool offline, bool stale, DateTime? savedAt});

/// A spending report plus where it came from (same rules as [ReceiptsResult]).
typedef ReportResult = ({SpendingReport report, bool offline, DateTime? savedAt});

/// Monthly budgets plus where they came from (same rules as [ReceiptsResult]).
typedef BudgetsResult = ({BudgetList list, bool offline, DateTime? savedAt});

class ApiException implements Exception {
  final String message;
  final int? statusCode;

  /// True when our server answered with a JSON `{ "error": ... }` body.
  /// False for timeouts and non-JSON replies (e.g. an HTML 404 from the host).
  final bool fromServer;

  /// The server's machine-readable `code`, when it sent one (e.g.
  /// `no_password`, `other_google`).
  final String? code;

  /// Seconds to wait before asking again (the server's `waitSeconds` on a
  /// code-resend 429). The app never parses [message] (C2).
  final int? waitSeconds;
  ApiException(this.message, {this.statusCode, this.fromServer = false, this.code,
      this.waitSeconds});

  /// No answer at all: a timeout (`apiWaking`) or a connection error
  /// (`apiUnreachable`). Not a server reply, and not the Face ID lock.
  bool get isNoConnection => statusCode == null && !fromServer && this is! SessionLockedException;
  @override
  String toString() => message;
}

/// Thrown instead of sending an authenticated request while the app is
/// locked behind Face ID. Existing `catch (ApiException)` blocks treat it as
/// a quiet failure.
class SessionLockedException extends ApiException {
  SessionLockedException() : super('Locked');
}

class ApiClient {
  /// The phone's offset in minutes east of UTC, sent so the server's "this
  /// month" matches the phone's.
  static int get tzOffsetMinutes => DateTime.now().timeZoneOffset.inMinutes;

  // ── Token storage (TokenStore: the Keychain, Face ID) ───────────
  static Future<void> saveToken(String token) => TokenStore.saveSession(token);

  static Future<String?> getToken() => TokenStore.getToken();

  static Future<void> clearToken() => TokenStore.clearToken();

  /// A password change, an email change or turning two-step sign-in on ends
  /// every older session on the server, and the answer carries this device's
  /// new token. Saved before the caller gets the result, but only if the
  /// last saved token is still [before] (the one the request was sent with):
  /// a logout or another sign-in while the request was in flight wins, so a
  /// late answer can't sign the old account back in. A rotation that lands
  /// while the app is locked is kept, but doesn't unlock it (S20).
  static Future<Map<String, dynamic>> _keepNewToken(
      Map<String, dynamic> data, String? before) async {
    final token = data['token'];
    if (token is String && token.isNotEmpty) {
      await TokenStore.rotate(token, before: before);
    }
    return data;
  }

  // ── HTTP helpers ───────────────────────────────────────────────
  static Future<Map<String, String>> _headers({bool auth = false}) async {
    // Only 'en' or 'ar', never the phone's locale list (F1).
    final h = {
      'Content-Type': 'application/json',
      'Accept-Language': LocaleProvider.normalize(LocaleProvider.currentCode) ?? 'en',
    };
    if (auth) {
      final token = await getToken();
      // Locked (Face ID): nothing goes out, so a locked app is never signed
      // out by a 401 (S9).
      if (TokenStore.isLocked) throw SessionLockedException();
      if (token != null) h['Authorization'] = 'Bearer $token';
    }
    return h;
  }

  /// Every request goes through here: a timeout throws [onTimeout] (default
  /// `apiWaking`), any other connection error `apiUnreachable`. Read the
  /// headers before calling it, so a locked app throws first (S9). Neither
  /// the body, the headers nor a photo ever goes into an exception (C2).
  static Future<http.Response> _send(Future<http.Response> Function() call,
      {Duration timeout = _kTimeout, ApiException? onTimeout}) async {
    try {
      return await call().timeout(timeout, onTimeout: () => throw onTimeout ?? ApiException(_kWaking));
    } on ApiException {
      rethrow;
    } catch (_) {
      throw ApiException(_kUnreachable);
    }
  }

  static Map<String, dynamic> _parse(http.Response res) {
    Map<String, dynamic> body;
    try {
      body = jsonDecode(res.body) as Map<String, dynamic>;
    } catch (_) {
      // Non-JSON response (e.g. HTML gateway error)
      throw ApiException(
        AppStrings.current.apiServerError(res.statusCode),
        statusCode: res.statusCode,
      );
    }
    if (res.statusCode >= 400) {
      final error = body['error'];
      final code = body['code'];
      final wait = body['waitSeconds'];
      throw ApiException(
        error is String ? error : AppStrings.current.apiRequestFailed,
        statusCode: res.statusCode,
        fromServer: error is String,
        code: code is String ? code : null,
        waitSeconds: wait is num ? wait.toInt() : null,
      );
    }
    return body;
  }

  // ── Auth ───────────────────────────────────────────────────────
  static Future<({String token, User user})> register({
    required String firstName,
    required String lastName,
    required String email,
    required String password,
  }) async {
    final headers = await _headers();
    final res = await _send(() => http.post(
          Uri.parse('${AppConfig.baseUrl}/auth/register'),
          headers: headers,
          body: jsonEncode({
            'firstName': firstName,
            'lastName': lastName,
            'email': email,
            'password': password,
          }),
        ));
    final data = _parse(res);
    return (
      token: data['token'] as String,
      user: User.fromJson(data['user'] as Map<String, dynamic>),
    );
  }

  /// A [LoginSession], or a [LoginChallenge] when two-step sign-in is on
  /// (then [sendLoginCode] and [verifyLogin] finish the login).
  static Future<LoginResult> login({
    required String email,
    required String password,
  }) async {
    final headers = await _headers();
    final res = await _send(() => http.post(
          Uri.parse('${AppConfig.baseUrl}/auth/login'),
          headers: headers,
          body: jsonEncode({'email': email, 'password': password}),
        ));
    return _loginResult(_parse(res), email);
  }

  /// A login or reset answer: the 2FA challenge (for [email]) or a session.
  static LoginResult _loginResult(Map<String, dynamic> data, String email) {
    final challenge = data['challengeToken'];
    if (data['twoFactorRequired'] == true && challenge is String) {
      return LoginChallenge(challengeToken: challenge, email: email);
    }
    return LoginSession(
      token: data['token'] as String,
      user: User.fromJson(data['user'] as Map<String, dynamic>),
    );
  }

  /// Ask for a password reset code (no session, so no Authorization header).
  /// The server answers the same whether or not [email] has an account.
  static Future<void> forgotPassword(String email) async {
    _parse(await _signedOutPost('/auth/forgot-password', {'email': email}));
  }

  /// Set a new password with the emailed reset code. A [LoginSession], or a
  /// [LoginChallenge] when the account has two-step sign-in on.
  static Future<LoginResult> resetPassword({
    required String email,
    required String code,
    required String newPassword,
  }) async {
    final res = await _signedOutPost('/auth/reset-password',
        {'email': email, 'code': code, 'newPassword': newPassword});
    return _loginResult(_parse(res), email);
  }

  /// Continue with Google: trade Google's ID token for a Nexus session. On
  /// the second try (after [GooglePasswordNeeded]) [password] is the Nexus
  /// account's password. Other refusals (403 unverified Google email, 409
  /// other Google account, 429, 503, 500) throw [ApiException] with the
  /// server's text and `code`. [email] is the Google email (from Google's
  /// sheet). A 2FA challenge names the stored Nexus email the server gives
  /// (where the code is sent), and falls back to [email] only for an older
  /// server that doesn't give one.
  static Future<GoogleSignInResult> googleSignIn(String idToken, {String? password, String email = ''}) async {
    final res = await _signedOutPost('/auth/google', {
      'idToken': idToken,
      'password': ?password,
    });
    if ((res.statusCode == 409 || res.statusCode == 401) && _codeOf(res) == 'password_required') {
      final body = jsonDecode(res.body) as Map<String, dynamic>;
      return GooglePasswordNeeded(
        email: body['email'] as String? ?? '',
        message: body['error'] as String? ?? '',
        wrongPassword: res.statusCode == 401,
      );
    }
    final data = _parse(res);
    final challenge = data['challengeToken'];
    if (data['twoFactorRequired'] == true && challenge is String) {
      final stored = data['email'];
      return GoogleChallenge(LoginChallenge(
        challengeToken: challenge,
        email: stored is String && stored.isNotEmpty ? stored : email,
      ));
    }
    return GoogleSession(
      token: data['token'] as String,
      user: User.fromJson(data['user'] as Map<String, dynamic>),
      created: res.statusCode == 201 || data['created'] == true,
    );
  }

  /// The `code` of a JSON error body, or null.
  static String? _codeOf(http.Response res) {
    try {
      final body = jsonDecode(res.body);
      return body is Map && body['code'] is String ? body['code'] as String : null;
    } catch (_) {
      return null;
    }
  }

  /// POST with no session (forgot / reset password, Google), so no
  /// Authorization header.
  static Future<http.Response> _signedOutPost(String path, Map<String, dynamic> body) async {
    final headers = await _headers();
    return _send(() => http.post(Uri.parse('${AppConfig.baseUrl}$path'), headers: headers, body: jsonEncode(body)));
  }

  /// Email a sign-in code for [challengeToken] (no session yet, so no
  /// Authorization header). Throws ApiException 429 within a minute of the last one.
  static Future<void> sendLoginCode(String challengeToken) async {
    final headers = await _headers();
    final res = await _send(() => http.post(
          Uri.parse('${AppConfig.baseUrl}/auth/login/send-code'),
          headers: headers,
          body: jsonEncode({'challengeToken': challengeToken}),
        ));
    _parse(res);
  }

  /// Trade the sign-in code for the normal session.
  static Future<({String token, User user})> verifyLogin(String challengeToken, String code) async {
    final headers = await _headers();
    final res = await _send(() => http.post(
          Uri.parse('${AppConfig.baseUrl}/auth/login/verify'),
          headers: headers,
          body: jsonEncode({'challengeToken': challengeToken, 'code': code}),
        ));
    final data = _parse(res);
    return (
      token: data['token'] as String,
      user: User.fromJson(data['user'] as Map<String, dynamic>),
    );
  }

  // ── User ───────────────────────────────────────────────────────
  /// [timeout] is longer for the startup call, while a sleeping server wakes up.
  static Future<User> getMe({Duration timeout = _kTimeout}) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(Uri.parse('${AppConfig.baseUrl}/user/me'), headers: headers),
        timeout: timeout);
    return User.fromJson(_parse(res));
  }

  static Future<User> updateProfile({
    required String firstName,
    required String lastName,
    String? email,
    String? currentPassword,
  }) async {
    final before = await getToken();
    final headers = await _headers(auth: true);
    final res = await _send(() => http.patch(
          Uri.parse('${AppConfig.baseUrl}/user/me'),
          headers: headers,
          body: jsonEncode({
            'firstName': firstName,
            'lastName': lastName,
            if (email != null && email.isNotEmpty) 'email': email,
            if (currentPassword != null && currentPassword.isNotEmpty)
              'currentPassword': currentPassword,
          }),
        ));
    return User.fromJson(await _keepNewToken(_parse(res), before));
  }

  /// Ask the backend to email a new verification code.
  /// Throws ApiException (statusCode 429) if one was sent under a minute ago.
  static Future<void> sendEmailCode() async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.post(
          Uri.parse('${AppConfig.baseUrl}/user/email/send-code'),
          headers: headers,
        ));
    _parse(res);
  }

  static Future<User> verifyEmail(String code) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.post(
          Uri.parse('${AppConfig.baseUrl}/user/email/verify'),
          headers: headers,
          body: jsonEncode({'code': code}),
        ));
    return User.fromJson(_parse(res));
  }

  static Future<void> changePassword({
    required String currentPassword,
    required String newPassword,
  }) async {
    final before = await getToken();
    final headers = await _headers(auth: true);
    final res = await _send(() => http.patch(
          Uri.parse('${AppConfig.baseUrl}/user/password'),
          headers: headers,
          body: jsonEncode({
            'currentPassword': currentPassword,
            'newPassword': newPassword,
          }),
        ));
    await _keepNewToken(_parse(res), before);
  }

  /// Turn two-step sign-in on (needs a verified email) or off (needs
  /// [currentPassword]).
  static Future<User> setLoginTwoFactor(bool on, {String? currentPassword}) async {
    final before = await getToken();
    final headers = await _headers(auth: true);
    final res = await _send(() => http.patch(
          Uri.parse('${AppConfig.baseUrl}/user/security'),
          headers: headers,
          body: jsonEncode({
            'loginTwoFactor': on,
            'currentPassword': ?currentPassword,
          }),
        ));
    return User.fromJson(await _keepNewToken(_parse(res), before));
  }

  /// Sign out on every device, this one included (the server ends every
  /// session). The caller then logs out locally.
  static Future<void> logoutAll() async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.post(
          Uri.parse('${AppConfig.baseUrl}/user/logout-all'),
          headers: headers,
        ));
    _parse(res);
  }

  /// Tell the server the app language ('en' or 'ar'), so its emails follow
  /// it. Does nothing when signed out or locked. Callers ignore failures.
  static Future<void> setLanguage(String code) async {
    final lang = LocaleProvider.normalize(code);
    if (lang == null || TokenStore.isLocked) return;
    if (await getToken() == null) return;
    final headers = await _headers(auth: true);
    final res = await _send(() => http.patch(
          Uri.parse('${AppConfig.baseUrl}/user/language'),
          headers: headers,
          body: jsonEncode({'language': lang}),
        ));
    _parse(res);
  }

  /// Email settings. Always sends the phone's time zone too.
  static Future<User> updateNotifications({bool? budgetAlertEmails, bool? weeklySummaryEmails}) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.patch(
          Uri.parse('${AppConfig.baseUrl}/user/notifications'),
          headers: headers,
          body: jsonEncode({
            'budgetAlertEmails': ?budgetAlertEmails,
            'weeklySummaryEmails': ?weeklySummaryEmails,
            'tzOffsetMinutes': tzOffsetMinutes,
          }),
        ));
    return User.fromJson(_parse(res));
  }

  // ── Store points (Phase 18) ────────────────────────────────────
  // Never cached, queued or retried: a late approval replayed later would be wrong (S59).

  /// GET /user/loyalty: one card per store where this user has points.
  static Future<List<LoyaltyCard>> getLoyaltyCards() async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(Uri.parse('${AppConfig.baseUrl}/user/loyalty'), headers: headers));
    return [for (final c in _parse(res)['cards'] as List) LoyaltyCard.fromJson(c as Map<String, dynamic>)];
  }

  /// GET /user/loyalty/requests: the waiting, unexpired requests (newest first).
  static Future<List<RedeemRequest>> getRedeemRequests() async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(Uri.parse('${AppConfig.baseUrl}/user/loyalty/requests'), headers: headers));
    return [for (final r in _parse(res)['requests'] as List) RedeemRequest.fromJson(r as Map<String, dynamic>)];
  }

  /// POST /user/loyalty/requests/:id. A 409 with code `expired` or `closed` is thrown as [ApiException].
  static Future<void> decideRedeemRequest(String id, {required bool approve}) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.post(
        Uri.parse('${AppConfig.baseUrl}/user/loyalty/requests/${Uri.encodeComponent(id)}'),
        headers: headers, body: jsonEncode({'approve': approve})));
    _parse(res);
  }

  /// GET /user/loyalty/:businessId/history: the newest 100 points entries at one store (Extra 4). Never cached.
  static Future<List<PointsEntry>> getPointsHistory(String businessId) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(
        Uri.parse('${AppConfig.baseUrl}/user/loyalty/${Uri.encodeComponent(businessId)}/history'), headers: headers));
    return [for (final e in _parse(res)['entries'] as List) PointsEntry.fromJson(e as Map<String, dynamic>)];
  }

  // ── Budgets ────────────────────────────────────────────────────
  /// This month's budgets (in the phone's time zone) and the picker's categories.
  static Future<BudgetList> getBudgets() async {
    final uri = Uri.parse('${AppConfig.baseUrl}/budgets').replace(
      queryParameters: {'tzOffsetMinutes': '$tzOffsetMinutes'},
    );
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(uri, headers: headers));
    return BudgetList.fromJson(_parse(res));
  }

  /// [getBudgets] that saves what it gets on the phone, and falls back to the
  /// saved list when the server can't be reached. A real answer from our
  /// server (401, 400, ...) is still thrown, never hidden by the cache.
  static Future<BudgetsResult> loadBudgets() async {
    final r = await _loadOrCache(getBudgets,
        (list, gen) => OfflineCache.saveBudgets(list, generation: gen),
        OfflineCache.loadBudgets, OfflineCache.budgetsSavedAt);
    return (list: r.value, offline: r.offline, savedAt: r.savedAt);
  }

  // [generation]: captured before the request (see OfflineCache.generation).
  static Future<void> _saveBudgetsQuietly(BudgetList list, {required int generation}) async {
    try {
      await OfflineCache.saveBudgets(list, generation: generation);
    } catch (_) {
      // Saving is best effort: the fresh list is still shown.
    }
  }

  /// Create or change the budget of [category]. Returns the fresh list.
  static Future<BudgetList> saveBudget(String category, double limit) async {
    final gen = OfflineCache.generation;
    final headers = await _headers(auth: true);
    final res = await _send(() => http.put(
          Uri.parse('${AppConfig.baseUrl}/budgets'),
          headers: headers,
          body: jsonEncode({'category': category, 'limit': limit, 'tzOffsetMinutes': tzOffsetMinutes}),
        ));
    final list = BudgetList.fromJson(_parse(res));
    await _saveBudgetsQuietly(list, generation: gen);
    return list;
  }

  /// Remove the budget of [category]. Returns the fresh list.
  static Future<BudgetList> deleteBudget(String category) async {
    final gen = OfflineCache.generation;
    final uri = Uri.parse('${AppConfig.baseUrl}/budgets/${Uri.encodeComponent(category)}').replace(
      queryParameters: {'tzOffsetMinutes': '$tzOffsetMinutes'},
    );
    final headers = await _headers(auth: true);
    final res = await _send(() => http.delete(uri, headers: headers));
    final list = BudgetList.fromJson(_parse(res));
    await _saveBudgetsQuietly(list, generation: gen);
    return list;
  }

  /// The receipts with a return or warranty date that is still ahead (Extra 4). Not saved on the phone:
  /// offline, Home simply has no reminders.
  static Future<List<Receipt>> getReminderReceipts() async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(
        Uri.parse('${AppConfig.baseUrl}/user/receipts').replace(queryParameters: {'reminders': '1'}), headers: headers));
    if (res.statusCode >= 400) _parse(res);
    return [for (final e in jsonDecode(res.body) as List) Receipt.fromJson(e as Map<String, dynamic>)];
  }

  /// Save both reminder days of one receipt (a null clears one). Returns the receipt as the server has it.
  static Future<Receipt> setReminders(String receiptId, {DateTime? returnBy, DateTime? warrantyUntil}) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.patch(
          Uri.parse('${AppConfig.baseUrl}/user/receipts/${Uri.encodeComponent(receiptId)}/reminders'),
          headers: headers,
          body: jsonEncode({
            'returnBy': returnBy == null ? null : Receipt.dayText(returnBy),
            'warrantyUntil': warrantyUntil == null ? null : Receipt.dayText(warrantyUntil),
          }),
        ));
    return Receipt.fromJson(_parse(res)['receipt'] as Map<String, dynamic>);
  }

  /// The same items at two or more stores, from the user's own receipts (Extra 4). Never cached.
  static Future<List<PriceProduct>> getPrices() async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(Uri.parse('${AppConfig.baseUrl}/user/prices'), headers: headers));
    return [for (final p in _parse(res)['products'] as List) PriceProduct.fromJson(p as Map<String, dynamic>)];
  }

  /// Delete the account for good (Extra 4). Exactly one of [currentPassword] and [idToken] (a Google ID token that
  /// is used for this call only). 204 means it is gone. A 401 with a `code` (wrong_password, wrong_google,
  /// google_failed) is a refused proof; a 401 without one is a session that already ended.
  static Future<void> deleteAccount({String? currentPassword, String? idToken}) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.delete(Uri.parse('${AppConfig.baseUrl}/user/me'),
        headers: headers, body: jsonEncode({'currentPassword': ?currentPassword, 'idToken': ?idToken})));
    if (res.statusCode != 204) _parse(res);
  }

  // ── Receipts ───────────────────────────────────────────────────
  /// Latest 50 receipts, or all receipts in [from, to) when a range is given.
  static Future<List<Receipt>> getReceipts({DateTime? from, DateTime? to}) async {
    final uri = Uri.parse('${AppConfig.baseUrl}/user/receipts').replace(
      queryParameters: {
        if (from != null) 'from': from.toUtc().toIso8601String(),
        if (to != null) 'to': to.toUtc().toIso8601String(),
      },
    );
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(uri, headers: headers));
    if (res.statusCode >= 400) _parse(res); // throws ApiException with the server's error
    final list = jsonDecode(res.body) as List<dynamic>;
    return list
        .map((e) => Receipt.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// [getReceipts] that saves what it gets on the phone, and falls back to
  /// the saved copies when the server can't be reached. A real answer from
  /// our server (401, 400, ...) is still thrown, never hidden by the cache.
  static Future<ReceiptsResult> loadReceipts({DateTime? from, DateTime? to}) async {
    final r = await _loadOrCache(() => getReceipts(from: from, to: to),
        (receipts, gen) {
          // A full reply stops at its oldest receipt: older saved ones are not known to be gone.
          final cut = receipts.length >= kMaxRangedReceipts && from != null && to != null;
          final saveFrom = cut ? receipts.map((r) => r.date).reduce((a, b) => a.isBefore(b) ? a : b) : from;
          return OfflineCache.saveReceipts(receipts, from: saveFrom, to: to, generation: gen);
        },
        () => OfflineCache.loadReceipts(from: from, to: to), OfflineCache.savedAt);
    return (receipts: r.value, offline: r.offline, savedAt: r.savedAt);
  }

  /// A fetch that saves what it gets on the phone (best effort), and falls
  /// back to the saved copy when the server can't be reached. A real answer
  /// from our server (401, 400, ...) is still thrown, never hidden by the
  /// cache. No saved copy: `apiUnreachable`.
  static Future<({T value, bool offline, DateTime? savedAt})> _loadOrCache<T>(
      Future<T> Function() fetch,
      Future<void> Function(T value, int generation) save,
      Future<T?> Function() cached,
      Future<DateTime?> Function() savedAt) async {
    final gen = OfflineCache.generation; // before the request: see OfflineCache.generation
    try {
      final value = await fetch();
      try {
        await save(value, gen);
      } catch (_) {
        // Saving is best effort: the fresh data is still shown.
      }
      return (value: value, offline: false, savedAt: null);
    } on ApiException catch (e) {
      if (e.fromServer) rethrow;
    } catch (_) {
      // A reply that isn't the expected JSON, ...
    }
    final saved = await cached();
    if (saved == null) throw ApiException(_kUnreachable);
    return (value: saved, offline: true, savedAt: await savedAt());
  }

  // ── Own receipts (Phase 13) ────────────────────────────────────

  static Uri _ownUri([String? id]) =>
      Uri.parse('${AppConfig.baseUrl}/user/receipts${id == null ? '' : '/${Uri.encodeComponent(id)}'}');

  /// POST /user/receipts: a receipt the user adds himself. Returns it as saved.
  static Future<Receipt> createOwnReceipt(Map<String, dynamic> json) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.post(_ownUri(), headers: headers, body: jsonEncode(json)));
    return Receipt.fromJson(_parse(res));
  }

  /// POST /user/receipts/claim: claims a printed POS receipt by its code (Phase 17).
  /// Returns the live-receipt event; the server decides everything about the
  /// receipt. The code is never logged, cached or queued (S44).
  static Future<ReceiptEvent> claimReceipt(String code) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.post(Uri.parse('${AppConfig.baseUrl}/user/receipts/claim'),
        headers: headers, body: jsonEncode({'code': code})));
    return ReceiptEvent.fromJson(_parse(res));
  }

  /// PATCH /user/receipts/:id: replaces the editable fields of an own receipt.
  static Future<Receipt> updateOwnReceipt(String id, Map<String, dynamic> json) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.patch(_ownUri(id), headers: headers, body: jsonEncode(json)));
    return Receipt.fromJson(_parse(res));
  }

  /// DELETE /user/receipts/:id (204, no body).
  static Future<void> deleteOwnReceipt(String id) async {
    final headers = await _headers(auth: true);
    final res = await _send(() => http.delete(_ownUri(id), headers: headers));
    if (res.statusCode >= 400) _parse(res);
  }

  /// POST /ai/receipt-scan with the raw JPEG. Returns the server's
  /// `{ draft, scansLeft }`. Errors carry the server's `code` (or only a
  /// status for 413 / a code-less 415). Nothing here keeps the bytes.
  static Future<Map<String, dynamic>> scanReceipt(Uint8List bytes) async {
    final headers = {...await _headers(auth: true), 'Content-Type': 'image/jpeg'};
    final res = await _send(
      () => http.post(Uri.parse('${AppConfig.baseUrl}/ai/receipt-scan'), headers: headers, body: bytes),
      timeout: _kInsightTimeout, // above the server's 30 s
    );
    return _parse(res);
  }

  // ── Stats (Trends) ─────────────────────────────────────────────
  /// Spending totals for each period between neighbouring [bounds]
  /// ([from, to), the same rule as [getReceipts]).
  static Future<SpendingStats> getStats(List<DateTime> bounds) async {
    final uri = Uri.parse('${AppConfig.baseUrl}/user/stats').replace(
      queryParameters: {
        'bounds': bounds.map((b) => b.toUtc().toIso8601String()).join(','),
      },
    );
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(uri, headers: headers));
    return SpendingStats.fromJson(_parse(res));
  }

  /// [getStats] that saves what it gets on the phone, and falls back to the
  /// saved stats when the server can't be reached. A real answer from our
  /// server (401, 400, ...) is still thrown, never hidden by the cache.
  static Future<StatsResult> loadStats(List<DateTime> bounds) async {
    final r = await _loadOrCache(() => getStats(bounds),
        (stats, gen) => OfflineCache.saveStats(stats, generation: gen),
        OfflineCache.loadStats, OfflineCache.statsSavedAt);
    return (stats: r.value, offline: r.offline, savedAt: r.savedAt);
  }

  // ── AI insight ─────────────────────────────────────────────────
  /// The AI summary + tip for the months between [bounds] (the same bounds as
  /// Trends). A timeout throws ApiException 408 ("taking a while").
  static Future<Insight> getInsight(List<DateTime> bounds,
      {Duration timeout = _kInsightTimeout}) async {
    final uri = Uri.parse('${AppConfig.baseUrl}/ai/insight').replace(
      queryParameters: {
        'bounds': bounds.map((b) => b.toUtc().toIso8601String()).join(','),
      },
    );
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(uri, headers: headers),
        timeout: timeout, onTimeout: ApiException(_kInsightSlow, statusCode: 408));
    return Insight.fromJson(_parse(res));
  }

  /// [getInsight] that saves what it gets, and falls back to the saved
  /// insight when the server can't be reached ([offline]) or is too slow
  /// ([stale]). A JSON answer from our server (401, 502, ...) is still thrown.
  static Future<InsightResult> loadInsight(List<DateTime> bounds,
      {Duration timeout = _kInsightTimeout}) async {
    final gen = OfflineCache.generation;
    try {
      final insight = await getInsight(bounds, timeout: timeout);
      try {
        await OfflineCache.saveInsight(insight, generation: gen);
      } catch (_) {
        // Saving is best effort.
      }
      return (insight: insight, offline: false, stale: false, savedAt: null);
    } on ApiException catch (e) {
      if (e.fromServer) rethrow;
      if (e.statusCode == 408) {
        // Slow server, not offline: the saved insight, or the 408 itself.
        final cached = await OfflineCache.loadInsight();
        if (cached == null) rethrow;
        return (insight: cached, offline: false, stale: true, savedAt: await OfflineCache.insightSavedAt());
      }
      return _insightFromCache();
    } catch (_) {
      return _insightFromCache();
    }
  }

  static Future<InsightResult> _insightFromCache() async {
    final cached = await OfflineCache.loadInsight();
    if (cached == null) throw ApiException(_kUnreachable);
    return (insight: cached, offline: true, stale: false, savedAt: await OfflineCache.insightSavedAt());
  }

  // ── Ask AI ─────────────────────────────────────────────────────
  /// Ask a question about the user's own spending. [history]: earlier
  /// completed turns, sent as plain text. No offline cache for chat.
  static Future<({String answer, int? remainingToday, ChatChart? chart})> askAi(
      String question, List<ChatMessage> history,
      {Duration timeout = _kChatTimeout}) async {
    final headers = await _headers(auth: true);
    final res = await _send(
        () => http.post(
              Uri.parse('${AppConfig.baseUrl}/ai/chat'),
              headers: headers,
              body: jsonEncode({
                'question': question,
                'history': history.map((m) => m.toHistoryJson()).toList(),
                'tzOffsetMinutes': DateTime.now().timeZoneOffset.inMinutes,
              }),
            ),
        timeout: timeout,
        onTimeout: ApiException(_kChatSlow, statusCode: 408));
    final data = _parse(res);
    return (
      answer: data['answer'] as String,
      remainingToday: (data['remainingToday'] as num?)?.toInt(),
      chart: ChatChart.tryParse(data['chart']), // null when missing or unknown
    );
  }

  // ── Reports ────────────────────────────────────────────────────
  static Future<SpendingReport> getReport(ReportRequest r,
      {Duration timeout = _kReportTimeout}) async {
    final uri = Uri.parse('${AppConfig.baseUrl}/ai/report').replace(
      queryParameters: r.toQuery(DateTime.now().timeZoneOffset.inMinutes),
    );
    final headers = await _headers(auth: true);
    final res = await _send(() => http.get(uri, headers: headers),
        timeout: timeout, onTimeout: ApiException(_kReportSlow, statusCode: 408));
    return SpendingReport.fromJson(_parse(res));
  }

  /// [getReport] that saves what it gets under the request's key, and falls
  /// back to the saved report only when it is for the same period.
  static Future<ReportResult> loadReport(ReportRequest r,
      {Duration timeout = _kReportTimeout}) async {
    final res = await _loadOrCache(() => getReport(r, timeout: timeout),
        (report, gen) => OfflineCache.saveReport(r.cacheKey, report, generation: gen),
        () => OfflineCache.loadReport(r.cacheKey), OfflineCache.reportSavedAt);
    return (report: res.value, offline: res.offline, savedAt: res.savedAt);
  }

  /// How long [emailReport] waits: the report timeout, so a slow server
  /// (cold start) is not mistaken for a failure and the email sent twice.
  static const Duration emailReportTimeout = _kReportTimeout;

  /// Email the report to the verified address. The app shows its own
  /// "sent" text (Q-S1), so the server's `message` is not used.
  /// [pdf]: the report PDF as base64, attached by the server; never logged
  /// or cached. [sessionGeneration]: [TokenStore.generation] read before the
  /// PDF was made. If the session changed since (sign-out, another account),
  /// nothing is sent and this returns false, so one user's spending is never
  /// mailed to another user's address.
  static Future<bool> emailReport(ReportRequest r,
      {String? pdf, int? sessionGeneration, Duration timeout = emailReportTimeout}) async {
    final query = r.toQuery(DateTime.now().timeZoneOffset.inMinutes);
    final headers = await _headers(auth: true);
    if (sessionGeneration != null && sessionGeneration != TokenStore.generation) return false;
    final res = await _send(
        () => http.post(
              Uri.parse('${AppConfig.baseUrl}/ai/report/email'),
              headers: headers,
              body: jsonEncode({
                ...query,
                'tzOffsetMinutes': int.parse(query['tzOffsetMinutes']!),
                'pdf': ?pdf,
              }),
            ),
        timeout: timeout,
        onTimeout: ApiException(_kEmailSlow));
    _parse(res);
    return true;
  }
}
