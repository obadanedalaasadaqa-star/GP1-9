import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/budget_models.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/receipt_model.dart';
import 'budget_alert.dart';

/// Bottom sheet shown when a store sends the user a receipt (live, via the socket).
class NewReceiptSheet extends StatefulWidget {
  final Receipt receipt;
  final VoidCallback onViewArchive;
  final VoidCallback onDone;

  /// Budget alerts caused by this receipt (they arrive just after it); each
  /// one shows as a banner above the buttons.
  final ValueListenable<List<BudgetAlert>>? alerts;

  const NewReceiptSheet({
    super.key,
    required this.receipt,
    required this.onViewArchive,
    required this.onDone,
    this.alerts,
  });

  static const maxItems = 4;

  @override
  State<NewReceiptSheet> createState() => _NewReceiptSheetState();
}

class _NewReceiptSheetState extends State<NewReceiptSheet> {
  @override
  void initState() {
    super.initState();
    HapticFeedback.mediumImpact();
  }

  /// The server builds items[i] and lineItems[i] from one list, so when the two
  /// line up, row [i] is the tax, discount or points-reward line of a POS bill and shows our word for it.
  static String? _ownLine(Receipt r, int i, AppLocalizations l) {
    final lines = r.lineItems;
    if (lines == null || lines.length != r.items.length) return null;
    return switch (lines[i].kind) {
      'tax' => l.receiptTaxLine, 'discount' => l.receiptDiscountLine, 'credit' => l.receiptRewardLine, _ => null,
    };
  }

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    const ink = AppColors.ink;
    const muted = AppColors.textMutedLight;

    final r = widget.receipt;
    final catColor = CategoryColors.map[r.category] ?? AppColors.lime;
    final shown = r.items.take(NewReceiptSheet.maxItems).toList();
    final more = r.items.length - shown.length;
    final earned = r.storePoints?.earned ?? 0;

    return SingleChildScrollView( // scrolls when the sheet is taller than the screen (small phones, budget alerts)
      child: NxSheet(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l.newReceiptCaps,
            textAlign: TextAlign.center,
            style: NxType.label(nx.muted)),
          const SizedBox(height: 14),

          // The receipt, printed on a slip
          Padding(
            // Room for the hard shadow: physical, never mirrored.
            padding: const EdgeInsets.fromLTRB(6, 0, 12, 8),
            child: Transform.rotate(
              angle: -0.017,
              child: Stack(
                clipBehavior: Clip.none,
                children: [
                  Container(
                    decoration: BoxDecoration(boxShadow: [
                      BoxShadow(color: nx.shadow, offset: const Offset(5, 6)),
                    ]),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const ReceiptEdge(color: Colors.white, up: true),
                        Container(
                          color: Colors.white,
                          padding: const EdgeInsetsDirectional.fromSTEB(18, 12, 18, 14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  NxIconTile(icon: categoryIcon(r.category),
                                    color: catColor, size: 40),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(context.asSent(r.storeName),
                                          style: NxType.display(20, color: ink,
                                            height: 1.1)),
                                        if (r.storeSpecialty != null) ...[
                                          const SizedBox(height: 2),
                                          Text(context.asSent(r.storeSpecialty!),
                                            key: const ValueKey('new-receipt-specialty'),
                                            style: NxType.body(13, color: muted)),
                                        ],
                                        const SizedBox(height: 2),
                                        Text(context.asSent(categoryLabel(l, r.category)),
                                          style: NxType.mono(12, color: muted,
                                            letterSpacing: 0.5)),
                                      ],
                                    ),
                                  ),
                                ],
                              ),
                              if (shown.isNotEmpty) ...[
                                const SizedBox(height: 12),
                                const DashedRule(color: ink),
                                const SizedBox(height: 10),
                                for (var i = 0; i < shown.length; i++)
                                  Padding(
                                    padding: const EdgeInsets.symmetric(vertical: 2),
                                    child: Text(_ownLine(r, i, l) ?? context.asSent(shown[i]),
                                      style: NxType.mono(13, color: ink)),
                                  ),
                                if (more > 0)
                                  Padding(
                                    padding: const EdgeInsets.only(top: 4),
                                    child: Text(l.andMore(more),
                                      style: NxType.mono(12, color: muted)),
                                  ),
                              ],
                              const SizedBox(height: 10),
                              const DashedRule(color: ink),
                              const SizedBox(height: 10),
                              Text(context.fmt.amountText(r.totalAmount),
                                key: const ValueKey('new-receipt-total'),
                                semanticsLabel: context.fmt.amountSemantics(r.totalAmount),
                                style: NxType.display(38, color: ink,
                                  letterSpacing: -1.5, height: 1)),
                            ],
                          ),
                        ),
                        const ReceiptEdge(color: Colors.white),
                      ],
                    ),
                  ),
                  if (earned > 0)
                  PositionedDirectional(
                    end: -6, bottom: 22,
                    child: Transform.rotate(
                      angle: -0.2,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12, vertical: 8),
                        decoration: BoxDecoration(
                          color: AppColors.lime,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(color: ink, width: 2.5)),
                        child: Text(l.pointsShort(earned, context.ltr('+$earned')),
                          style: NxType.display(17, color: ink)),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (r.storePoints != null) ...[
            const SizedBox(height: 8),
            Text(l.pointsBalanceNow(context.ltr('${r.storePoints!.balance}')),
              textAlign: TextAlign.center,
              style: NxType.mono(14, color: nx.text, weight: FontWeight.w500)),
          ],
          const SizedBox(height: 16),

          // Budget alerts for this receipt
          if (widget.alerts != null)
            ValueListenableBuilder<List<BudgetAlert>>(
              valueListenable: widget.alerts!,
              builder: (_, alerts, _) => Column(
                children: [
                  for (final a in alerts) ...[
                    BudgetAlertBanner(alert: a),
                    const SizedBox(height: 12),
                  ],
                ],
              ),
            ),

          // Buttons
          ElevatedButton(
            onPressed: widget.onViewArchive,
            style: NxButtonStyle.solid(nx),
            child: Text(l.viewInArchive),
          ),
          const SizedBox(height: 4),
          TextButton(
            onPressed: widget.onDone,
            child: Text(l.done,
              style: NxType.body(15, color: nx.text, weight: FontWeight.w700)),
          ),
        ],
      ),
    ));
  }
}
