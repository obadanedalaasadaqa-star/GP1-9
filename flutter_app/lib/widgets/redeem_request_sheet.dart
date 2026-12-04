import 'dart:async';
import 'package:flutter/material.dart';
import '../core/api_client.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/loyalty_models.dart';
import '../core/money.dart';
import 'notice_banner.dart';

enum _Step { ask, approving, declining, approved, expired }

/// "Use 10 points at Fresh Mart?" (Phase 18, design 6.2): a cashier asked to use this
/// customer's points on an open bill. Approve and Decline each call the API once and are
/// never retried by themselves (S59). Swiping the sheet away is "not now": nothing is sent,
/// and the shell shows the request again on the next start, resume or unlock.
class RedeemRequestSheet extends StatefulWidget {
  final RedeemRequest request;

  /// Closes exactly this sheet (the shell passes `closeSheet(route)`).
  final VoidCallback onClose;

  /// The sheet closed after an answer was recorded (approve, decline, or an expired/closed
  /// reply): the shell may fetch the next waiting request.
  final VoidCallback? onDecided;

  const RedeemRequestSheet({super.key, required this.request, required this.onClose, this.onDecided});

  @override
  State<RedeemRequestSheet> createState() => _RedeemRequestSheetState();
}

class _RedeemRequestSheetState extends State<RedeemRequestSheet> {
  _Step _step = _Step.ask;
  bool _networkError = false;
  bool _decided = false;
  Timer? _tick;
  late Duration _left = _remaining();

