// T-A10 (Phase 14, design 2.2): NxType's Arabic rules, and English unchanged.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:nexus_app/core/design.dart';
import 'package:nexus_app/core/locale_provider.dart';

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  void arabic() {
    LocaleProvider.currentCode = 'ar';
    addTearDown(() => LocaleProvider.currentCode = 'en');
  }

  testWidgets('English is the same style as before', (tester) async {
    expect(NxType.display(40), GoogleFonts.bricolageGrotesque(
      fontSize: 40, fontWeight: FontWeight.w800, letterSpacing: -40 * 0.035));
    expect(NxType.body(14), GoogleFonts.instrumentSans(fontSize: 14, fontWeight: FontWeight.w500));
    expect(NxType.mono(12, letterSpacing: 1), GoogleFonts.dmMono(fontSize: 12, fontWeight: FontWeight.w400, letterSpacing: 1));
    expect(NxType.label(Colors.black), GoogleFonts.dmMono(
      fontSize: 12, fontWeight: FontWeight.w400, color: Colors.black, letterSpacing: 1.5));
  });

  testWidgets('Arabic: tracking 0, height floors, 12 pt floor, fallbacks, label w600', (tester) async {
    arabic();
    final d = NxType.display(40, letterSpacing: -1.8);
    expect(d.letterSpacing, 0);
    expect(d.height, 1.3);
    expect(d.fontFamilyFallback, contains(NxType.arabicDisplay));
    expect(NxType.display(40, height: 0.98).height, 1.3);
    expect(NxType.display(40, height: 1.6).height, 1.6);

    final b = NxType.body(11);
    expect(b.fontSize, 12);
    expect(b.height, 1.5);
    expect(b.letterSpacing, 0);
    expect(b.fontFamilyFallback, contains(NxType.arabicText));
    expect(NxType.body(14, height: 1.2).height, 1.4);

    final m = NxType.mono(11, letterSpacing: 1);
    expect(m.fontSize, 12);
    expect(m.letterSpacing, 0);
    expect(m.height, 1.4);
    expect(NxType.mono(13, height: 1.0).height, 1.35);
    expect(m.fontFamily, NxType.arabicText);

    final l = NxType.label(Colors.black);
    expect(l.fontWeight, FontWeight.w600);
    expect(l.letterSpacing, 0);
    expect(l.height, 1.35);
    expect(l.fontFamily, NxType.arabicText);
  });

  testWidgets('latin: true keeps the English style in Arabic', (tester) async {
    final english = NxType.display(78, letterSpacing: -3, height: 0.95);
    arabic();
    expect(NxType.display(78, letterSpacing: -3, height: 0.95, latin: true), english);
    expect(NxType.mono(13, latin: true).fontFamilyFallback ?? const [], isNot(contains(NxType.arabicText)));
  });

  testWidgets('wordmark is the same in both languages', (tester) async {
    final en = NxType.wordmark(72, Colors.white, letterSpacing: -4, height: 1);
    arabic();
    expect(NxType.wordmark(72, Colors.white, letterSpacing: -4, height: 1), en);
  });
}
