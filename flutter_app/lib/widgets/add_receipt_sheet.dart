import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/api_client.dart';
import '../core/auth_provider.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/l10n.dart';
import '../core/realtime_service.dart';
import '../core/receipt_photo.dart';
import '../screens/claim_receipt_screen.dart';
import '../screens/own_receipt_form_screen.dart';
import '../screens/verify_email_screen.dart';
import 'notice_banner.dart';

/// SharedPreferences flag: the "Before you scan" notice was accepted on this device.
const kScanNoticeSeenKey = 'nexus_scan_notice_seen';

/// What the sheet asks its opener to do once it has closed.
sealed class _Next {
  const _Next();
}

class _TypeIt extends _Next {
  const _TypeIt();
}

class _Verify extends _Next {
  const _Verify();
}

class _Claim extends _Next {
  const _Claim();
}

class _Review extends _Next {
  final Map<String, dynamic> draft;
  final int? scansLeft;
  const _Review(this.draft, this.scansLeft);
}

enum _Stage { options, notice, reading, error }

enum _Act { tryAgain, anotherPhoto, typeInstead, verify }

/// One scan error state (design 3.4): title, banner, tone, the solid button,
/// and whether "Type it in instead" follows as the outline one.
class _ScanError {
  final String title;
  final String text;
  final bool coral;
  final _Act solid;
  const _ScanError(this.title, this.text, this.solid, {this.coral = false});
  bool get withTypeIt => solid != _Act.typeInstead;
}

/// "Add a receipt" (design 3): Type it in, Scan with camera, Choose a photo, Claim a printed receipt.
/// The first-scan notice, the reading state and the scan errors swap in place.
class AddReceiptSheet extends StatefulWidget {
  /// [offline]: the opener's last load came from the phone's copies.
  final bool offline;
  final bool verified;
  const AddReceiptSheet({super.key, this.offline = false, this.verified = true});

  /// Opens the sheet; once it closes, opens the form or the verify screen.
  static Future<void> open(BuildContext context, {bool offline = false}) async {
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    final verified = context.read<AuthProvider?>()?.user?.emailVerified ?? false;
    final next = await showModalBottomSheet<_Next>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      sheetAnimationStyle: reduceMotion ? AnimationStyle.noAnimation : null,
      builder: (_) => AddReceiptSheet(offline: offline, verified: verified),
    );
    if (!context.mounted || next == null) return;
    final realtime = context.read<RealtimeService?>();
    switch (next) {
      case _Claim():
        // The shell shows the claimed receipt like a live one (and ignores the socket's copy).
        final event = await ClaimReceiptScreen.open(context);
        if (event != null) realtime?.deliver(event);
      case _TypeIt():
        await OwnReceiptFormScreen.open(context);
      case _Verify():
        await VerifyEmailScreen.open(context);
      case _Review(:final draft, :final scansLeft):
        await OwnReceiptFormScreen.open(context, draft: draft, scansLeft: scansLeft);
    }
  }

  @override
  State<AddReceiptSheet> createState() => _AddReceiptSheetState();
}

class _AddReceiptSheetState extends State<AddReceiptSheet> {
  _Stage _stage = _Stage.options;
  PhotoSource _source = PhotoSource.camera;
  _ScanError? _error;
  Uint8List? _bytes; // only for "Try again"; dropped when the sheet closes
  int _attempt = 0; // a Cancel bumps it, so a late answer is ignored
  bool _still = false;
  Timer? _stillTimer;

  @override
  void dispose() {
    _stillTimer?.cancel();
    _bytes = null;
    super.dispose();
  }

  void _close([_Next? next]) => Navigator.of(context).pop(next);

  Future<void> _onScanOption(PhotoSource source) async {
    if (!widget.verified) return _close(const _Verify());
    _source = source;
    final prefs = await SharedPreferences.getInstance();
    if (!mounted) return;
    if (prefs.getBool(kScanNoticeSeenKey) != true) {
      setState(() => _stage = _Stage.notice);
      return;
    }
    await _pick();
  }

