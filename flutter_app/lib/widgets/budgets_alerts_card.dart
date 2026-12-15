import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../core/api_client.dart';
import '../core/auth_provider.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/l10n.dart';
import '../core/offline_cache.dart';
import '../core/realtime_service.dart';
import '../core/theme_provider.dart';
import '../screens/budgets_screen.dart';
import '../screens/verify_email_screen.dart';

/// Profile's "BUDGETS & ALERTS" card: a link to the Budgets screen and the two
/// email switches (budget alerts, weekly summary). Live in-app alerts are
/// always on; emails need a verified address.
class BudgetsAlertsCard extends StatefulWidget {
  const BudgetsAlertsCard({super.key});

  @override
  State<BudgetsAlertsCard> createState() => _BudgetsAlertsCardState();
}

class _BudgetsAlertsCardState extends State<BudgetsAlertsCard> {
  int? _budgetCount; // from the saved list; null = unknown

  // Values shown while their request runs (null = show the user's value).
  bool? _alertsPending;
  bool? _weeklyPending;

  ValueListenable<int>? _tick; // the tab stays mounted: a budget edited elsewhere bumps it

  @override
  void initState() {
    super.initState();
    _loadCount();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_tick == null) {
      _tick = context.read<RealtimeService?>()?.refreshTick;
      _tick?.addListener(_loadCount); // reads the saved copy only: no request
    }
  }

  @override
  void dispose() {
    _tick?.removeListener(_loadCount);
    super.dispose();
  }

  Future<void> _loadCount() async {
    final list = await OfflineCache.loadBudgets();
    if (mounted) setState(() => _budgetCount = list?.budgets.length);
  }

  Future<void> _openBudgets() async {
    await BudgetsScreen.open(context);
    _loadCount();
  }

  Future<void> _toggle({required bool weekly, required bool value}) async {
    final auth = context.read<AuthProvider>();
    final messenger = ScaffoldMessenger.of(context);
    final failed = context.l10n.settingSaveFailed;
    setState(() => weekly ? _weeklyPending = value : _alertsPending = value);
    try {
      final updated = weekly
          ? await ApiClient.updateNotifications(weeklySummaryEmails: value)
          : await ApiClient.updateNotifications(budgetAlertEmails: value);
      auth.updateUser(updated);
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(failed(e.toString()))));
    } finally {
      if (mounted) setState(() => weekly ? _weeklyPending = null : _alertsPending = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user        = context.watch<AuthProvider>().user!;
    final isDark      = context.watch<ThemeProvider>().isDark;
    final border      = isDark ? AppColors.border  : AppColors.borderLight;
    final textPrimary = isDark ? AppColors.textPrimary : AppColors.textPrimaryLight;
    final textMuted   = isDark ? AppColors.textMuted   : AppColors.textMutedLight;
    final verified = user.emailVerified;
    final l = context.l10n;

    return NxProfileCard(
        children: [
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Text(l.budgetsAndAlerts, style: NxType.label(textMuted)),
          ),
          InkWell(
            key: const ValueKey('profile-budgets'),
            onTap: _openBudgets,
            borderRadius: BorderRadius.circular(10),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Row(
                children: [
                  const NxIconTile(icon: Icons.savings_outlined, color: AppColors.amber, size: 34),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(l.monthlyBudgets, style: NxType.body(15, weight: FontWeight.w700, color: textPrimary)),
                  ),
                  if (_budgetCount != null)
                    Text(l.budgetsSetCount(_budgetCount!), style: NxType.mono(12.5, color: textMuted)),
                  Icon(Icons.chevron_right_rounded, color: textMuted),
                ],
              ),
            ),
          ),
          const NxRowDivider(),
          _switchRow(
            key: const ValueKey('switch-budget-alerts'),
            title: l.budgetAlertEmails,
            subtitle: l.budgetAlertEmailsSub,
            value: _alertsPending ?? user.budgetAlertEmails,
            enabled: verified && _alertsPending == null,
            onChanged: (v) => _toggle(weekly: false, value: v),
            textPrimary: textPrimary, textMuted: textMuted, border: border),
          _switchRow(
            key: const ValueKey('switch-weekly'),
            title: l.weeklySummaryEmail,
            subtitle: l.weeklySummaryEmailSub,
            value: _weeklyPending ?? user.weeklySummaryEmails,
            enabled: verified && _weeklyPending == null,
            onChanged: (v) => _toggle(weekly: true, value: v),
            textPrimary: textPrimary, textMuted: textMuted, border: border),
          if (!verified)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Row(
                children: [
                  Expanded(
                    child: Text(l.verifyToGetEmails,
                      style: NxType.body(12.5, color: textMuted)),
                  ),
                  TextButton(
                    onPressed: () => VerifyEmailScreen.open(context),
                    child: Text(l.verify, style: NxType.body(13.5, weight: FontWeight.w700, color: Nx.of(context).accent)),
                  ),
                ],
              ),
            ),
        ],
    );
  }

  Widget _switchRow({
    required Key key,
    required String title,
    required String subtitle,
    required bool value,
    required bool enabled,
    required ValueChanged<bool> onChanged,
    required Color textPrimary,
    required Color textMuted,
    required Color border,
  }) =>
    Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: NxType.body(15, weight: FontWeight.w700, color: textPrimary)),
                const SizedBox(height: 2),
                Text(subtitle, style: NxType.body(12.5, color: textMuted)),
              ],
            ),
          ),
          Switch(
            key: key,
            value: value,
            onChanged: enabled ? onChanged : null,
          ),
        ],
      ),
    );
}
