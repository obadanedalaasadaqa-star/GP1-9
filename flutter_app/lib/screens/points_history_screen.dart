import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/api_client.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/loyalty_models.dart';
import '../core/money.dart';
import '../widgets/notice_banner.dart';

/// The points earned, spent and refunded at one store (Extra 4, design 1.2), newest first, the latest
/// 100. Opened from a card in `PointsCardsScreen`. Loaded fresh each time and never saved on the phone (S59).
class PointsHistoryScreen extends StatefulWidget {
  final LoyaltyCard card;
  const PointsHistoryScreen({super.key, required this.card});

  static Future<void> open(BuildContext context, LoyaltyCard card) => Navigator.of(context)
      .push(MaterialPageRoute<void>(builder: (_) => PointsHistoryScreen(card: card)));

  @override
  State<PointsHistoryScreen> createState() => _PointsHistoryScreenState();
}

class _PointsHistoryScreenState extends State<PointsHistoryScreen> {
  List<PointsEntry>? _entries;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _entries = null;
      _failed = false;
    });
    try {
      final entries = await ApiClient.getPointsHistory(widget.card.businessId);
      if (mounted) setState(() => _entries = entries);
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final entries = _entries;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: nx.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
      child: Scaffold(
      backgroundColor: nx.bg,
      body: SafeArea(
        child: RefreshIndicator(
          color: AppColors.ink,
          backgroundColor: AppColors.lime,
          onRefresh: _load,
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsetsDirectional.fromSTEB(20, 10, 20, 40),
            children: [
              const Align(alignment: AlignmentDirectional.centerStart, child: NxBackButton()),
              const SizedBox(height: 14),
              Semantics(
                header: true,
                child: Text(l.pointsHistoryTitle,
                    style: NxType.display(34, color: nx.text, letterSpacing: -1.4, height: 1.05)),
              ),
              const SizedBox(height: 8),
              Text(context.asSent(widget.card.name),
                  maxLines: 2, overflow: TextOverflow.ellipsis, style: NxType.body(15, weight: FontWeight.w700, color: nx.text)),
              const SizedBox(height: 16),
              if (_failed) ...[
                NxNoticeBanner(l.pointsHistoryFail, error: true),
                const SizedBox(height: 12),
                OutlinedButton(onPressed: _load, style: NxButtonStyle.outline(nx), child: Text(l.tryAgain)),
              ] else if (entries == null)
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: Center(
                    child: Semantics(
                      label: l.loading,
                      child: SizedBox(
                          width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5, color: nx.accent)),
                    ),
                  ),
                )
              else if (entries.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: Column(children: [
                    Text(l.pointsHistoryEmptyTitle,
                        textAlign: TextAlign.center, style: NxType.display(22, color: nx.text)),
                    const SizedBox(height: 8),
                    Text(l.pointsHistoryEmptyBody,
                        textAlign: TextAlign.center, style: NxType.body(14.5, color: nx.muted, height: 1.4)),
                  ]),
                )
              else ...[
                NxCard(
                  padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
                  child: Column(children: [
                    for (var i = 0; i < entries.length; i++) ...[
                      if (i > 0) const NxRowDivider(),
                      _EntryRow(entry: entries[i]),
                    ],
                  ]),
                ),
                if (entries.length >= 100) ...[
                  const SizedBox(height: 12),
                  Text(l.pointsHistoryLimit,
                      textAlign: TextAlign.center, style: NxType.body(12.5, color: nx.muted)),
                ],
              ],
            ],
          ),
        ),
      ),
    ),
    );
  }
}

class _EntryRow extends StatelessWidget {
  final PointsEntry entry;
  const _EntryRow({required this.entry});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final f = context.fmt;
    // By the server's kind, never by the sign. Neither colour nor icon: earned and spent aren't good or bad.
    final word = switch (entry.kind) {
      'earn' => l.pointsKindEarn,
      'redeem' => l.pointsKindRedeem,
      _ => l.pointsKindRefund,
    };
    final d = entry.createdAt;
    final when = '${f.dayMonthYear(d)} · ${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';
    final signed = '${entry.points > 0 ? '+' : '−'}${formatPoints(entry.points.abs())}';
    return Semantics(
      container: true,
      excludeSemantics: true,
      label: '$word, ${f.pointsText(entry.points.abs())}, $when',
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 56),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(word, style: NxType.body(14.5, weight: FontWeight.w600, color: nx.text)),
                const SizedBox(height: 2),
                Text(when, style: NxType.mono(12, color: nx.muted)),
              ]),
            ),
            const SizedBox(width: 12),
            Text(context.ltr(signed), style: NxType.mono(15, weight: FontWeight.w500, color: nx.text)),
          ]),
        ),
      ),
    );
  }
}
