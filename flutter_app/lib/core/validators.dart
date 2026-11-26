import 'l10n.dart';

// ── Passwords ────────────────────────────────────────────────────────────────
// Mirrors backend/src/lib/password.js.

class PasswordRule {
  final String Function(AppLocalizations) _label;
  final bool Function(String) test;
  const PasswordRule(this._label, this.test);

  /// The rule in the app's current language (or [l]'s).
  String label([AppLocalizations? l]) => _label(l ?? AppStrings.current);
}

final passwordRules = <PasswordRule>[
  PasswordRule((l) => l.pwRuleLength, (p) => p.length >= 8),
  PasswordRule((l) => l.pwRuleUpper, (p) => p.contains(RegExp(r'[A-Z]'))),
  PasswordRule((l) => l.pwRuleLower, (p) => p.contains(RegExp(r'[a-z]'))),
  PasswordRule((l) => l.pwRuleNumber, (p) => p.contains(RegExp(r'[0-9]'))),
  PasswordRule((l) => l.pwRuleSpecial, (p) => p.contains(RegExp(r'[^A-Za-z0-9]'))),
];

bool isValidPassword(String p) => passwordRules.every((r) => r.test(p));

enum PasswordStrength { weak, fair, good, strong }

/// weak: 0–2 rules met · fair: 3–4 · good: all 5 · strong: all 5 and 12+ chars
PasswordStrength passwordStrength(String p) {
  final met = passwordRules.where((r) => r.test(p)).length;
  if (met == passwordRules.length) {
    return p.length >= 12 ? PasswordStrength.strong : PasswordStrength.good;
  }
  return met >= 3 ? PasswordStrength.fair : PasswordStrength.weak;
}

/// Form validator for a new password.
String? validateNewPassword(String? v) {
  final l = AppStrings.current;
  if (v == null || v.isEmpty) return l.passwordRequired;
  return isValidPassword(v) ? null : l.passwordRulesNotMet;
}

// ── Email and names ──────────────────────────────────────────────────────────
// Mirror backend/src/lib/email.js and names.js.

final emailRegExp = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
const maxEmailLength = 254;
const maxNameLength = 50;

/// Form validator for a new email (register, or a changed email on Profile).
/// Sign-in keeps the looser check, so older accounts can always log in.
String? validateEmail(String? v) {
  final email = v?.trim() ?? '';
  if (email.isEmpty) return AppStrings.current.emailRequired;
  if (email.length > maxEmailLength || !emailRegExp.hasMatch(email)) {
    return AppStrings.current.emailInvalid;
  }
  return null;
}

/// Form validator for a first or last name: required, at most 50 characters
/// (counted like the server, in code points).
String? validateName(String? v, String label) {
  final name = v?.trim() ?? '';
  if (name.isEmpty) return AppStrings.current.required;
  if (name.runes.length > maxNameLength) {
    return AppStrings.current.nameTooLong(label, maxNameLength);
  }
  return null;
}
