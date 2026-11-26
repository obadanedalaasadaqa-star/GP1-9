class User {
  final String id;
  final String email;
  final String name;
  final String firstName;
  final String lastName;
  final bool emailVerified;
  final String serialNumber;
  final int loyaltyPoints;
  final DateTime createdAt;

  /// Email me at 80% and 100% of a budget (live alerts are always on).
  final bool budgetAlertEmails;

  /// Opt-in weekly summary email.
  final bool weeklySummaryEmails;

  /// Two-step sign-in (opt-in): an emailed code at every password login.
  final bool loginTwoFactor;

  /// False for an account made with Continue with Google until the user sets
  /// a password (Profile → Set a password). Missing (old caches, an older
  /// backend) means true, so those look as before.
  final bool passwordSet;

  /// The language the server sends emails in ('en' or 'ar'); null from an
  /// older server. The app's own choice wins (AuthProvider syncs it).
  final String? language;

  const User({
    required this.id,
    required this.email,
    required this.name,
    required this.firstName,
    required this.lastName,
    this.emailVerified = false,
    required this.serialNumber,
    required this.loyaltyPoints,
    required this.createdAt,
    this.budgetAlertEmails = true,
    this.weeklySummaryEmails = false,
    this.loginTwoFactor = false,
    this.passwordSet = true,
    this.language,
  });

  factory User.fromJson(Map<String, dynamic> j) {
    final name = j['name'] as String;
    // Older backend responses only carry the full name — split it as a fallback
    final parts = name.trim().split(' ');
    return User(
      id: j['id'] as String,
      email: j['email'] as String,
      name: name,
      firstName: j['firstName'] as String? ?? parts.first,
      lastName: j['lastName'] as String? ?? parts.skip(1).join(' '),
      emailVerified: j['emailVerified'] as bool? ?? false,
      serialNumber: j['serialNumber'] as String,
      loyaltyPoints: (j['loyaltyPoints'] as num).toInt(),
      createdAt: DateTime.parse(j['createdAt'] as String),
      // Missing in older cached profiles: the server's defaults.
      budgetAlertEmails: j['budgetAlertEmails'] as bool? ?? true,
      weeklySummaryEmails: j['weeklySummaryEmails'] as bool? ?? false,
      loginTwoFactor: j['loginTwoFactor'] as bool? ?? false,
      passwordSet: j['passwordSet'] as bool? ?? true,
      language: j['language'] is String ? j['language'] as String : null,
    );
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'email': email,
    'name': name,
    'firstName': firstName,
    'lastName': lastName,
    'emailVerified': emailVerified,
    'serialNumber': serialNumber,
    'loyaltyPoints': loyaltyPoints,
    'createdAt': createdAt.toUtc().toIso8601String(),
    'budgetAlertEmails': budgetAlertEmails,
    'weeklySummaryEmails': weeklySummaryEmails,
    'loginTwoFactor': loginTwoFactor,
    'passwordSet': passwordSet,
    'language': ?language,
  };

  User copyWith({
    String? name,
    String? firstName,
    String? lastName,
    bool? emailVerified,
    int? loyaltyPoints,
    bool? budgetAlertEmails,
    bool? weeklySummaryEmails,
    bool? loginTwoFactor,
    bool? passwordSet,
  }) =>
      User(
        id: id,
        email: email,
        name: name ?? this.name,
        firstName: firstName ?? this.firstName,
        lastName: lastName ?? this.lastName,
        emailVerified: emailVerified ?? this.emailVerified,
        serialNumber: serialNumber,
        loyaltyPoints: loyaltyPoints ?? this.loyaltyPoints,
        createdAt: createdAt,
        budgetAlertEmails: budgetAlertEmails ?? this.budgetAlertEmails,
        weeklySummaryEmails: weeklySummaryEmails ?? this.weeklySummaryEmails,
        loginTwoFactor: loginTwoFactor ?? this.loginTwoFactor,
        passwordSet: passwordSet ?? this.passwordSet,
        language: language,
      );
}
