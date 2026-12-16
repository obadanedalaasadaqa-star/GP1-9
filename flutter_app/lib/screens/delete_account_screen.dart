import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../core/api_client.dart';
import '../core/auth_provider.dart';
import '../core/design.dart';
import '../core/google_auth_service.dart';
import '../core/l10n.dart';
import '../core/realtime_service.dart';
import '../widgets/google_sign_in_button.dart';
import '../widgets/notice_banner.dart';
import 'forgot_password_screen.dart';

/// "Delete my account" (Extra 4, design 1.4). Permanent. An account with a password confirms with it; one
/// made with Google confirms with Google's sheet. Either way a final dialog is the last thing before the request.
class DeleteAccountScreen extends StatefulWidget {
  const DeleteAccountScreen({super.key});

  /// A pushed route doesn't see the shell's providers, so the RealtimeService is passed on.
  static Future<void> open(BuildContext context) {
    final realtime = context.read<RealtimeService?>();
    return Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => realtime == null
          ? const DeleteAccountScreen()
          : ChangeNotifierProvider<RealtimeService>.value(value: realtime, child: const DeleteAccountScreen()),
    ));
  }

  @override
  State<DeleteAccountScreen> createState() => _DeleteAccountScreenState();
}

class _DeleteAccountScreenState extends State<DeleteAccountScreen> {
  final _formKey = GlobalKey<FormState>();
  final _password = TextEditingController();
  bool _obscure = true;
  bool _sending = false;
  String? _error;

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  Future<bool> _confirm() async {
    final l = context.l10n;
    final nx = Nx.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l.deleteConfirmTitle),
        content: Text(l.deleteConfirmBody),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: Text(l.cancel)),
          TextButton(
            key: const ValueKey('delete-account-confirm'),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l.deleteAccount, style: NxType.body(14, weight: FontWeight.w700, color: nx.danger)),
          ),
        ],
      ),
    );
    return ok == true && mounted;
  }

  Future<void> _withPassword() async {
    if (_sending || !(_formKey.currentState?.validate() ?? false)) return;
    if (!await _confirm()) return;
    await _send(currentPassword: _password.text);
  }

  Future<void> _withGoogle() async {
    if (_sending) return;
    final auth = context.read<AuthProvider>();
    final l = context.l10n;
    setState(() {
      _sending = true; // Google's sheet is up: the screen can't be left
      _error = null;
    });
    final result = await auth.googleIdTokenForDelete();
    if (!mounted) return;
    setState(() => _sending = false);
    switch (result) {
      case GoogleCancelled():
        return; // no message
      case GoogleFailed(:final kind):
        setState(() => _error = kind == GoogleFailureKind.network ? l.deleteGoogleDown : l.deleteGoogleFailed);
      case GoogleIdToken(:final idToken):
        // The token stays in this call: it goes to DELETE /user/me and nowhere else (S167).
        if (await _confirm()) await _send(idToken: idToken);
    }
  }

  /// Order, as for "sign out of all devices": stop the live connection first (so the server dropping it can't show
  /// "session expired"), send the request, then leave and sign out.
  Future<void> _send({String? currentPassword, String? idToken}) async {
    final auth = context.read<AuthProvider>();
    final realtime = context.read<RealtimeService?>();
    final navigator = Navigator.of(context);
    final l = context.l10n;
    realtime?.stop();
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await ApiClient.deleteAccount(currentPassword: currentPassword, idToken: idToken);
    } on ApiException catch (e) {
      // A 401 with no code: the session had already ended, so there is nothing left to sign out of but here.
      if (e.statusCode == 401 && e.code == null) {
        navigator.popUntil((r) => r.isFirst); // this screen is a pushed route; leave it so sign-in shows
        await auth.logout();
        return;
      }
      if (e.code == 'wrong_google') await auth.signOutGoogleLocally();
      if (realtime != null) {
        realtime.syncOnFirstConnect = true;
        realtime.start();
      }
      if (!mounted) return;
      setState(() {
        _sending = false;
        _error = switch (e.code) {
          'wrong_password' => l.deleteWrongPassword,
          'wrong_google' => l.deleteWrongGoogle,
          'google_failed' => l.deleteGoogleFailed,
          _ when e.statusCode == 503 && idToken != null => l.deleteGoogleDown, // Google's keys; a password 503 keeps the server's words
          // No answer at all: the delete may have worked, so the next request decides (a 401 signs out).
          _ when e.isNoConnection || e.statusCode == 502 || e.statusCode == 504 => l.deleteUnsure,
          _ => context.asSent(e.message),
        };
      });
      return;
    }
    navigator.popUntil((r) => r.isFirst);
    await auth.finishAccountDeleted();
  }

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final auth = context.watch<AuthProvider>();
    final hasPassword = auth.user?.passwordSet ?? true;
    return PopScope(
      canPop: !_sending,
      child: AnnotatedRegion<SystemUiOverlayStyle>(
        value: nx.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
        child: Scaffold(
          backgroundColor: nx.bg,
          body: SafeArea(
            child: SingleChildScrollView(
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              padding: const EdgeInsetsDirectional.fromSTEB(20, 10, 20, 40),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  NxBackButton(onTap: _sending ? () {} : null),
                  const SizedBox(height: 18),
                  Semantics(
                    header: true,
                    child: Text(l.deleteAccount,
                        style: NxType.display(34, color: nx.text, letterSpacing: -1.4, height: 1.05)),
                  ),
                  const SizedBox(height: 18),
                  NxProfileCard(children: [
                    Text(l.deleteAccountLead, style: NxType.body(15, weight: FontWeight.w700, color: nx.text)),
                    const SizedBox(height: 10),
                    Text(l.deleteAccountGoes, style: NxType.body(14.5, color: nx.text)),
                    const SizedBox(height: 10),
                    for (final t in [l.deleteAccountItem1, l.deleteAccountItem2, l.deleteAccountItem3, l.deleteAccountItem4])
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Padding(
                            padding: const EdgeInsets.only(top: 7),
                            child: Container(width: 5, height: 5, decoration: BoxDecoration(color: nx.text, shape: BoxShape.circle)),
                          ),
                          const SizedBox(width: 10),
                          Expanded(child: Text(t, style: NxType.body(14, color: nx.text))),
                        ]),
                      ),
                    const SizedBox(height: 4),
                    Text(l.deleteAccountShops, style: NxType.body(13.5, color: nx.muted, height: 1.4)),
                    const SizedBox(height: 10),
                    Text(l.deleteAccountPos, style: NxType.body(13.5, color: nx.muted, height: 1.4)),
                    const SizedBox(height: 14),
                    const NxRowDivider(),
                    const SizedBox(height: 14),
                    if (hasPassword) _passwordField(nx, l) else _googleProof(nx, l, auth),
                    if (_error != null) ...[
                      const SizedBox(height: 12),
                      Semantics(liveRegion: true, child: NxNoticeBanner(_error!, error: true)),
                    ],
                  ]),
                  if (hasPassword) ...[
                    const SizedBox(height: 16),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        key: const ValueKey('delete-account-button'),
                        onPressed: _sending ? null : _withPassword,
                        style: NxButtonStyle.outline(nx, color: nx.danger),
                        child: _sending
                            ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.5, color: nx.danger))
                            : Text(l.deleteAccount),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _passwordField(Nx nx, AppLocalizations l) => Form(
        key: _formKey,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(l.currentPassword.toUpperCase(), style: NxType.label(nx.muted)),
          ),
          TextFormField(
            key: const ValueKey('delete-account-password'),
            controller: _password,
            obscureText: _obscure,
            enabled: !_sending,
            textDirection: TextDirection.ltr,
            style: NxType.body(15.5, color: nx.text),
            validator: (v) => (v == null || v.isEmpty) ? l.enterCurrentPassword : null,
            decoration: nxInput(nx,
                hint: '••••••••',
                hintTextDirection: latinHintDirection('••••••••'),
                suffix: IconButton(
                  tooltip: _obscure ? l.showPassword : l.hidePassword,
                  icon: Icon(_obscure ? Icons.visibility_off : Icons.visibility, color: nx.muted, size: 18),
                  onPressed: () => setState(() => _obscure = !_obscure),
                )),
          ),
        ]),
      );

  Widget _googleProof(Nx nx, AppLocalizations l, AuthProvider auth) {
    if (!auth.googleAvailable) {
      return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(l.deleteGoogleOff, style: NxType.body(14.5, color: nx.text)),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: TextButton(
            key: const ValueKey('delete-set-password'),
            style: TextButton.styleFrom(minimumSize: const Size(44, 44)),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(
                builder: (_) => ForgotPasswordScreen(initialEmail: auth.user?.email ?? '', setPassword: true))),
            child: NxLinkText(l.setAPassword,
                style: NxType.body(13.5, weight: FontWeight.w700, color: nx.accent), color: nx.accent),
          ),
        ),
      ]);
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(l.deleteGoogleBody, style: NxType.body(14.5, color: nx.text)),
      const SizedBox(height: 12),
      GoogleSignInButton(onPressed: _sending ? null : _withGoogle, busy: _sending),
    ]);
  }
}
