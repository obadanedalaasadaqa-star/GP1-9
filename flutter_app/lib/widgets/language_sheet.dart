import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart' show AttributedString, LocaleStringAttribute;
import 'package:provider/provider.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/l10n.dart';
import '../core/locale_provider.dart';

/// The two app languages, each named in its own language (never translated).
class AppLanguage {
  final String code;
  final String name;
  final TextDirection direction;
  const AppLanguage(this.code, this.name, this.direction);

  /// Fixed order in both languages: English first, then العربية (design 4.2).
  static const all = [
    AppLanguage('en', 'English', TextDirection.ltr),
    AppLanguage('ar', 'العربية', TextDirection.rtl),
  ];

  static AppLanguage of(String code) =>
      all.firstWhere((l) => l.code == code, orElse: () => all.first);
}

/// Profile → Appearance → Language (design 4.2): an [NxSheet] with two
/// option rows. Tapping the current one closes the sheet; tapping the other
/// closes the sheet first, then switches the app (no confirm, no snackbar).
class LanguageSheet extends StatelessWidget {
  const LanguageSheet({super.key});

  static Future<void> show(BuildContext context) => showModalBottomSheet<void>(
        context: context,
        backgroundColor: Colors.transparent,
        isScrollControlled: true,
        builder: (_) => const LanguageSheet(),
      );

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final provider = context.watch<LocaleProvider?>();
    final current = provider?.code ?? LocaleProvider.currentCode;

    void choose(String code) {
      Navigator.of(context).pop();
      if (code != current) provider?.setLanguage(code);
    }

    return NxSheet(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Semantics(
            header: true,
            child: Text(l.language, style: NxType.display(26, color: nx.text)),
          ),
          const SizedBox(height: 16),
          for (final (i, lang) in AppLanguage.all.indexed) ...[
            if (i > 0) const SizedBox(height: 10),
            _Option(
              lang: lang,
              selected: lang.code == current,
              onTap: () => choose(lang.code),
            ),
          ],
          const SizedBox(height: 16),
          Text(l.languageSheetFooter,
            style: NxType.body(12.5, color: nx.muted)),
        ],
      ),
    );
  }
}

class _Option extends StatelessWidget {
  final AppLanguage lang;
  final bool selected;
  final VoidCallback onTap;
  const _Option({required this.lang, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    return Semantics(
      key: ValueKey('language-option-${lang.code}'),
      button: true,
      selected: selected,
      inMutuallyExclusiveGroup: true,
      // Each name is read in its own voice (design 4.2 / 8): «العربية» with
      // the Arabic voice in the English app, "English" with the English one.
      attributedLabel: AttributedString(lang.name, attributes: [
        LocaleStringAttribute(
          range: TextRange(start: 0, end: lang.name.length),
          locale: Locale(lang.code)),
      ]),
      excludeSemantics: true,
      child: Pressable(
        onTap: onTap,
        child: Container(
          height: 60,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          decoration: BoxDecoration(
            color: nx.card,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(
              color: selected ? nx.accent : nx.line,
              width: selected ? 2.5 : 2),
          ),
          // The row follows the app direction: label at the start, check at
          // the end. The label itself uses its own language and direction.
          child: Row(
            children: [
              Expanded(
                child: Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: Text(lang.name,
                    locale: Locale(lang.code),
                    textDirection: lang.direction,
                    style: NxType.body(16, weight: FontWeight.w700, color: nx.text)),
                ),
              ),
              Container(
                width: 28, height: 28,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: selected ? nx.accent : null,
                  border: selected ? null : Border.all(color: nx.line, width: 2),
                ),
                child: selected
                    ? Icon(Icons.check_rounded, size: 18,
                        color: nx.dark ? AppColors.ink : Colors.white)
                    : null,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
