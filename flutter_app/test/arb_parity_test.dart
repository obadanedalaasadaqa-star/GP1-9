// T-A2 (Phase 14): the English and Arabic ARB files match, Arabic has no
// stray English or Arabic-Indic digits, every count has all six Arabic plural
// forms, and the months are the Gregorian names (Q11).
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> _load(String name) =>
    jsonDecode(File('lib/l10n/$name').readAsStringSync()) as Map<String, dynamic>;

const gregorian = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
final levantine = RegExp('كانون|شباط|آذار|نيسان|أيار|حزيران|تموز|أيلول|تشرين');

/// Latin words allowed in Arabic values (design 6.1 #10).
const allowLatin = {
  'Nexus', 'NEXUS', 'NXS', 'Google', 'Face', 'ID', 'Touch', 'iPhone',
  // A store name as sent, in the example question (design 6.4).
  'Carrefour',
  // The file type, kept Latin in the report PDF strings (PDF add-on design §1).
  'PDF',
  // Phase 13: the AI service and its maker (scan notice), and the photo types.
  'Claude', 'Anthropic', 'JPEG', 'PNG', 'QR',
  // Phase 18: the product name in the Store points empty state ("Nexus POS").
  'POS',
};

/// Keys whose Arabic uses another placeholder than the English (by design).
const placeholderExceptions = {
  'resendIn': 'English shows {seconds}s, Arabic a {clock} m:ss island (design 6.4)',
};

Set<String> _placeholders(String v) {
  // Top-level placeholders and ICU selectors: {name} or {name, plural, ...}.
  final out = <String>{};
  for (final m in RegExp(r'\{(\w+)(?=[,}])').allMatches(v)) {
    out.add(m.group(1)!);
  }
  return out;
}

void main() {
  final en = _load('app_en.arb');
  final ar = _load('app_ar.arb');
  final keys = en.keys.where((k) => !k.startsWith('@')).toSet();

  test('both files have the same keys and no empty values', () {
    expect(ar.keys.where((k) => !k.startsWith('@')).toSet(), keys);
    for (final k in keys) {
      expect((en[k] as String).isNotEmpty, isTrue, reason: k);
      expect((ar[k] as String).trim().isNotEmpty, isTrue, reason: k);
    }
  });

  test('the same placeholders for each key', () {
    for (final k in keys) {
      if (placeholderExceptions.containsKey(k)) continue;
      expect(_placeholders(ar[k] as String), _placeholders(en[k] as String), reason: k);
    }
  });

  test('Arabic values: no Latin outside the allow-list, no Arabic-Indic digits', () {
    for (final k in keys) {
      // Placeholders and ICU syntax out: '{name', braces, '=1'.
      final v = (ar[k] as String)
          .replaceAll(RegExp(r'\{\w+'), ' ')
          .replaceAll(RegExp(r'[{}]'), ' ');
      expect(v, isNot(matches(RegExp('[٠-٩۰-۹]'))), reason: k);
      for (final w in RegExp(r'[A-Za-z]{2,}').allMatches(v).map((m) => m.group(0)!)) {
        // ICU keywords (plural, zero, one, …) are syntax, not text.
        if (const {'plural', 'zero', 'one', 'two', 'few', 'many', 'other'}.contains(w)) continue;
        expect(allowLatin, contains(w), reason: '$k: $w');
      }
    }
  });

  test('no masculine imperative «اضغط» (design 6.1 #3; design review #6)', () {
    for (final k in keys) {
      expect(ar[k] as String, isNot(contains('اضغط')), reason: k);
    }
  });

  test('every Arabic plural has all six forms', () {
    for (final k in keys) {
      final v = ar[k] as String;
      if (!v.contains(', plural,')) continue;
      for (final form in ['zero{', 'one{', 'two{', 'few{', 'many{', 'other{']) {
        expect(v, contains(form), reason: '$k needs $form');
      }
    }
  });

  test('months: the Gregorian names, short = long, one word each', () {
    for (var i = 0; i < 12; i++) {
      expect(ar['month${i + 1}Long'], gregorian[i]);
      expect(ar['month${i + 1}Short'], ar['month${i + 1}Long']);
      expect(ar['month${i + 1}Long'] as String, isNot(contains(' ')));
    }
  });

  test('no Levantine month name anywhere in app_ar.arb', () {
    for (final k in keys) {
      expect(ar[k] as String, isNot(matches(levantine)), reason: k);
    }
  });

  test('the English months are unchanged', () {
    const short = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const long = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
      'September', 'October', 'November', 'December'];
    for (var i = 0; i < 12; i++) {
      expect(en['month${i + 1}Short'], short[i]);
      expect(en['month${i + 1}Long'], long[i]);
    }
  });

  test('gen-l10n left nothing untranslated', () {
    final f = File('build/untranslated.json');
    if (!f.existsSync()) return; // written only when something is missing
    expect(f.readAsStringSync().trim(), anyOf('', '{}'));
  });
}