  Duration _remaining() {
    final d = widget.request.until.difference(DateTime.now());
    return d.isNegative ? Duration.zero : d;
  }

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() {
        _left = _remaining();
        if (_left == Duration.zero && _step == _Step.ask) _step = _Step.expired;
      });
    });
    if (_left == Duration.zero) _step = _Step.expired;
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  void _finish() {
    widget.onClose();
    if (_decided) widget.onDecided?.call();
  }

  bool get _busy => _step == _Step.approving || _step == _Step.declining;

  Future<void> _decide(bool approve) async {
    if (_busy) return;
    final messenger = ScaffoldMessenger.of(context);
    final l = context.l10n;
    setState(() {
      _step = approve ? _Step.approving : _Step.declining;
      _networkError = false;
    });
    try {
      await ApiClient.decideRedeemRequest(widget.request.id, approve: approve);
      if (!mounted) return;
      _decided = true;
      if (approve) {
        setState(() => _step = _Step.approved);
      } else {
        _finish();
        messenger.showSnackBar(SnackBar(content: Text(l.redeemDeclined)));
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.code == 'expired' || e.code == 'closed') {
        _decided = true;
        _finish();
        messenger.showSnackBar(SnackBar(content: Text(context.asSent(e.message))));
        return;
      }
      setState(() {
        _step = _Step.ask;
        _networkError = true;
      });
    }
  }

  String _clock() {
    final m = _left.inMinutes;
    final s = (_left.inSeconds % 60).toString().padLeft(2, '0');
    return context.ltr('$m:$s');
  }

  Widget _row(Nx nx, String label, Widget value) => Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: Text(label, style: NxType.body(13.5, color: nx.muted))),
                const SizedBox(width: 12),
                Flexible(child: Align(alignment: AlignmentDirectional.centerEnd, child: value)),
              ],
            ),
          ),
          const NxRowDivider(),
        ],
      );

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final r = widget.request;
    final f = context.fmt;
    final mono = NxType.mono(14, weight: FontWeight.w600, color: nx.text);
    final reward = r.isCredit
        ? Text(l.pointsRewardCredit(f.amountText(r.valueFils / 1000)), style: mono, textAlign: TextAlign.end)
        : Text(l.pointsRewardItem(context.asSent(r.itemName ?? '')),
            style: NxType.body(14, weight: FontWeight.w600, color: nx.text), textAlign: TextAlign.end);
    return PopScope(
      canPop: !_busy,
      child: GestureDetector(
        onVerticalDragStart: _busy ? (_) {} : null,
        onVerticalDragUpdate: _busy ? (_) {} : null,
        onVerticalDragEnd: _busy ? (_) {} : null,
        child: NxSheet(
          child: _step == _Step.approved
              ? _approved(nx, l)
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Semantics(
                      header: true,
                      child: Text(
                        l.redeemTitle(r.points, formatPoints(r.points), context.asSent(r.businessName)),
                        style: NxType.display(24, color: nx.text),
                      ),
                    ),
                    const SizedBox(height: 10),
                    _row(nx, l.redeemReward, reward),
                    _row(nx, l.redeemPointsUsed, Text(f.pointsText(r.points), style: mono, textAlign: TextAlign.end)),
                    _row(nx, l.redeemBalanceAfter, Text(f.pointsText(r.balanceAfter), style: mono, textAlign: TextAlign.end)),
                    _row(nx, l.redeemBillTotal, Text(f.amountText(r.totalFils / 1000), style: mono, textAlign: TextAlign.end)),
                    const SizedBox(height: 12),
                    if (_step != _Step.expired)
                      Row(children: [
                        Icon(Icons.schedule_rounded, size: 16, color: nx.muted),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(l.redeemTimeLeft(_clock()), style: NxType.body(12.5, color: nx.muted)),
                        ),
                      ]),
                    if (_step == _Step.expired) ...[
                      NxNoticeBanner(l.redeemExpired),
                      const SizedBox(height: 22),
                      OutlinedButton(
                        key: const ValueKey('redeem-close'),
                        onPressed: _finish,
                        style: NxButtonStyle.outline(nx),
                        child: Text(l.close),
                      ),
                    ] else ...[
                      if (_networkError) ...[
                        const SizedBox(height: 12),
                        NxNoticeBanner(l.redeemNetwork, error: true),
                      ],
                      const SizedBox(height: 22),
                      ElevatedButton(
                        key: const ValueKey('redeem-approve'),
                        onPressed: _busy ? () {} : () => _decide(true),
                        style: NxButtonStyle.solid(nx),
                        child: _step == _Step.approving ? _spinner(nx, l.redeemApproving) : Text(l.redeemApprove),
                      ),
                      const SizedBox(height: 12),
                      OutlinedButton(
                        key: const ValueKey('redeem-decline'),
                        onPressed: _busy ? () {} : () => _decide(false),
                        style: NxButtonStyle.outline(nx),
                        child: _step == _Step.declining ? _spinner(nx, l.redeemDeclining, outline: true) : Text(l.redeemDecline),
                      ),
                    ],
                  ],
                ),
        ),
      ),
    );
  }

  Widget _spinner(Nx nx, String label, {bool outline = false}) => Semantics(
        label: label,
        child: SizedBox(
          width: 20,
          height: 20,
          child: CircularProgressIndicator(strokeWidth: 2.5, color: outline ? nx.text : nx.onButton),
        ),
      );

  Widget _approved(Nx nx, AppLocalizations l) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Center(
            child: Container(
              width: 56,
              height: 56,
              decoration: const BoxDecoration(color: AppColors.teal, shape: BoxShape.circle),
              child: const Icon(Icons.check_rounded, color: AppColors.ink, size: 30),
            ),
          ),
          const SizedBox(height: 14),
          Semantics(
            header: true,
            liveRegion: true,
            child: Text(l.redeemApprovedTitle, textAlign: TextAlign.center, style: NxType.display(22, color: nx.text)),
          ),
          const SizedBox(height: 6),
          Text(l.redeemApprovedBody, textAlign: TextAlign.center, style: NxType.body(14.5, color: nx.muted, height: 1.4)),
          const SizedBox(height: 22),
          OutlinedButton(
            key: const ValueKey('redeem-done'),
            onPressed: _finish,
            style: NxButtonStyle.outline(nx),
            child: Text(l.done),
          ),
        ],
      );
}
