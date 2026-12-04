import 'package:flutter/material.dart';
import '../core/design.dart';
import '../core/l10n.dart';

/// "Refunded" / "Partly refunded": the same neutral outline tag as [OwnReceiptTag].
/// Not tappable; read as its text.
class RefundTag extends StatelessWidget {
  final Color color;
  final bool full;
  const RefundTag({super.key = const ValueKey('refund-tag'), required this.color, required this.full});

  @override
  Widget build(BuildContext context) => Container(
        constraints: const BoxConstraints(minHeight: 22),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(11),
          border: Border.all(color: color, width: 1.5),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          ExcludeSemantics(child: Icon(Icons.undo_rounded, size: 13, color: color)),
          const SizedBox(width: 4),
          // Flexible: on a narrow row the words wrap, never clip or overflow.
          Flexible(
            child: Text(full ? context.l10n.receiptRefunded : context.l10n.receiptPartlyRefunded,
                style: NxType.body(12, weight: FontWeight.w700, color: color)),
          ),
        ]),
      );
}