  Future<void> _acceptNotice() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(kScanNoticeSeenKey, true);
    if (mounted) await _pick();
  }

  Future<void> _pick() async {
    final l = context.l10n;
    final PhotoResult result;
    try {
      result = await ReceiptPhotoPicker.instance.pick(_source);
    } catch (_) {
      // Any other picker failure: the generic "Scanning didn't work" row.
      if (mounted) _showError(_ScanError(l.scanTitleFailed, l.scanErrFallback, _Act.typeInstead, coral: true));
      return;
    }
    if (!mounted) return;
    switch (result) {
      case PhotoCancelled():
        setState(() => _stage = _Stage.options);
      case PhotoDenied():
        final camera = _source == PhotoSource.camera;
        _showError(_ScanError(
          camera ? l.scanTitleCamera : l.scanTitlePhotos,
          camera ? l.scanErrCamera : l.scanErrPhotos,
          _Act.typeInstead,
        ));
      case PhotoPicked(:final bytes):
        _bytes = bytes;
        await _scan();
    }
  }

  Future<void> _scan() async {
    final bytes = _bytes;
    if (bytes == null) return;
    final attempt = ++_attempt;
    _stillTimer?.cancel();
    _stillTimer = Timer(const Duration(seconds: 15), () {
      if (mounted && attempt == _attempt) setState(() => _still = true);
    });
    setState(() {
      _stage = _Stage.reading;
      _still = false;
    });
    try {
      final res = await ApiClient.scanReceipt(bytes);
      if (!mounted || attempt != _attempt) return;
      _stillTimer?.cancel();
      _bytes = null;
      final draft = res['draft'];
      final left = res['scansLeft'];
      _close(_Review(draft is Map<String, dynamic> ? draft : const {}, left is num ? left.toInt() : null));
    } on ApiException catch (e) {
      if (!mounted || attempt != _attempt) return;
      _stillTimer?.cancel();
      _showError(_errorFor(e));
    }
  }

  void _cancelScan() {
    _attempt++;
    _stillTimer?.cancel();
    _bytes = null;
    setState(() => _stage = _Stage.options);
  }

  void _showError(_ScanError e) => setState(() {
        _error = e;
        _stage = _Stage.error;
      });

  /// Design 3.4: the row from the reply's code, or its status for 413 and a
  /// code-less 415, or no connection. Coded rows show the server's words.
  _ScanError _errorFor(ApiException e) {
    final l = context.l10n;
    if (e.isNoConnection) return _ScanError(l.scanTitleOffline, e.message, _Act.tryAgain, coral: true);
    final server = e.fromServer ? context.asSent(e.message) : l.scanErrFallback;
    switch (e.code) {
      case 'not_receipt':
        return _ScanError(l.scanTitleNotReceipt, server, _Act.anotherPhoto);
      case 'ai_failed':
        return _ScanError(l.scanTitleFailed, server, _Act.tryAgain, coral: true);
      case 'ai_busy':
      case 'busy':
        return _ScanError(l.scanTitleBusy, server, _Act.tryAgain);
      case 'ai_off':
        return _ScanError(l.scanTitleOff, server, _Act.typeInstead);
      case 'cap':
        return _ScanError(l.scanTitleCap, server, _Act.typeInstead);
      case 'rate':
        return _ScanError(l.scanTitleRate, server, _Act.typeInstead);
      case 'in_flight':
        return _ScanError(l.scanTitleInFlight, server, _Act.tryAgain);
      case 'unverified':
        return _ScanError(l.scanTitleUnverified, server, _Act.verify);
      case 'bad_format':
        return _ScanError(l.scanTitleFormat, server, _Act.anotherPhoto);
    }
    if (e.code == null && e.statusCode == 413) {
      return _ScanError(l.scanTitleTooLarge, l.scanErrTooLarge, _Act.anotherPhoto);
    }
    if (e.code == null && e.statusCode == 415) {
      return _ScanError(l.scanTitleFormat, l.scanErrFormat, _Act.anotherPhoto);
    }
    return _ScanError(l.scanTitleFailed, l.scanErrFallback, _Act.tryAgain, coral: true);
  }

  void _run(_Act act) {
    switch (act) {
      case _Act.tryAgain:
        _scan();
      case _Act.anotherPhoto:
        _pick();
      case _Act.typeInstead:
        _close(const _TypeIt());
      case _Act.verify:
        _close(const _Verify());
    }
  }

  @override
  Widget build(BuildContext context) {
    final reading = _stage == _Stage.reading;
    final content = switch (_stage) {
      _Stage.options => _options(context),
      _Stage.notice => _notice(context),
      _Stage.reading => _reading(context),
      _Stage.error => _errorView(context, _error!),
    };
    return PopScope(
      canPop: !reading,
      // While reading, a drag on the sheet is taken here, so Cancel is the way out.
      child: GestureDetector(
        onVerticalDragStart: reading ? (_) {} : null,
        onVerticalDragUpdate: reading ? (_) {} : null,
        child: NxSheet(
          // Scrolls when it doesn't fit (Arabic at 320x640, text scale 1.3).
          child: Flexible(child: SingleChildScrollView(child: content)),
        ),
      ),
    );
  }

  // ── Options ─────────────────────────────────────────────────────────────
  Widget _options(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final off = widget.offline;
    final scanSub = widget.verified ? null : l.addScanNeedsVerify;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Semantics(header: true,
            child: Text(l.addReceiptTitle, style: NxType.display(24, color: nx.text))),
        const SizedBox(height: 6),
        Text(l.addReceiptSubtitle, style: NxType.body(14.5, color: nx.muted, height: 1.4)),
        if (off) ...[
          const SizedBox(height: 12),
          NxNoticeBanner(l.addReceiptOffline),
        ],
        const SizedBox(height: 16),
        _OptionCard(
          key: const ValueKey('add-receipt-type'),
          icon: Icons.edit_note_rounded,
          title: l.addTypeTitle,
          subtitle: l.addTypeSub,
          onTap: off ? null : () => _close(const _TypeIt()),
        ),
        const SizedBox(height: 10),
        _OptionCard(
          key: const ValueKey('add-receipt-camera'),
          icon: Icons.photo_camera_outlined,
          title: l.addCameraTitle,
          subtitle: scanSub ?? l.addCameraSub,
          subtitleStrong: scanSub != null,
          onTap: off ? null : () => _onScanOption(PhotoSource.camera),
        ),
        const SizedBox(height: 10),
        _OptionCard(
          key: const ValueKey('add-receipt-library'),
          icon: Icons.photo_library_outlined,
          title: l.addLibraryTitle,
          subtitle: scanSub ?? l.addLibrarySub,
          subtitleStrong: scanSub != null,
          onTap: off ? null : () => _onScanOption(PhotoSource.library),
        ),
        const SizedBox(height: 10),
        _OptionCard(
          key: const ValueKey('add-receipt-claim'),
          icon: Icons.qr_code_scanner_rounded,
          title: l.addClaimTitle,
          subtitle: l.addClaimSub,
          onTap: off ? null : () => _close(const _Claim()),
        ),
        const SizedBox(height: 16),
        _InfoRow(l.addReceiptFooter),
      ],
    );
  }

  // ── "Before you scan" (C5) ──────────────────────────────────────────────
  Widget _notice(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    return Column(
      key: const ValueKey('scan-privacy'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(header: true, liveRegion: true,
            child: Text(l.scanNoticeTitle, style: NxType.display(22, color: nx.text))),
        const SizedBox(height: 8),
        Text(l.scanNoticeBody, style: NxType.body(14.5, color: nx.text, height: 1.4)),
        const SizedBox(height: 12),
        _InfoRow(l.scanNoticeTip),
        const SizedBox(height: 22),
        ElevatedButton(
          key: const ValueKey('scan-privacy-continue'),
          onPressed: _acceptNotice,
          style: NxButtonStyle.solid(nx),
          child: Text(_source == PhotoSource.camera ? l.addCameraTitle : l.addLibraryTitle),
        ),
        const SizedBox(height: 12),
        _typeInsteadButton(nx, l),
      ],
    );
  }

  // ── Reading ─────────────────────────────────────────────────────────────
  Widget _reading(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Center(child: _MiniSlip()),
        const SizedBox(height: 18),
        Semantics(liveRegion: true,
            child: Text(l.scanReading, textAlign: TextAlign.center,
                style: NxType.display(22, color: nx.text))),
        const SizedBox(height: 6),
        Text(_still ? l.scanStillReading : l.scanReadingSub,
            textAlign: TextAlign.center, style: NxType.body(14, color: nx.muted)),
        const SizedBox(height: 22),
        OutlinedButton(
          key: const ValueKey('scan-cancel'),
          onPressed: _cancelScan,
          style: NxButtonStyle.outline(nx),
          child: Text(l.cancel),
        ),
      ],
    );
  }

  // ── Errors (design 3.4) ─────────────────────────────────────────────────
  Widget _errorView(BuildContext context, _ScanError e) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final label = switch (e.solid) {
      _Act.tryAgain => l.tryAgain,
      _Act.anotherPhoto => l.scanTryAnotherPhoto,
      _Act.typeInstead => l.scanTypeInstead,
      _Act.verify => l.verifyEmailButton,
    };
    final key = switch (e.solid) {
      _Act.tryAgain => 'scan-retry',
      _Act.anotherPhoto => 'scan-another-photo',
      _Act.typeInstead => 'scan-type-instead',
      _Act.verify => 'scan-verify',
    };
    return Column(
      key: const ValueKey('scan-error'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(header: true, liveRegion: true,
            child: Text(e.title, style: NxType.display(22, color: nx.text))),
        const SizedBox(height: 12),
        NxNoticeBanner(e.text, error: e.coral),
        const SizedBox(height: 22),
        ElevatedButton(
          key: ValueKey(key),
          onPressed: () => _run(e.solid),
          style: NxButtonStyle.solid(nx),
          child: Text(label),
        ),
        if (e.withTypeIt) ...[
          const SizedBox(height: 12),
          _typeInsteadButton(nx, l),
        ],
      ],
    );
  }

  Widget _typeInsteadButton(Nx nx, AppLocalizations l) => OutlinedButton(
        key: const ValueKey('scan-type-instead'),
        onPressed: () => _close(const _TypeIt()),
        style: NxButtonStyle.outline(nx),
        child: Text(l.scanTypeInstead),
      );
}

