import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../core/api_client.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/loyalty_models.dart';
import '../core/money.dart';
import '../core/realtime_service.dart';
import 'points_history_screen.dart';
import '../widgets/charts/count_up_text.dart';
import '../widgets/notice_banner.dart';

/// "Store points" (Phase 18, design 6.1): the customer's points at each store, with that store's
/// rewards. Reached from the Home loyalty card. Loaded fresh every time: cards are never saved on
/// the phone (S59), so offline shows the error state.
class PointsCardsScreen extends StatefulWidget {
  final ValueListenable<int>? refreshTick;
  const PointsCardsScreen({super.key, this.refreshTick});

  /// [realtime] is passed on because a pushed route is not under the shell's providers.
  static Future<void> open(BuildContext context, {RealtimeService? realtime}) {
    final live = realtime ?? context.read<RealtimeService?>();
    return Navigator.of(context).push(
        MaterialPageRoute<void>(builder: (_) => PointsCardsScreen(refreshTick: live?.refreshTick)));
  }

  @override
  State<PointsCardsScreen> createState() => _PointsCardsScreenState();
}

class _PointsCardsScreenState extends State<PointsCardsScreen> {
  List<LoyaltyCard>? _cards;
  bool _failed = false;
  int _request = 0; // a late answer from an older load is ignored
  bool _everLoaded = false;
  bool _countUp = false; // the balance counts up on the first data only (design 6.1)

  @override
  void initState() {
    super.initState();
    _load();
    widget.refreshTick?.addListener(_silent);
  }

  @override
  void dispose() {
    widget.refreshTick?.removeListener(_silent);
    super.dispose();
  }

  void _silent() => _load(silent: true);

  Future<void> _load({bool silent = false}) async {
    final id = ++_request;
    if (!silent) {
      setState(() {
        _cards = null;
        _failed = false;
      });
    }
    try {
      final cards = await ApiClient.getLoyaltyCards();
      if (!mounted || id != _request) return;
      setState(() {
        _cards = cards;
        _failed = false;
        _countUp = !_everLoaded;
        _everLoaded = true;
      });
    } catch (_) {
      if (!mounted || id != _request) return;
      // A silent reload that fails keeps what is on screen.
      if (_cards == null) setState(() => _failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final cards = _cards;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: nx.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
      child: Scaffold(
      backgroundColor: nx.bg,
      body: SafeArea(
        child: RefreshIndicator(
          color: AppColors.ink,
          backgroundColor: AppColors.lime,
          onRefresh: () => _load(silent: true),
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsetsDirectional.fromSTEB(20, 10, 20, 40),
            children: [
              const Align(alignment: AlignmentDirectional.centerStart, child: NxBackButton()),
              const SizedBox(height: 14),
              Semantics(
                header: true,
                child: Text(l.pointsCardsTitle,
                    style: NxType.display(34, color: nx.text, letterSpacing: -1.4, height: 1.05)),
              ),
              const SizedBox(height: 8),
              Text(l.pointsCardsIntro, style: NxType.body(14.5, color: nx.muted, height: 1.4)),
              const SizedBox(height: 16),
              if (_failed) ...[
                NxNoticeBanner(l.pointsLoadFail, error: true),
                const SizedBox(height: 12),
                OutlinedButton(
                  onPressed: _load,
                  style: NxButtonStyle.outline(nx),
                  child: Text(l.tryAgain),
                ),
              ] else if (cards == null)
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
              else if (cards.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: Column(children: [
                    Text(l.pointsEmptyTitle, textAlign: TextAlign.center, style: NxType.display(22, color: nx.text)),
                    const SizedBox(height: 8),
                    Text(l.pointsEmptyBody,
                        textAlign: TextAlign.center, style: NxType.body(14.5, color: nx.muted, height: 1.4)),
                  ]),
                )
              else
                for (final c in cards) ...[
                  _StoreCard(card: c, countUp: _countUp),
                  const SizedBox(height: 16),
                ],
            ],
          ),
        ),
      ),
    ),
    );
  }
}

