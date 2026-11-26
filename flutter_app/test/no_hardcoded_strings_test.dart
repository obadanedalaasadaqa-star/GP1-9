// T-A3 (Phase 14): no user-facing English left in lib/, and no Dart code that
// parses server text (C2). Reads the source files; nothing is pumped.
import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_app/l10n/app_localizations.dart';
import 'package:nexus_app/core/trends.dart';
import 'package:nexus_app/widgets/charts/compare_bars.dart';

/// Words that may stay in Latin letters (brand and platform names, design
/// 6.1 #10). A literal made only of these (and non-letters) is allowed.
const _brandWords = {
  'Nexus', 'NEXUS', 'NXS', 'Google', 'Face', 'ID', 'Touch', 'iPhone', 'JD',
};

/// String literals that are not shown to the user, by file and text, with the
/// reason. Keep this list short.
const _allowed = {
  // Machine strings compared with the server's or the app's own values.
  "'new'", "'none'", "'success'", "'error'", "'Touch ID'", "'Face ID'",
};

List<File> _libFiles() => Directory('lib')
    .listSync(recursive: true)
    .whereType<File>()
    .where((f) => f.path.endsWith('.dart'))
    .where((f) => !f.path.startsWith('lib/l10n/')) // generated code
    .toList()
  ..sort((a, b) => a.path.compareTo(b.path));

/// Strips `//` comments that are outside a string (good enough for lib/).
String _code(String line) {
  var inS = false, inD = false;
  for (var i = 0; i < line.length - 1; i++) {
    final c = line[i];
    if (c == '\\') { i++; continue; }
    if (c == "'" && !inD) inS = !inS;
    if (c == '"' && !inS) inD = !inD;
    if (!inS && !inD && c == '/' && line[i + 1] == '/') return line.substring(0, i);
  }
  return line;
}

/// Lower-case identifiers, keys and asset paths ('user', 'en',
/// 'assets/brand/g.png', 'error-banner') are machine values, not text.
final _machine = RegExp(r'^[a-z0-9_./-]*$');

bool _looksLikeText(String literal) {
  if (_machine.hasMatch(literal.substring(1, literal.length - 1))) return false;
  final body = literal.substring(1, literal.length - 1)
      .replaceAll(RegExp(r'\$\{[^}]*\}'), ' ')
      .replaceAll(RegExp(r'\$[A-Za-z_]\w*'), ' ');
  final words = RegExp(r'[A-Za-z]{2,}').allMatches(body).map((m) => m.group(0)!);
  return words.any((w) => !_brandWords.contains(w));
}

final _lit = RegExp(r"'(?:[^'\\]|\\.)*'" '|' r'"(?:[^"\\]|\\.)*"');

void main() {
  test('T-A3 no hard-coded user-facing strings in widgets and messages', () {
    final sinks = RegExp(
      r'(Text\(|TextSpan\(text:|\blabel:|labelText:|hintText:|helperText:|'
      r'tooltip:|\btitle:|semanticsLabel:|message:|SnackBar\(|ApiException\(|'
      r'caption:|suffixText:|helpText:|saveText:|value:\s*busy)\s*(const\s+)?'
      r"""('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")""");
    final problems = <String>[];
    for (final f in _libFiles()) {
      final lines = f.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        final code = _code(lines[i]);
        for (final m in sinks.allMatches(code)) {
          final lit = m.group(3)!;
          if (_allowed.contains(lit)) continue;
          if (_looksLikeText(lit)) problems.add('${f.path}:${i + 1}: $lit');
        }
      }
    }
    expect(problems, isEmpty, reason: 'Move these to the ARB files:\n${problems.join('\n')}');
  });

  test('T-A3 no string literal as a branch of a real ternary', () {
    // A ternary is a `?` with whitespace on both sides (dart format), so
    // `?.`, `??`, `?[` and nullable types never match. `key: 'value'` pairs
    // have no ` ? ` before them on the line.
    final trueBranch = RegExp(r"""\s\?\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*:""");
    final falseBranch = RegExp(r"""\s\?\s[^;?]*?:\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")""");
    final problems = <String>[];
    for (final f in _libFiles()) {
      final lines = f.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        final code = _code(lines[i]);
        for (final re in [trueBranch, falseBranch]) {
          for (final m in re.allMatches(code)) {
            final lit = m.group(1)!;
            if (_allowed.contains(lit)) continue;
            if (_looksLikeText(lit)) problems.add('${f.path}:${i + 1}: $lit');
          }
        }
      }
    }
    expect(problems, isEmpty, reason: problems.join('\n'));
  });

  test('C2: no Dart code compares or parses ApiException.message', () {
    final bad = RegExp(r'message\.contains\(|message\s*==|message\.startsWith\(|'
        r'RegExp\([^)]*\)\.(firstMatch|hasMatch|allMatches)\([^)]*\.message');
    final problems = <String>[];
    for (final f in _libFiles()) {
      final lines = f.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        final code = _code(lines[i]);
        if (!bad.hasMatch(code)) continue;
        // The socket's machine string 'unauthorized' is allowed by name.
        if (f.path.endsWith('realtime_service.dart') && code.contains("'unauthorized'")) continue;
        problems.add('${f.path}:${i + 1}: ${code.trim()}');
      }
    }
    expect(problems, isEmpty, reason: problems.join('\n'));
  });

  test('the scan finds the literals it is meant to find (self-check)', () {
    expect(_looksLikeText("'Try again'"), isTrue);
    expect(_looksLikeText("'Nexus'"), isFalse);
    expect(_looksLikeText("'Face ID'"), isFalse);
    expect(_looksLikeText("'\$name'"), isFalse);
    expect(_lit.hasMatch("x = 'a'"), isTrue);
  });

  test("compareChangeText and the Trends 'New' are translated (machine value unchanged)", () {
    final en = lookupAppLocalizations(const Locale('en'));
    final ar = lookupAppLocalizations(const Locale('ar'));
    expect(compareChangeText(en, 'new'), 'New');
    expect(compareChangeText(ar, 'new'), 'جديد');
    expect(compareChangeText(ar, '-8%'), '−8%');
    expect(formatChange(double.infinity, en), 'New');
    expect(formatChange(double.infinity, ar), 'جديد');
    expect(formatChange(null, ar), '—');
  });
}
