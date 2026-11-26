import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import '../core/api_client.dart';
import '../core/auth_provider.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/l10n.dart';
import '../core/login_challenge.dart';
import '../widgets/code_boxes.dart';

/// Enter the 6-digit code emailed to the user.
/// [sendOnOpen]: request a fresh code when the screen opens (false when the
/// backend has just sent one, e.g. right after registering or changing email).
/// [login]: two-step sign-in mode. The code is a sign-in code for this
/// challenge, and the right one logs the user in (see [openLogin]).
class VerifyEmailScreen extends StatefulWidget {
  final bool sendOnOpen;
  final LoginChallenge? login;
  const VerifyEmailScreen({super.key, this.sendOnOpen = true, this.login});

  static Future<void> open(BuildContext context, {bool sendOnOpen = true}) =>
      Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => VerifyEmailScreen(sendOnOpen: sendOnOpen)));

  /// "Confirm it's you" after a correct password on an account with two-step
  /// sign-in on. Asks for a code when it opens.
  static Future<void> openLogin(BuildContext context, LoginChallenge c) =>
      Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => VerifyEmailScreen(login: c)));

  @override
  State<VerifyEmailScreen> createState() => _VerifyEmailScreenState();
}

class _VerifyEmailScreenState extends State<VerifyEmailScreen> {
  static const _codeLength = CodeBoxes.length;
  static const _resendSeconds = 60;

  final _codeCtrl = TextEditingController();
  final _focus = FocusNode();
  bool _verifying = false;
  bool _sending = false;
  String? _error;
  String? _info;
  int _cooldown = 0;
  Timer? _timer;

  /// Login mode: the challenge was rejected (expired, or the password changed),
  /// so the only way on is back to the login form.
  bool _expired = false;

  bool get _loginMode => widget.login != null;

