import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../core/api_client.dart';
import '../core/auth_provider.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/locale_provider.dart';
import '../core/money.dart';
import '../core/realtime_service.dart';
import '../core/theme_provider.dart';
import '../widgets/budgets_alerts_card.dart';
import '../widgets/language_sheet.dart';
import '../widgets/security_card.dart';
import 'delete_account_screen.dart';
import 'forgot_password_screen.dart';
import 'profile_edit_screens.dart';
import 'verify_email_screen.dart';

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});
  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  /// Cancel / confirm dialog for both sign-out buttons; true only when confirmed.
  Future<bool?> _confirm(String title, String body, Key confirmKey) => showDialog<bool>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      title: Text(title),
      content: Text(body),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: Text(context.l10n.cancel)),
        TextButton(
          key: confirmKey,
          onPressed: () => Navigator.of(dialogContext).pop(true),
          child: Text(context.l10n.signOutShort,
            style: NxType.body(14, weight: FontWeight.w700, color: Nx.of(context).danger))),
      ],
    ),
  );

  Future<void> _signOut() async {
    final l = context.l10n;
    final ok = await _confirm(l.signOutConfirmTitle, l.signOutConfirmBody, const ValueKey('logout-confirm'));
    if (ok == true && mounted) await context.read<AuthProvider>().logout();
  }

  // Ends every session on the server, this one too, then logs out here. The
  // live connection is stopped first, so the server dropping it can't show
  // "session expired". No context is used after the first await.
  Future<void> _logoutAll() async {
    final l = context.l10n;
    final ok = await _confirm(l.logoutAllTitle, l.logoutAllBody, const ValueKey('logout-all-confirm'));
    if (ok != true || !mounted) return;
    final auth = context.read<AuthProvider>();
    final realtime = context.read<RealtimeService?>();
    final messenger = ScaffoldMessenger.of(context);
    final failed = context.l10n.logoutAllFailed;

    realtime?.stop();
    try {
      await ApiClient.logoutAll();
      await auth.logout();
    } on ApiException catch (e) {
      // 401: the session is already gone (e.g. the answer was lost after the
      // server ended it), so just log out here.
      if (e.statusCode == 401) {
        await auth.logout();
        return;
      }
      _logoutAllFailed(realtime, messenger, failed(e.toString()));
    } catch (e) {
      _logoutAllFailed(realtime, messenger, failed(e.toString()));
    }
  }

  // Still signed in: reconnect (syncing what was pushed meanwhile) and say why.
  void _logoutAllFailed(RealtimeService? realtime, ScaffoldMessengerState messenger, String text) {
    if (realtime != null) {
      realtime.syncOnFirstConnect = true;
      realtime.start();
    }
    if (mounted) {
      messenger.showSnackBar(SnackBar(content: Text(text)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final user   = context.watch<AuthProvider>().user!;
    final isDark = context.watch<ThemeProvider>().isDark;
    final theme  = context.watch<ThemeProvider>();

    final bg      = isDark ? AppColors.bg      : AppColors.bgLight;
    final surface = isDark ? AppColors.surface : AppColors.surfaceLight;
    final border  = isDark ? AppColors.border  : AppColors.borderLight;
    final textPrimary = isDark ? AppColors.textPrimary : AppColors.textPrimaryLight;
    final textMuted   = isDark ? AppColors.textMuted   : AppColors.textMutedLight;
    final nx          = Nx.of(context);
    final l           = context.l10n;
    final fmt         = context.fmt;
    final language    = AppLanguage.of(
        context.watch<LocaleProvider?>()?.code ?? LocaleProvider.currentCode);

    final initials = user.name.isNotEmpty
        ? user.name.trim().split(' ').map((w) => w[0].toUpperCase()).take(2).join()
        : '?';

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: Theme.of(context).brightness == Brightness.dark
          ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
      child: Scaffold(
      backgroundColor: bg,
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsetsDirectional.fromSTEB(20, 24, 20, 120),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(l.profileTitle,
                style: NxType.display(40, color: textPrimary, letterSpacing: -1.8)),
              const SizedBox(height: 18),

              // Member card. The padding is room for the hard shadow, which
              // never mirrors (design 3.5): physical on purpose.
              Padding(
                padding: const EdgeInsets.only(right: 6, bottom: 6),
                child: NxCard(
                  tilt: 2,
                  color: AppColors.cobalt,
                  borderColor: AppColors.ink,
                  shadowColor: isDark ? AppColors.lime : AppColors.ink,
                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Text('NEXUS', style: NxType.wordmark(18,
                            Colors.white, letterSpacing: 1)),
                          const SizedBox(width: 8),
                          // Flexible: shares the row with NEXUS at 320 wide (7.1 #7).
                          Expanded(
                            key: const ValueKey('member-since'),
                            child: Align(
                              alignment: AlignmentDirectional.centerEnd,
                              child: Text(l.memberSince(fmt.monthShortYear(user.createdAt)).toUpperCase(),
                                maxLines: 1, overflow: TextOverflow.ellipsis,
                                style: NxType.mono(12, color: AppColors.cobaltSoft,
                                  letterSpacing: 1)),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      Row(
                        children: [
                          Container(
                            width: 56, height: 56,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: AppColors.lime,
                              shape: BoxShape.circle,
                              border: Border.all(color: AppColors.ink, width: 2)),
                            child: Text(initials,
                              style: NxType.display(19, color: AppColors.ink,
                                letterSpacing: 0)),
                          ),
                          const SizedBox(width: 14),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(context.asSent(_titleCase(user.name)),
                                  maxLines: 1, overflow: TextOverflow.ellipsis,
                                  style: NxType.display(22, color: Colors.white)),
                                Text(user.email,
                                  textDirection: TextDirection.ltr,
                                  textAlign: TextAlign.start,
                                  maxLines: 1, overflow: TextOverflow.ellipsis,
                                  style: NxType.body(13.5, color: AppColors.cobaltSoft)),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 14),
                      DashedRule(color: Colors.white.withValues(alpha: 0.8),
                        thickness: 1.5),
                      const SizedBox(height: 10),
                      // The serial is an LTR island (read out to a cashier).
                      Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: Text(user.serialNumber,
                          key: const ValueKey('member-serial'),
                          textDirection: TextDirection.ltr,
                          style: NxType.mono(13, color: Colors.white,
                            weight: FontWeight.w500, latin: true)),
                      ),
                      const SizedBox(height: 8),
                      // Own row: the label doesn't fit beside the serial at 320 wide.
                      Row(
                        children: [
                          Expanded(
                            child: FittedBox(
                              fit: BoxFit.scaleDown,
                              alignment: AlignmentDirectional.centerStart,
                              child: Text(l.lifetimePoints.toUpperCase(),
                                style: NxType.label(AppColors.cobaltSoft)),
                            ),
                          ),
                          Text(l.pointsShort(user.loyaltyPoints, formatPoints(user.loyaltyPoints)),
                            semanticsLabel: fmt.pointsSemantics(user.loyaltyPoints),
                            style: NxType.display(20, color: AppColors.lime)),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 22),

              // Appearance card (theme choice)
              _card(
                surface: surface, border: border,
                children: [
                  _sectionTitle(l.appearance, textMuted),
                  Semantics(
                    container: true,
                    label: l.appearance,
                    child: Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        for (final (mode, label) in [
                          (ThemeMode.light, l.themeLight),
                          (ThemeMode.dark, l.themeDark),
                          (ThemeMode.system, l.themeSystem),
                        ])
                          Semantics(
                            button: true,
                            inMutuallyExclusiveGroup: true,
                            checked: theme.mode == mode,
                            label: label,
                            excludeSemantics: true,
                            child: IntrinsicWidth(
                              child: NxChip(
                                key: ValueKey('theme-${mode.name}'),
                                label: label,
                                height: 44,
                                filled: theme.mode == mode,
                                fill: nx.dark ? AppColors.lime : AppColors.ink,
                                onTap: () => theme.setMode(mode),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 10),
                  const NxRowDivider(),
                  // Language (design 4.1): the current language, named in itself.
                  _linkRow(l.language, () => LanguageSheet.show(context),
                    key: const ValueKey('profile-language'),
                    line: language.name,
                    lineLocale: Locale(language.code),
                    lineDirection: language.direction,
                    semanticsLabel: l.languageRowSemantics(language.name)),
                ],
              ),
              const SizedBox(height: 14),

              // Budgets & alerts card (budgets link + email switches)
              const BudgetsAlertsCard(),
              const SizedBox(height: 14),

              // Sign-in security card (two-step sign-in switch)
              const SecurityCard(),
              const SizedBox(height: 14),

              // Account info card
              _card(
                surface: surface, border: border,
                children: [
                  _sectionTitle(l.account, textMuted),
                  // Email, serial, points and member-since are on the member
                  // card above; only the verification status lives here.
                  _emailStatusRow(user.emailVerified, textMuted: textMuted),
                  _linkRow(l.editNameEmail,
                    () => EditProfileScreen.open(context)),
                  const NxRowDivider(),
                  // An account made with Google has no password to change:
                  // it sets one through Forgot password instead.
                  if (user.passwordSet)
                    _linkRow(l.changePassword,
                      () => ChangePasswordScreen.open(context))
                  else
                    _linkRow(l.setAPassword,
                      () => Navigator.of(context).push(MaterialPageRoute(
                        builder: (_) => ForgotPasswordScreen(
                          initialEmail: user.email, setPassword: true))),
                      key: const ValueKey('profile-set-password'),
                      line: l.googleOnlyLine),
                  const NxRowDivider(),
                  _linkRow(l.deleteAccount, () => DeleteAccountScreen.open(context),
                    key: const ValueKey('profile-delete-account'),
                    line: l.deleteAccountRowLine),
                ],
              ),
              const SizedBox(height: 14),

              // Sign out
              SizedBox(
                width: double.infinity,
                child: OutlinedButton(
                  onPressed: _signOut,
                  style: NxButtonStyle.outline(nx, color: nx.danger),
                  child: Text(l.signOut),
                ),
              ),
              const SizedBox(height: 6),
              Center(
                child: TextButton(
                  key: const ValueKey('logout-all'),
                  onPressed: _logoutAll,
                  child: Text(l.signOutAllDevices,
                    style: NxType.body(13.5, weight: FontWeight.w700,
                      color: nx.danger)),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
    );
  }

  Widget _card({
    required Color surface,
    required Color border,
    required List<Widget> children,
  }) => NxProfileCard(children: children);

  Widget _emailStatusRow(bool verified, {required Color textMuted, bool last = false}) => Column(children: [
    Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Flexible(child: Text(context.l10n.emailStatus, style: NxType.body(14.5,
            weight: FontWeight.w700, color: Nx.of(context).text))),
          const SizedBox(width: 8),
          Flexible(child: verified
              ? _chip(Icons.check_rounded, context.l10n.verified, AppColors.teal)
              : GestureDetector(
                  onTap: () => VerifyEmailScreen.open(context),
                  child: _chip(Icons.error_outline_rounded,
                    context.l10n.notVerifiedVerify, AppColors.amber),
                )),
        ],
      ),
    ),
    if (!last) const NxRowDivider(),
  ]);

  Widget _chip(IconData icon, String label, Color color) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
    decoration: BoxDecoration(
      color: color,
      borderRadius: BorderRadius.circular(20),
    ),
    child: Row(mainAxisSize: MainAxisSize.min, children: [
      Icon(icon, size: 14, color: AppColors.ink),
      const SizedBox(width: 5),
      Flexible(child: Text(label, style: NxType.body(12.5,
        weight: FontWeight.w700, color: AppColors.ink))),
    ]),
  );

  /// A settings row that opens its own screen.
  /// A tappable row with a chevron, and an optional muted second [line].
  Widget _linkRow(String label, VoidCallback onTap, {Key? key, String? line,
      Locale? lineLocale, TextDirection? lineDirection, String? semanticsLabel}) {
    final nx = Nx.of(context);
    final title = Text(label, style: NxType.body(14.5,
      weight: FontWeight.w700, color: nx.text));
    return Semantics(
      button: true,
      label: semanticsLabel,
      excludeSemantics: semanticsLabel != null,
      child: Pressable(
        key: key,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 52),
          child: Padding(
            // The two-line row gets air so its text never touches the dividers.
            padding: EdgeInsets.symmetric(vertical: line == null ? 0 : 10),
            child: Row(
              children: [
                Expanded(
                  child: line == null
                      ? title
                      : Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            title,
                            const SizedBox(height: 2),
                            Text(line, locale: lineLocale, textDirection: lineDirection,
                              style: NxType.body(12.5, color: nx.muted)),
                          ],
                        ),
                ),
                Icon(Icons.chevron_right_rounded, color: nx.text),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _sectionTitle(String t, Color textMuted) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Text(t, style: NxType.label(textMuted)),
  );

  /// "obada sadaqa" → "Obada Sadaqa" for display (the stored name is unchanged).
  static String _titleCase(String s) => s
      .split(' ')
      .map((w) => w.isEmpty ? w : w[0].toUpperCase() + w.substring(1))
      .join(' ');

}