/// One choice on the sheet: a 44 icon circle, title and subtitle, chevron.
class _OptionCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final String subtitle;
  final bool subtitleStrong;
  final VoidCallback? onTap;
  const _OptionCard({super.key, required this.icon, required this.title,
      required this.subtitle, this.subtitleStrong = false, this.onTap});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final card = NxCard(
      shadow: 0,
      padding: const EdgeInsets.all(14),
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 44),
        child: Row(children: [
          Container(
            width: 44, height: 44,
            decoration: BoxDecoration(shape: BoxShape.circle,
                border: Border.all(color: nx.line, width: 2)),
            child: Icon(icon, size: 22, color: nx.text),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: NxType.body(15, weight: FontWeight.w700, color: nx.text)),
              const SizedBox(height: 2),
              Text(subtitle, style: NxType.body(13,
                  color: subtitleStrong ? nx.text : nx.muted, height: 1.35)),
            ]),
          ),
          const SizedBox(width: 8),
          Icon(Icons.chevron_right_rounded, size: 22, color: nx.muted),
        ]),
      ),
    );
    if (onTap != null) return Semantics(button: true, child: card);
    return Semantics(enabled: false, child: Opacity(opacity: 0.4, child: card));
  }
}

/// ⓘ + a muted note (the sheet footer, the scan tip).
class _InfoRow extends StatelessWidget {
  final String text;
  const _InfoRow(this.text);

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(Icons.info_outline, size: 16, color: nx.muted),
      const SizedBox(width: 8),
      Expanded(child: Text(text, style: NxType.body(12.5, color: nx.muted, height: 1.4))),
    ]);
  }
}