  @override
  void initState() {
    super.initState();
    if (widget.sendOnOpen) {
      _resend();
    } else {
      _startCooldown(_resendSeconds);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) => _focus.requestFocus());
  }

  @override
  void dispose() {
    _timer?.cancel();
    _codeCtrl.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _startCooldown(int seconds) {
    _timer?.cancel();
    setState(() => _cooldown = seconds);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      setState(() => _cooldown--);
      if (_cooldown <= 0) t.cancel();
    });
  }

  Future<void> _resend() async {
    setState(() { _sending = true; _error = null; _info = null; });
    try {
      final login = widget.login;
      if (login == null) {
        await ApiClient.sendEmailCode();
      } else {
        await ApiClient.sendLoginCode(login.challengeToken);
      }
      _codeCtrl.clear();
      if (!mounted) return;
      setState(() => _info = context.l10n.newCodeOnWay);
      _startCooldown(_resendSeconds);
    } on ApiException catch (e) {
      // 429: a code was sent recently — wait out the remaining seconds
      // (the server's waitSeconds; the message text is never parsed, C2).
      final wait = e.waitSeconds;
      if (e.statusCode == 429 && wait != null && wait > 0) {
        _startCooldown(wait);
      } else {
        setState(() {
          _error = e.message;
          if (_loginMode && e.statusCode == 401) _expired = true;
        });
      }
    } catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _verify() async {
    final code = _codeCtrl.text;
    if (code.length != _codeLength || _verifying) return;
    setState(() { _verifying = true; _error = null; _info = null; });
    final auth = context.read<AuthProvider>();
    final login = widget.login;
    final navigator = Navigator.of(context);
    try {
      if (login != null) {
        final session = await ApiClient.verifyLogin(login.challengeToken, code);
        // The app shell replaces the login form under this route, so the pop
        // shows the dashboard. If the user tapped Cancel while waiting, this
        // route is already gone: popping again would pop the app shell.
        await auth.completeLogin(session.token, session.user);
        if (mounted) navigator.pop();
        return;
      }
      final user = await ApiClient.verifyEmail(code);
      auth.updateUser(user);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        backgroundColor: AppColors.teal,
        content: Text(context.l10n.emailVerifiedSnack,
          style: NxType.body(14, color: AppColors.ink, weight: FontWeight.w700)),
      ));
      Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      _codeCtrl.clear();
      setState(() {
        _error = e.toString();
        if (_loginMode && e is ApiException && e.statusCode == 401) _expired = true;
      });
      _focus.requestFocus();
    } finally {
      if (mounted) setState(() => _verifying = false);
    }
  }

  /// 45 → "0:45" (the Arabic countdown, inside an LTR island).
  static String _clock(int s) => '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) {
    final nx          = Nx.of(context);
    final l           = context.l10n;
    final login       = widget.login;
    final email       = login?.email ?? context.watch<AuthProvider>().user?.email ?? '';
    final pageBg      = nx.dark ? AppColors.ink : AppColors.pageVerify;
    final onPage      = nx.dark ? Colors.white : AppColors.ink;
    const ink         = AppColors.ink;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: Theme.of(context).brightness == Brightness.dark
          ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
      child: Scaffold(
      backgroundColor: pageBg,
      body: SafeArea(
        child: SingleChildScrollView(
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          padding: const EdgeInsetsDirectional.fromSTEB(24, 10, 24, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    width: 44, height: 44,
                    decoration: const BoxDecoration(color: ink, shape: BoxShape.circle),
                    child: Icon(
                      login != null ? Icons.lock_outline_rounded : Icons.mark_email_unread_outlined,
                      color: Colors.white, size: 22),
                  ),
                  const Spacer(),
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(),
                    // Email mode: skip for now (verify later from Profile).
                    // Login mode: back to the login form, which keeps what was typed.
                    child: NxLinkText(login != null ? l.cancel : l.verifyLater,
                      style: NxType.body(15, color: onPage, weight: FontWeight.w700),
                      color: onPage),
                  ),
                ],
              ),
              const SizedBox(height: 22),
              Text(login != null ? l.confirmItsYou : l.checkYourEmail,
                style: NxType.display(44, color: onPage, letterSpacing: -2, height: 1)),
              const SizedBox(height: 12),
              Text.rich(
                TextSpan(children: [
                  TextSpan(text: login != null
                      ? l.sentSignInCodeTo
                      : l.sentCodeTo),
                  TextSpan(text: context.isArabic ? isolateLtr(email) : email,
                    style: const TextStyle(fontWeight: FontWeight.w700)),
                ]),
                style: NxType.body(15, color: onPage, height: 1.45),
              ),
              const SizedBox(height: 26),

              // Code boxes on a slip: one hidden text field drives six boxes
              CodeBoxes(
                controller: _codeCtrl,
                focusNode: _focus,
                hasError: _error != null,
                onChanged: (v) {
                  setState(() => _error = null);
                  if (v.length == _codeLength) _verify();
                },
              ),
              const SizedBox(height: 18),

              if (_error != null)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                  decoration: BoxDecoration(
                    color: AppColors.coral,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: ink, width: 2)),
                  child: Text(context.asSent(_error!),
                    style: NxType.body(13.5, color: ink, weight: FontWeight.w600)),
                )
              else if (_info != null)
                Text(_info!,
                  style: NxType.body(14, color: onPage, weight: FontWeight.w700)),
              const SizedBox(height: 26),

              SizedBox(
                width: double.infinity,
                child: ElevatedButton(
                  onPressed: _expired
                      ? () => Navigator.of(context).pop()
                      : _verifying ? null : _verify,
                  style: NxButtonStyle.solid(nx,
                    fill: nx.dark ? AppColors.lime : ink,
                    text: nx.dark ? ink : Colors.white, height: 56),
                  child: _verifying
                      ? SizedBox(width: 20, height: 20,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.5, color: nx.dark ? ink : Colors.white))
                      : Text(_expired ? l.backToLogin : login != null ? l.signInShort : l.verifyEmailButton),
                ),
              ),
              const SizedBox(height: 12),

              Center(
                child: Column(
                  children: [
                    if (!_expired) TextButton(
                      onPressed: (_cooldown > 0 || _sending) ? null : _resend,
                      child: Text(
                        _sending
                            ? l.sending
                            : _cooldown > 0
                                ? l.resendIn(_cooldown, isolateLtr(_clock(_cooldown)))
                                : l.resendCode,
                        style: NxType.mono(13.5, color: onPage,
                          weight: (_cooldown > 0 || _sending) ? FontWeight.w400 : FontWeight.w500)),
                    ),
                    const SizedBox(height: 2),
                    Text(l.checkSpam,
                      style: NxType.body(12.5, color: onPage)),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    ),
    );
  }
}
