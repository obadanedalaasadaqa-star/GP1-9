import 'dart:math' as math;
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../core/ai_chat_session.dart';
import '../core/api_client.dart';
import '../core/offline_cache.dart';
import '../core/realtime_service.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/money.dart';
import '../core/receipt_model.dart';
import '../core/reminders.dart';
import '../core/report_pdf_file.dart';
import '../widgets/own_receipt_tag.dart';
import 'ai_screen.dart';
import 'own_receipt_form_screen.dart';

/// Full receipt: store, date and time, every item with its price, and the total.
/// Opened by tapping a receipt on Home or in the Archive. Receipts the user
/// added himself (Phase 13) can be edited and deleted here.
class ReceiptDetailScreen extends StatefulWidget {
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
  State<ReceiptDetailScreen> createState() => _ReceiptDetailScreenState();
}

class _ReceiptDetailScreenState extends State<ReceiptDetailScreen> {
  late Receipt receipt = widget.receipt;
  bool _deleting = false;
  bool _sharing = false;
  final _slipKey = GlobalKey(); // the picture is cut from the slip only, never the points card (S126)
  final _shareKey = GlobalKey();

  static String formatUnitPrice(double v) => ReceiptDetailScreen.formatUnitPrice(v);

  Future<void> _edit() async {
    final saved = await OwnReceiptFormScreen.open(context, edit: receipt);
    if (saved != null && mounted) setState(() => receipt = saved);
  }

  /// The slip as a PNG for the share sheet. The file lives only while the sheet is open
  /// (ReportPdfFile). Errors show a fixed text, never the exception or a path (S127).
  Future<void> _share() async {
    if (_sharing) return;
    setState(() => _sharing = true);
    final messenger = ScaffoldMessenger.of(context);
    final failed = context.l10n.shareReceiptFailed;
    final button = _shareKey.currentContext?.findRenderObject();
    final origin = button is RenderBox && button.hasSize ? button.localToGlobal(Offset.zero) & button.size : null;
    final d = receipt.date;
    String two(int n) => n.toString().padLeft(2, '0');
    final name = 'Nexus-receipt-${d.year}-${two(d.month)}-${two(d.day)}.png';
    try {
      final boundary = _slipKey.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      // shortcut: a very long receipt is drawn at a lower pixel ratio (less sharp) to stay under the
      // largest texture (16,384 px); a better split is only worth it if bills this long are common.
      final ratio = math.min(3.0, 12000 / boundary.size.height);
      final image = await boundary.toImage(pixelRatio: ratio);
      final data = await image.toByteData(format: ui.ImageByteFormat.png);
      image.dispose();
      if (!mounted) return; // the session ended meanwhile: no share sheet over the sign-in screen
      await ReportPdfFile.share(data!.buffer.asUint8List(), name, origin: origin, mimeType: 'image/png');
    } catch (_) {
      if (mounted) messenger.showSnackBar(SnackBar(content: Text(failed)));
    } finally {
      if (mounted) setState(() => _sharing = false);
    }
  }

