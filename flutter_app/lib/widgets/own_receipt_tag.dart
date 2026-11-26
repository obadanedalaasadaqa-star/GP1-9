import 'package:flutter/material.dart';
import '../core/design.dart';
import '../core/l10n.dart';

/// "Added by you" (design 0.3): a neutral outline tag on receipts the user
/// added himself. Not tappable; read as its text.
class OwnReceiptTag extends StatelessWidget {
  final Color color;
  const OwnReceiptTag({super.key, required this.color});

  @override
  Widget build(BuildContext context) => Container(
        key: const ValueKey('own-tag'),
        height: 22,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(11),
          border: Border.all(color: color, width: 1.5),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          ExcludeSemantics(child: Icon(Icons.person_outline_rounded, size: 13, color: color)),
          const SizedBox(width: 4),
          Text(context.l10n.ownTag, style: NxType.body(12, weight: FontWeight.w700, color: color)),
        ]),
      );
}