class _StoreCard extends StatelessWidget {
  final LoyaltyCard card;
  final bool countUp;
  const _StoreCard({required this.card, required this.countUp});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final f = context.fmt;
    final tile = CategoryColors.of(card.category);
    final rewards = card.rewards;
    return Semantics(
      container: true,
      child: NxCard(
        padding: const EdgeInsets.all(16),
        onTap: () => PointsHistoryScreen.open(context, card),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                NxIconTile(
                  icon: categoryIcon(card.category),
                  color: nx.dark && tile == AppColors.tide3 ? AppColors.cobaltLight : tile,
                  size: 42,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(context.asSent(card.name), style: NxType.display(20, color: nx.text)),
                      if (card.specialty != null) ...[
                        const SizedBox(height: 2),
                        Text(context.asSent(card.specialty!), style: NxType.body(13, color: nx.muted)),
                      ],
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: Semantics(
                  label: '${context.asSent(card.name)}, ${f.pointsText(card.points)}',
                  excludeSemantics: true,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.baseline,
                    textBaseline: TextBaseline.alphabetic,
                    children: [
                      countUp
                          ? CountUpText(card.points.toDouble(),
                              format: (v) => formatPoints(v.round()),
                              style: NxType.display(40, color: nx.text, height: 1, latin: true))
                          : Text(formatPoints(card.points),
                              style: NxType.display(40, color: nx.text, height: 1, latin: true)),
                      Text(l.pointsUnit(card.points), style: NxType.body(14, weight: FontWeight.w700, color: nx.text)),
                    ],
                  ),
                ),
              ),
            ),
            const SizedBox(height: 12),
            DashedRule(color: nx.line),
            const SizedBox(height: 10),
            if (!card.active)
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(Icons.info_outline, size: 16, color: nx.muted),
                const SizedBox(width: 8),
                Expanded(child: Text(l.pointsStoreOff, style: NxType.body(12.5, color: nx.muted, height: 1.4))),
              ])
            else ...[
              Text(l.pointsRewardsLabel.toUpperCase(), style: NxType.label(nx.muted)),
              if (rewards.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text(l.pointsNoRewards, style: NxType.body(13, color: nx.muted)),
                ),
              for (var i = 0; i < rewards.length; i++) ...[
                if (i > 0) const NxRowDivider(),
                _RewardRow(reward: rewards[i], points: card.points),
              ],
            ],
            const SizedBox(height: 10),
            DashedRule(color: nx.line),
            // The visible, screen-reader button for the card's own tap (design D8).
            Semantics(
              button: true,
              label: l.pointsHistoryFor(context.asSent(card.name)),
              excludeSemantics: true,
              child: Pressable(
                onTap: () => PointsHistoryScreen.open(context, card),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 44),
                  child: Row(children: [
                    Expanded(
                      child: Text(l.pointsHistoryTitle, style: NxType.body(14.5, weight: FontWeight.w700, color: nx.text)),
                    ),
                    Icon(Icons.chevron_right_rounded, color: nx.text),
                  ]),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RewardRow extends StatelessWidget {
  final LoyaltyReward reward;
  final int points;
  const _RewardRow({required this.reward, required this.points});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final enough = points >= reward.pointsCost;
    final name = reward.isCredit
        ? l.pointsRewardCredit(context.fmt.amountText(reward.valueJd ?? 0))
        : l.pointsRewardItem(context.asSent(reward.itemName ?? ''));
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(name, style: NxType.body(14.5, weight: FontWeight.w600, color: nx.text)),
                const SizedBox(height: 2),
                if (enough)
                  Row(children: [
                    Icon(Icons.check_rounded, size: 16, color: nx.text),
                    const SizedBox(width: 4),
                    Text(l.pointsEnough, style: NxType.body(12.5, weight: FontWeight.w700, color: nx.text)),
                  ])
                else
                  Text(l.pointsNeedMore(reward.pointsCost - points),
                      style: NxType.body(12.5, weight: FontWeight.w700, color: nx.muted)),
              ],
            ),
          ),
          const SizedBox(width: 12),
          Text(context.fmt.pointsText(reward.pointsCost),
              style: NxType.mono(13.5, weight: FontWeight.w500, color: nx.text)),
        ],
      ),
    );
  }
}