  Future<void> _delete() async {
    if (_deleting) return;
    final nx = Nx.of(context);
    final l = context.l10n;
    // Clip the raw name first, then isolate it (design 15.1).
    final body = l.deleteReceiptBody(formatJd(receipt.totalAmount), context.asSent(clipName(receipt.storeName)));
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l.deleteReceiptTitle),
        content: Text(body, key: const ValueKey('delete-receipt-body')),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: Text(l.cancel)),
          TextButton(
            key: const ValueKey('receipt-delete-confirm'),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l.deleteAction, style: NxType.body(14, color: nx.danger, weight: FontWeight.w700)),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    final realtime = context.read<RealtimeService?>();
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    final gen = OfflineCache.generation;
    setState(() => _deleting = true);
    try {
      await ApiClient.deleteOwnReceipt(receipt.id);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _deleting = false);
      // The server's words (404, 500) or the no-connection text; else ours.
      final text = e.fromServer ? context.asSent(e.message) : e.isNoConnection ? e.message : l.ownDeleteFailed;
      messenger.showSnackBar(SnackBar(content: Text(text)));
      return;
    }
    try {
      await OfflineCache.removeReceipt(receipt.id, generation: gen);
    } catch (_) {
      // Best effort: the next load replaces the cache anyway.
    }
    realtime?.bumpRefresh();
    navigator.pop();
    messenger.showSnackBar(SnackBar(content: Text(l.receiptDeleted)));
  }

  @override
  Widget build(BuildContext context) {
    final nx        = Nx.of(context);
    final l10n      = context.l10n;
    final fmt       = context.fmt;
    final arabic    = context.isArabic;
    final own       = receipt.isOwn;
    final catColor  = CategoryColors.of(receipt.category);
    final onPage    = CategoryColors.onColor(receipt.category);
    final lines     = receipt.lineItems;
    final amountOnly = lines == null && receipt.items.isEmpty;
    final itemCount = lines == null
        ? receipt.items.length
        : lines.where((l) => l.kind == null).fold<int>(0, (s, l) => s + l.qty);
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
                  // Own receipts have two buttons on the right: this keeps the title centred.
                  if (own) const SizedBox(width: 52),
                  Expanded(
                    child: Text(l10n.receiptTitle,
                      textAlign: TextAlign.center,
                      style: NxType.mono(13, color: onPage,
                        weight: FontWeight.w500)),
                  ),
                  Tooltip(
                    message: l10n.shareReceipt,
                    child: Pressable(
                      key: _shareKey,
                      onTap: _sharing ? null : _share,
                      child: Container(
                        key: const ValueKey('receipt-share'),
                        width: 44, height: 44,
                        decoration: BoxDecoration(shape: BoxShape.circle,
                          border: Border.all(color: onPage, width: 2)),
                        child: _sharing
                            ? Center(child: SizedBox(width: 18, height: 18,
                                child: CircularProgressIndicator(strokeWidth: 2.5, color: onPage)))
                            : Icon(Icons.ios_share_rounded, size: 22, color: onPage),
                      ),
                    ),
                  ),
                  if (own) ...[
                    const SizedBox(width: 8),
                    Tooltip(
                      message: l10n.deleteReceiptTooltip,
                      child: Pressable(
                        key: const ValueKey('receipt-delete'),
                        onTap: _deleting ? null : _delete,
                        child: Container(
                          width: 44, height: 44,
                          decoration: BoxDecoration(shape: BoxShape.circle,
                            border: Border.all(color: onPage, width: 2)),
                          child: _deleting
                              ? Center(child: SizedBox(width: 18, height: 18,
                                  child: CircularProgressIndicator(strokeWidth: 2.5, color: onPage)))
                              : Icon(Icons.delete_outline_rounded, size: 22, color: onPage),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
            Expanded(
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                // Only the slip is in the shared picture: its page padding is inside, on the same ground.
                RepaintBoundary(
                  key: _slipKey,
                  child: ColoredBox(
                    color: catColor,
                    child: Padding(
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
                                            if (receipt.storeSpecialty != null) ...[
                                              const SizedBox(height: 2),
                                              Text(context.asSent(receipt.storeSpecialty!),
                                                key: const ValueKey('receipt-specialty'),
                                                style: NxType.body(13, color: muted)),
                                            ],
                                            const SizedBox(height: 4),
                                            // No maxLines: two lines are fine (7.1 #5).
                                            Text(
                                              '${context.asSent(categoryLabel(l10n, receipt.category).toUpperCase())} · '
                                              '${fmt.dayLine(d)}',
                                              key: const ValueKey('receipt-category-line'),
                                              style: NxType.mono(12, color: muted,
                                                letterSpacing: 0.5)),
                                            if (own) ...[
                                              const SizedBox(height: 6),
                                              const OwnReceiptTag(color: ink),
                                            ],
                                          ],
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 10),
                                  // Own receipts: no time of day (the user picked a day).
                                  Text(own ? fmt.weekdayDate(receipt.date) : fmt.dateTime(receipt.date),
                                    style: NxType.mono(12, color: ink)),
                                  const SizedBox(height: 2),
                                  Text(l10n.receiptNumber(
                                      context.ltr(receipt.id.split('-').first.toUpperCase())),
                                    style: NxType.mono(12, color: muted,
                                      letterSpacing: 0.5)),
                                  if (own && receipt.note != null) ...[
                                    const SizedBox(height: 10),
                                    Text(l10n.ownDescriptionLabel, style: NxType.label(muted)),
                                    const SizedBox(height: 4),
                                    Text(context.asSent(receipt.note!),
                                      key: const ValueKey('receipt-note'),
                                      style: NxType.body(13.5, color: ink, height: 1.4)),
                                  ],
                                  const SizedBox(height: 14),
                                  const DashedRule(color: ink),
                                  const SizedBox(height: 14),

                                  // ── Items ──────────────────────────────
                                  if (lines != null)
                                    for (final l in lines)
                                      _LineRow(
                                        // The tax, discount and points-reward lines of a POS bill are ours, so they are in the app's language.
                                        name: l.kind == 'tax'
                                            ? l10n.receiptTaxLine
                                            : l.kind == 'credit' ? l10n.receiptRewardLine
                                            : l.kind == 'discount' ? l10n.receiptDiscountLine : context.asSent(l.name),
                                        detail: l.kind == 'tax' || l.kind == 'credit' || l.kind == 'discount'
                                            ? null
                                            : context.ltr('${l.qty} × ${formatUnitPrice(l.unitPrice)}') + l10n.unitSuffix,
                                        // The credit and the discount are negative: their minus stays in front in Arabic.
                                        amount: l.kind == 'credit' || l.kind == 'discount'
                                            ? '${context.ltr(formatJd(l.lineTotal))}${l10n.unitSuffix}'
                                            : '${formatJd(l.lineTotal)}${l10n.unitSuffix}',
                                      )
                                  else if (own && receipt.items.isEmpty)
                                    Text(l10n.ownAmountOnly,
                                      style: NxType.mono(12.5, color: muted))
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
                                      if (own && amountOnly)
                                        Text(l10n.totalLabelPlain, style: NxType.label(muted))
                                      else ...[
                                        Text(l10n.totalLabel, style: NxType.label(muted)),
                                        Text(l10n.itemsCount(itemCount),
                                          style: NxType.mono(12, color: muted,
                                            letterSpacing: 0)),
                                      ],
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
                                  if (receipt.refunded) ...[
                                    const SizedBox(height: 10),
                                    const DashedRule(color: ink),
                                    const SizedBox(height: 12),
                                    _LineRow(
                                      name: l10n.receiptRefundedLine,
                                      amount: '${context.ltr(formatJd(-receipt.refundedAmount))}${l10n.unitSuffix}',
                                    ),
                                    Text(l10n.receiptYouPaid, style: NxType.label(muted)),
                                    const SizedBox(height: 2),
                                    Align(
                                      alignment: AlignmentDirectional.centerStart,
                                      child: FittedBox(
                                        fit: BoxFit.scaleDown,
                                        child: Text.rich(
                                          key: const ValueKey('receipt-spent'),
                                          semanticsLabel: fmt.amountSemantics(receipt.spent),
                                          TextSpan(children: [
                                            TextSpan(text: formatJd(receipt.spent),
                                              style: NxType.mono(20, color: ink,
                                                weight: FontWeight.w500, latin: true)),
                                            TextSpan(text: l10n.unitSuffix,
                                              style: NxType.mono(13, color: muted)),
                                          ])),
                                      ),
                                    ),
                                  ],
                                  const SizedBox(height: 16),
                                  if (own)
                                    // The barcode and the till footer are about stores.
                                    Text(l10n.ownDetailFooter,
                                      key: const ValueKey('own-detail-footer'),
                                      textAlign: TextAlign.center,
                                      style: NxType.body(12.5, color: muted, height: 1.4))
                                  else ...[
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
                                ],
                              ),
                            ),
                            const ReceiptEdge(color: Colors.white),
                          ],
                        ),
                      ),
                      if ((receipt.storePoints?.earned ?? 0) > 0)
                        PositionedDirectional(
                          end: -14, bottom: 96,
                          child: Container(
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              border: Border.all(color: ink, width: 3)),
                            child: NxStamp(
                              value: '+${receipt.storePoints!.earned}',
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
                ),
                if (!own && receipt.storePoints != null) _PointsCard(points: receipt.storePoints!),
                // Outside the RepaintBoundary: a reminder never appears in a shared picture.
                _RemindersCard(receipt: receipt, onSaved: (r) => setState(() => receipt = r)),
                  ],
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
                  if (own)
                    OutlinedButton(
                      key: const ValueKey('receipt-edit'),
                      onPressed: _edit,
                      style: NxButtonStyle.outline(nx, color: onPage),
                      child: Text(l10n.edit),
                    )
                  else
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

/// What the bill did to the points at this store. Below the slip and outside the picture (S126).
class _PointsCard extends StatelessWidget {
  final StorePoints points;
  const _PointsCard({required this.points});

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    const ink = AppColors.ink;
    final style = NxType.mono(13.5, color: ink, weight: FontWeight.w500);
    final p = points;
    final lines = [
      if (p.earned > 0) l.storePointsEarned(p.earned, context.ltr('+${p.earned}')),
      if (p.spent > 0) l.storePointsSpent(p.spent, context.ltr('${p.spent}')),
      if (p.refunded != 0)
        l.storePointsRefund(p.refunded.abs(), context.ltr(p.refunded < 0 ? '\u2212${-p.refunded}' : '+${p.refunded}')),
    ];
    final balance = l.pointsBalanceNow(context.ltr('${p.balance}'));
    return Padding(
      // Physical: the extra 5 on the right is room for the hard shadow.
      padding: const EdgeInsets.fromLTRB(22, 4, 27, 20),
      child: Semantics(
        container: true,
        label: [...lines, balance].join(', '),
        child: ExcludeSemantics(
          child: NxCard(
            key: const ValueKey('receipt-points-card'),
            color: Colors.white,
            borderColor: ink,
            shadowColor: ink,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final line in lines) ...[
                  Text(line, style: style),
                  const SizedBox(height: 6),
                ],
                const SizedBox(height: 4),
                const DashedRule(color: ink),
                const SizedBox(height: 10),
                FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: AlignmentDirectional.centerStart,
                  child: Text(balance, style: NxType.mono(20, color: ink, weight: FontWeight.w500, latin: true)),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// "Return by" and "Warranty until" (Extra 4, design 1.3). A date saves the moment it is picked or cleared.
/// Always ink on white, like [_PointsCard]: the page ground is the category colour in both themes.
class _RemindersCard extends StatefulWidget {
  final Receipt receipt;
  final ValueChanged<Receipt> onSaved;
  const _RemindersCard({required this.receipt, required this.onSaved});

  @override
  State<_RemindersCard> createState() => _RemindersCardState();
}

class _RemindersCardState extends State<_RemindersCard> {
  bool?
  _busyWarranty; // null = idle; else which row is saving (both ignore taps meanwhile)

  Future<void> _pick({required bool warranty}) async {
    final r = widget.receipt;
    final first = DateUtils.dateOnly(r.date);
    final isDark = Nx.of(context).dark;
    final l = context.l10n;
    final picked = await showDatePicker(
      context: context,
      firstDate: first,
      lastDate: reminderLastDate(first),
      initialDate: reminderInitialDate(
        first,
        (warranty ? r.warrantyUntil : r.returnBy) ?? DateTime.now(),
      ),
      helpText: warranty ? l.reminderWarrantyUntil : l.reminderReturnBy,
      confirmText: l.ownDateConfirm,
      cancelText: l.cancel,
      builder: (ctx, child) => Theme(
        data: Theme.of(ctx).copyWith(
          colorScheme:
              (isDark ? const ColorScheme.dark() : const ColorScheme.light())
                  .copyWith(
                    primary: isDark ? AppColors.lime : AppColors.cobalt,
                    onPrimary: isDark ? AppColors.ink : Colors.white,
                    secondary: AppColors.teal,
                    surface: isDark ? AppColors.surface : Colors.white,
                  ),
        ),
        child: child!,
      ),
    );
    if (picked != null && mounted) await _save(warranty: warranty, value: picked);
  }

  Future<void> _save({required bool warranty, required DateTime? value}) async {
    final r = widget.receipt;
    final realtime = context.read<RealtimeService?>();
    final messenger = ScaffoldMessenger.of(context);
    final l = context.l10n;
    setState(() => _busyWarranty = warranty);
    try {
      final saved = await ApiClient.setReminders(
        r.id,
        returnBy: warranty ? r.returnBy : value,
        warrantyUntil: warranty ? value : r.warrantyUntil,
      );
      if (!mounted) return;
      widget.onSaved(
        r.withReminders(
          returnBy: saved.returnBy,
          warrantyUntil: saved.warrantyUntil,
        ),
      );
      realtime
          ?.bumpRefresh(); // Home, the Archive and the saved copy pick the new dates up
    } on ApiException catch (e) {
      if (!mounted) return;
      messenger.showSnackBar(
        SnackBar(
          content: Text(
            e.fromServer
                ? context.asSent(e.message)
                : e.isNoConnection
                ? e.message
                : l.reminderSaveFailed,
          ),
        ),
      );
    } finally {
      if (mounted) setState(() => _busyWarranty = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    const ink = AppColors.ink;
    final r = widget.receipt;
    return Padding(
      // Physical: the extra 5 on the right is room for the hard shadow.
      padding: const EdgeInsets.fromLTRB(22, 4, 27, 20),
      child: NxCard(
        key: const ValueKey('receipt-reminders-card'),
        color: Colors.white,
        borderColor: ink,
        shadowColor: ink,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              l.remindersTitle.toUpperCase(),
              style: NxType.label(AppColors.textMutedLight),
            ),
            const SizedBox(height: 4),
            _row(
              context,
              key: 'return',
              title: l.reminderReturnBy,
              value: r.returnBy,
              warranty: false,
              clear: l.reminderClearReturn,
            ),
            const SizedBox(height: 6),
            const DashedRule(color: ink),
            const SizedBox(height: 6),
            _row(
              context,
              key: 'warranty',
              title: l.reminderWarrantyUntil,
              value: r.warrantyUntil,
              warranty: true,
              clear: l.reminderClearWarranty,
            ),
            const SizedBox(height: 6),
            Text(
              l.reminderHelp,
              style: NxType.body(
                12.5,
                color: AppColors.textMutedLight,
                height: 1.4,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _row(
    BuildContext context, {
    required String key,
    required String title,
    required DateTime? value,
    required bool warranty,
    required String clear,
  }) {
    final l = context.l10n;
    const ink = AppColors.ink;
    final busy = _busyWarranty == warranty;
    final idle = _busyWarranty == null;
    final date = value == null ? null : context.fmt.dayMonthYear(value);
    return Semantics(
      container: true,
      label: date == null ? '$title, ${l.reminderNotSet}' : '$title $date',
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 52),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: NxType.body(
                      14.5,
                      weight: FontWeight.w700,
                      color: ink,
                    ),
                  ),
                  const SizedBox(height: 2),
                  date == null
                      ? Text(
                          l.reminderNotSet,
                          style: NxType.body(
                            13,
                            color: AppColors.textMutedLight,
                          ),
                        )
                      : Text(
                          date,
                          style: NxType.mono(
                            13.5,
                            weight: FontWeight.w500,
                            color: ink,
                          ),
                        ),
                ],
              ),
            ),
            if (busy)
              const Padding(
                padding: EdgeInsets.all(13),
                child: SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(
                    strokeWidth: 2.5,
                    color: ink,
                  ),
                ),
              )
            else ...[
              Semantics(
                button: true,
                label:
                    '$title${l.listSeparator}${value == null ? l.reminderSet : l.reminderChange}',
                excludeSemantics: true,
                onTap: idle ? () => _pick(warranty: warranty) : null,
                child: Pressable(
                  key: ValueKey('reminder-$key-pick'),
                  onTap: idle ? () => _pick(warranty: warranty) : null,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(
                      minHeight: 44,
                      minWidth: 44,
                    ),
                    child: Center(
                      child: NxLinkText(
                        value == null ? l.reminderSet : l.reminderChange,
                        style: NxType.body(
                          13,
                          weight: FontWeight.w700,
                          color: AppColors.cobalt,
                        ),
                        color: AppColors.cobalt,
                      ),
                    ),
                  ),
                ),
              ),
              if (value != null)
                IconButton(
                  key: ValueKey('reminder-$key-clear'),
                  tooltip: clear,
                  onPressed: idle
                      ? () => _save(warranty: warranty, value: null)
                      : null,
                  icon: const Icon(Icons.close_rounded, size: 20, color: ink),
                  constraints: const BoxConstraints(
                    minWidth: 44,
                    minHeight: 44,
                  ),
                ),
            ],
          ],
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