/// The decorative slip while Claude reads the photo: a cobalt line sweeps
/// down it, or a spinner under Reduce Motion.
class _MiniSlip extends StatefulWidget {
  const _MiniSlip();

  @override
  State<_MiniSlip> createState() => _MiniSlipState();
}

class _MiniSlipState extends State<_MiniSlip> with SingleTickerProviderStateMixin {
  late final AnimationController _sweep =
      AnimationController(vsync: this, duration: const Duration(milliseconds: 1400));

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final reduce = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    if (reduce) {
      _sweep.stop();
    } else if (!_sweep.isAnimating) {
      _sweep.repeat();
    }
  }

  @override
  void dispose() {
    _sweep.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final reduce = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    Widget dots(double f) => FractionallySizedBox(
          widthFactor: f,
          alignment: AlignmentDirectional.centerStart,
          child: const DashedRule(color: AppColors.dotted, thickness: 1.5, dash: 3, gap: 3),
        );
    final body = Container(
      width: 132,
      color: Colors.white,
      padding: const EdgeInsets.all(14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        dots(1), const SizedBox(height: 10),
        dots(0.7), const SizedBox(height: 10),
        dots(0.85), const SizedBox(height: 12),
        const DashedRule(color: AppColors.ink),
        const SizedBox(height: 10),
        Container(width: 44, height: 10,
            decoration: BoxDecoration(color: AppColors.ink, borderRadius: BorderRadius.circular(3))),
      ]),
    );
    return ExcludeSemantics(
      child: Container(
        decoration: BoxDecoration(boxShadow: [BoxShadow(color: nx.shadow, offset: const Offset(5, 5))]),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const SizedBox(width: 132, child: ReceiptEdge(color: Colors.white, up: true)),
          Stack(alignment: Alignment.center, children: [
            body,
            if (reduce)
              SizedBox(width: 22, height: 22,
                  child: CircularProgressIndicator(strokeWidth: 2.5, color: AppColors.cobalt))
            else
              Positioned.fill(
                child: AnimatedBuilder(
                  animation: _sweep,
                  builder: (context, child) => Align(
                    alignment: Alignment(0, Curves.easeInOut.transform(_sweep.value) * 2 - 1),
                    child: Container(height: 2, margin: const EdgeInsets.symmetric(horizontal: 14),
                        color: AppColors.cobalt),
                  ),
                ),
              ),
          ]),
          const SizedBox(width: 132, child: ReceiptEdge(color: Colors.white)),
        ]),
      ),
    );
  }
}
