import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../core/ai_chat_session.dart';
import '../core/realtime_service.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/money.dart';
import '../core/receipt_model.dart';
import 'ai_screen.dart';

/// Full receipt: store, date and time, every item with its price, and the total.
/// Opened by tapping a receipt on Home or in the Archive.
class ReceiptDetailScreen extends StatelessWidget {
  final Receipt receipt;
  const ReceiptDetailScreen({super.key, required this.receipt});

  /// Push the receipt. The shell's AI chat session (if any) is passed on, so
  /// "Ask Nexus about this" continues the same chat.
  static Future<void> open(BuildContext context, Receipt receipt) {
    final realtime = context.read<RealtimeService?>();
    final session = context.read<AiChatSession?>();
    final screen = ReceiptDetailScreen(receipt: receipt);
    if (realtime == null && session == null) {
      return Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen));
    }
    return Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => MultiProvider(
        providers: [
          if (realtime != null)
            ChangeNotifierProvider<RealtimeService>.value(value: realtime),
          if (session != null)
            ChangeNotifierProvider<AiChatSession>.value(value: session),
        ],
        child: screen,
      ),
    ));
  }

  /// "Sun, 8 Nov 2026 · 23:39" in the phone's time zone.
  static String formatDateTime(DateTime d, [AppLocalizations? l10n]) =>
      Fmt(l10n ?? AppStrings.current).dateTime(d);

  /// Unit prices keep the fils when there are any (7.995), else 2 decimals (1.25).
  static String formatUnitPrice(double v) {
    final fils = (v * 1000).round();
    return formatJd(v, decimals: fils % 10 == 0 ? 2 : 3);
  }

  @override
  Widget build(BuildContext context) {
    final nx        = Nx.of(context);
    final l10n      = context.l10n;
    final fmt       = context.fmt;
    final arabic    = context.isArabic;
    final catColor  = CategoryColors.of(receipt.category);
    final onPage    = catColor == AppColors.cobalt ? Colors.white : AppColors.ink;
    final lines     = receipt.lineItems;
    final itemCount = lines == null
        ? receipt.items.length
        : lines.fold<int>(0, (s, l) => s + l.qty);
    const ink   = AppColors.ink;
    const muted = AppColors.textMutedLight;
    final d = receipt.date;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: onPage == Colors.white ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
      child: Scaffold(
      backgroundColor: catColor,
      body: SafeArea(
        child: Column(
          children: [
            // ── Header ─────────────────────────────────────────────────
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(20, 10, 20, 0),
              child: Row(
                children: [
                  const NxBackButton(),
                  Expanded(
                    child: Text(l10n.receiptTitle,
                      textAlign: TextAlign.center,
                      style: NxType.mono(13, color: onPage,
                        weight: FontWeight.w500)),
                  ),
                  const SizedBox(width: 44),
                ],
              ),
            ),
            Expanded(
              child: SingleChildScrollView(
                // Physical on purpose: the extra 4 on the right is room for
                // the hard shadow, which never mirrors (design 3.5).
                padding: const EdgeInsets.fromLTRB(22, 20, 26, 24),
                child: Transform.rotate(
                  angle: 0.0175,
                  child: Stack(
                    clipBehavior: Clip.none,
                    children: [
                      Container(
                        decoration: const BoxDecoration(boxShadow: [
                          BoxShadow(color: ink, offset: Offset(6, 8)),
                        ]),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            const ReceiptEdge(color: Colors.white, up: true),
                            Container(
                              color: Colors.white,
                              padding: const EdgeInsets.fromLTRB(22, 16, 22, 18),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  // ── Store ──────────────────────────────
                                  Row(
                                    children: [
                                      NxIconTile(
                                        icon: categoryIcon(receipt.category),
                                        color: catColor, size: 48, tilt: -5),
                                      const SizedBox(width: 12),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(context.asSent(receipt.storeName),
                                              style: NxType.display(24,
                                                color: ink, height: 1.05)),
                                            const SizedBox(height: 4),
                                            // No maxLines: two lines are fine (7.1 #5).
                                            Text(
                                              '${context.asSent(categoryLabel(l10n, receipt.category).toUpperCase())} · '
                                              '${fmt.dayLine(d)}',
                                              key: const ValueKey('receipt-category-line'),
                                              style: NxType.mono(12, color: muted,
                                                letterSpacing: 0.5)),
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 10),
                                  Text(fmt.dateTime(receipt.date),
                                    style: NxType.mono(12, color: ink)),
                                  const SizedBox(height: 2),
                                  Text(l10n.receiptNumber(
                                      context.ltr(receipt.id.split('-').first.toUpperCase())),
                                    style: NxType.mono(12, color: muted,
                                      letterSpacing: 0.5)),
                                  const SizedBox(height: 14),
                                  const DashedRule(color: ink),
                                  const SizedBox(height: 14),

                                  // ── Items ──────────────────────────────
                                  if (lines != null)
                                    for (final l in lines)
                                      _LineRow(
                                        name: context.asSent(l.name),
                                        detail: '${context.ltr('${l.qty} × ${formatUnitPrice(l.unitPrice)}')}'
                                            '${l10n.unitSuffix}',
                                        amount: '${formatJd(l.lineTotal)}${l10n.unitSuffix}',
                                      )
                                  else ...[
                                    if (receipt.items.isEmpty)
                                      Text(l10n.noItemsListed,
                                        style: NxType.mono(12.5, color: muted))
                                    else
                                      for (final item in receipt.items)
                                        _LineRow(name: context.asSent(item)),
                                    const SizedBox(height: 4),
                                    Text(l10n.itemPricesNotSaved,
                                      // Plex Arabic has no italic; a synthetic slant
                                      // breaks the letters (design review S3).
                                      style: NxType.body(12, color: muted).copyWith(
                                        fontStyle: context.isArabic ? FontStyle.normal : FontStyle.italic)),
                                  ],

                                  const SizedBox(height: 10),
                                  const DashedRule(color: ink),
                                  const SizedBox(height: 12),

                                  // ── Totals ─────────────────────────────
                                  Row(
                                    children: [
                                      Text(l10n.totalLabel, style: NxType.label(muted)),
                                      Text(l10n.itemsCount(itemCount),
                                        style: NxType.mono(12, color: muted,
                                          letterSpacing: 0)),
                                    ],
                                  ),
                                  const SizedBox(height: 2),
                                  Align(
                                    alignment: AlignmentDirectional.centerStart,
                                    child: FittedBox(
                                      fit: BoxFit.scaleDown,
                                      child: arabic
                                          // «52.40 د.أ»: the figure stays tight
                                          // (latin), the unit is a smaller span.
                                          ? Text.rich(
                                              key: const ValueKey('receipt-total'),
                                              semanticsLabel: fmt.amountSemantics(receipt.totalAmount),
                                              TextSpan(children: [
                                                TextSpan(text: formatJd(receipt.totalAmount),
                                                  style: NxType.display(46, color: ink,
                                                    letterSpacing: -2, height: 1, latin: true)),
                                                TextSpan(text: l10n.unitSuffix,
                                                  style: NxType.display(22, color: ink,
                                                    weight: FontWeight.w700)),
                                              ]))
                                          : Text('${formatJd(receipt.totalAmount)} JD',
                                              key: const ValueKey('receipt-total'),
                                              style: NxType.display(46, color: ink,
                                                letterSpacing: -2, height: 1)),
                                    ),
                                  ),
                                  const SizedBox(height: 16),
                                  SizedBox(
                                    height: 38,
                                    child: CustomPaint(
                                      painter: _BarcodePainter(receipt.id)),
                                  ),
                                  const SizedBox(height: 10),
                                  Text(l10n.receiptFooter,
                                    textAlign: TextAlign.center,
                                    style: NxType.mono(12, color: muted,
                                      letterSpacing: 3)),
                                ],
                              ),
                            ),
                            const ReceiptEdge(color: Colors.white),
                          ],
                        ),
                      ),
                      if (receipt.pointsEarned > 0)
                        PositionedDirectional(
                          end: -14, bottom: 96,
                          child: Container(
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              border: Border.all(color: ink, width: 3)),
                            child: NxStamp(
                              value: '+${receipt.pointsEarned}',
                              caption: l10n.stampPoints,
                              color: ink, fill: AppColors.lime,
                              size: 92, tilt: -14),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ),

            // ── Actions ────────────────────────────────────────────────
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(22, 4, 22, 16),
              child: Row(
                children: [
                  Expanded(
                    child: ElevatedButton(
                      onPressed: () => AiScreen.open(context, tab: AiTab.ask,
                        draft: l10n.askDraftStore(receipt.storeName)),
                      style: NxButtonStyle.solid(nx, fill: ink, text: Colors.white),
                      // One line, shrunk if needed at 320 (7.1 #9).
                      child: FittedBox(
                        fit: BoxFit.scaleDown,
                        child: Text(l10n.askNexusAboutThis, maxLines: 1),
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  OutlinedButton(
                    onPressed: () => Navigator.of(context).maybePop(),
                    style: NxButtonStyle.outline(nx, color: onPage),
                    child: Text(l10n.done),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    ),
    );
  }
}

class _LineRow extends StatelessWidget {
  final String name;
  final String? detail;
  final String? amount;

  const _LineRow({required this.name, this.detail, this.amount});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            // Not Flexible: a flex child would reserve half the row and the
            // leader would stop short of the amount.
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 190),
              child: Text(name,
                style: NxType.mono(13.5, color: AppColors.ink)),
            ),
            if (amount != null) ...[
              const SizedBox(width: 6),
              const Expanded(
                child: Padding(
                  padding: EdgeInsets.only(bottom: 4),
                  child: DashedRule(color: AppColors.dotted, dash: 2, gap: 3),
                ),
              ),
              const SizedBox(width: 6),
              Text(amount!,
                style: NxType.mono(13.5, color: AppColors.ink,
                  weight: FontWeight.w500)),
            ],
          ],
        ),
        if (detail != null) ...[
          const SizedBox(height: 1),
          Text(detail!,
            style: NxType.mono(12, color: AppColors.textMutedLight)),
        ],
      ],
    ),
  );
}

/// Decorative barcode, the same for the same receipt.
class _BarcodePainter extends CustomPainter {
  final String seed;
  _BarcodePainter(this.seed);

  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()..color = AppColors.ink;
    final codes = seed.codeUnits;
    var x = 0.0;
    var i = 0;
    while (x < size.width) {
      final c = codes.isEmpty ? 7 : codes[i % codes.length] + i;
      final bar = 1.0 + c % 3;
      final gap = 1.5 + (c ~/ 3) % 3;
      canvas.drawRect(
        Rect.fromLTWH(x, 0, bar.clamp(0, size.width - x), size.height), p);
      x += bar + gap;
      i++;
    }
  }

  @override
  bool shouldRepaint(_BarcodePainter old) => old.seed != seed;
}
