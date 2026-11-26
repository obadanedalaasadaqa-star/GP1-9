import 'package:flutter/material.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/l10n.dart';
import '../core/validators.dart';

/// Live strength bar + requirement checklist for a password field.
/// Rebuilds as [controller] changes; hidden while the field is empty.
/// The bar and the icons carry the colour; the text stays in [Nx.text] so it
/// is readable on both grounds (12 pt minimum). Under Reduce Motion the bar
/// shows its final state at once.
class PasswordMeter extends StatelessWidget {
  final TextEditingController controller;
  final Color textMuted;
  final Color track;

  const PasswordMeter({
    super.key,
    required this.controller,
    required this.textMuted,
    required this.track,
  });

  static (int, String, Color) _level(AppLocalizations l, PasswordStrength s) => switch (s) {
    PasswordStrength.weak   => (1, l.pwWeak,   AppColors.alert),
    PasswordStrength.fair   => (2, l.pwFair,   AppColors.amber),
    PasswordStrength.good   => (3, l.pwGood,   AppColors.cobaltLight),
    PasswordStrength.strong => (4, l.pwStrong, AppColors.teal),
  };

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    return ValueListenableBuilder<TextEditingValue>(
      valueListenable: controller,
      builder: (context, value, _) {
        final password = value.text;
        if (password.isEmpty) return const SizedBox.shrink();
        final l = context.l10n;
        final (filled, label, color) = _level(l, passwordStrength(password));

        return Padding(
          padding: const EdgeInsets.only(top: 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Four-segment strength bar + label
              Row(
                children: [
                  for (var i = 0; i < 4; i++) ...[
                    Expanded(
                      child: AnimatedContainer(
                        duration: reduceMotion ? Duration.zero : const Duration(milliseconds: 250),
                        height: 8,
                        decoration: BoxDecoration(
                          color: i < filled ? color : track,
                          borderRadius: BorderRadius.circular(4),
                        ),
                      ),
                    ),
                    if (i < 3) const SizedBox(width: 5),
                  ],
                  const SizedBox(width: 10),
                  SizedBox(
                    width: 48,
                    child: Text(label,
                      textAlign: TextAlign.end,
                      style: NxType.display(12, color: nx.text, weight: FontWeight.w700)),
                  ),
                ],
              ),
              const SizedBox(height: 10),

              // Requirement checklist
              for (final rule in passwordRules)
                Padding(
                  padding: const EdgeInsets.only(bottom: 4),
                  child: Row(
                    children: [
                      Icon(
                        rule.test(password)
                            ? Icons.check_circle_rounded
                            : Icons.radio_button_unchecked_rounded,
                        size: 14,
                        color: rule.test(password) ? AppColors.teal : textMuted,
                      ),
                      const SizedBox(width: 8),
                      Flexible(child: Text(rule.label(l), style: NxType.mono(12, color: nx.text))),
                    ],
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}
