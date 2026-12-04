import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../core/api_client.dart';
import '../core/claim_code.dart';
import '../core/design.dart';
import '../core/l10n.dart';
import '../core/receipt_event.dart';
import '../widgets/notice_banner.dart';

/// Builds the camera view. [onCode] gets every QR text read; [onUnavailable]
/// says the camera can't be used ([denied]: the permission was refused).
/// Tests pass their own, because the real one needs the phone's camera.
typedef ClaimScannerBuilder = Widget Function(
    BuildContext context, void Function(String raw) onCode, void Function(bool denied) onUnavailable);

enum _Cam { on, off, denied }

/// "Claim a receipt" (Phase 17, design 5.2): scan the QR on a printed receipt or
/// type the code under it. Pops with the [ReceiptEvent] the server replied with,
/// or closes quietly when the live push already showed the receipt.
/// The code is never logged, saved, cached or queued offline (S44).
class ClaimReceiptScreen extends StatefulWidget {
  final ClaimScannerBuilder? scannerBuilder;
  const ClaimReceiptScreen({super.key, this.scannerBuilder});

  static Future<ReceiptEvent?> open(BuildContext context) =>
      Navigator.of(context).push<ReceiptEvent>(MaterialPageRoute(builder: (_) => const ClaimReceiptScreen()));

  @override
  State<ClaimReceiptScreen> createState() => _ClaimReceiptScreenState();
}

class _CodeFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(TextEditingValue old, TextEditingValue v) {
    final t = claimInputText(v.text);
    return t == v.text ? v : v.copyWith(text: t, selection: v.selection);
  }
}

class _ClaimReceiptScreenState extends State<ClaimReceiptScreen> {
  final _field = TextEditingController();
  _Cam _cam = _Cam.on;
  bool _busy = false;
  ApiException? _error;
  String? _lastCode; // for Retry after no connection
  bool _notNexus = false;
  Timer? _notNexusTimer;
  String? _badRaw; // a value that just failed: ignored for 2 s
  DateTime _badAt = DateTime(0);

  @override
  void dispose() {
    _notNexusTimer?.cancel();
    _field.dispose();
    super.dispose();
  }

  void _onRead(String raw) {
    if (_busy) return;
    if (raw == _badRaw && DateTime.now().difference(_badAt) < const Duration(seconds: 2)) return;
    final code = normalizeClaimCode(raw);
    if (code == null) {
      // Anything else (a URL, the customer's own QR, another code) is only ignored, never opened.
      _badRaw = raw;
      _badAt = DateTime.now();
      setState(() => _notNexus = true);
      _notNexusTimer?.cancel();
      _notNexusTimer = Timer(const Duration(seconds: 3), () {
        if (mounted) setState(() => _notNexus = false);
      });
      return;
    }
    _claim(code);
  }

  void _onUnavailable(bool denied) {
    if (mounted && _cam == _Cam.on) setState(() => _cam = denied ? _Cam.denied : _Cam.off);
  }

  Future<void> _claim(String code) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
      _lastCode = code;
    });
    try {
      final event = await ApiClient.claimReceipt(code);
      if (!mounted) return;
      // If the live push already put its sheet on top, close this screen from under it.
      final route = ModalRoute.of(context);
      if (route != null && !route.isCurrent) {
        Navigator.of(context).removeRoute(route);
      } else {
        Navigator.of(context).pop(event);
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      _badRaw = code;
      _badAt = DateTime.now();
      setState(() {
        _busy = false;
        _error = e;
      });
    }
  }

  Widget _errorBanner(AppLocalizations l, Nx nx) {
    final e = _error!;
    final amber = e.statusCode == 403 || e.statusCode == 429;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      NxNoticeBanner(e.message, error: !amber),
      if (e.isNoConnection) ...[
        const SizedBox(height: 12),
        OutlinedButton(
          key: const ValueKey('claim-retry'),
          onPressed: _busy || _lastCode == null ? null : () => _claim(_lastCode!),
          style: NxButtonStyle.outline(nx),
          child: Text(l.tryAgain),
        ),
      ],
      const SizedBox(height: 12),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final ready = normalizeClaimCode(_field.text) != null && !_busy;
    final builder = widget.scannerBuilder ?? _liveScanner;

    return Scaffold(
      backgroundColor: nx.bg,
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsetsDirectional.fromSTEB(20, 10, 20, 40),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Align(alignment: AlignmentDirectional.centerStart, child: NxBackButton()),
              const SizedBox(height: 14),
              Semantics(
                header: true,
                child: Text(l.claimTitle,
                    style: NxType.display(34, color: nx.text, letterSpacing: -1.4, height: 1.05)),
              ),
              const SizedBox(height: 8),
              Text(l.claimIntro, style: NxType.body(14.5, color: nx.muted, height: 1.4)),
              const SizedBox(height: 16),
              if (_cam == _Cam.on) ...[
                Semantics(
                  label: l.claimCameraView,
                  child: NxCard(
                    padding: EdgeInsets.zero,
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(16),
                      child: SizedBox(
                        height: 240,
                        child: Stack(fit: StackFit.expand, children: [
                          builder(context, _onRead, _onUnavailable),
                          const IgnorePointer(child: CustomPaint(painter: _BracketPainter())),
                        ]),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 8),
                Text(l.claimCameraHelp, style: NxType.body(13, color: nx.muted)),
              ] else
                Row(
                  key: const ValueKey('claim-camera-off'),
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(Icons.info_outline, size: 16, color: nx.muted),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(_cam == _Cam.denied ? l.claimCameraDenied : l.claimCameraOff,
                          style: NxType.body(12.5, color: nx.muted, height: 1.4)),
                    ),
                  ],
                ),
              if (_notNexus) ...[
                const SizedBox(height: 12),
                NxNoticeBanner(l.claimNotNexus),
              ],
              const SizedBox(height: 22),
              Text(l.claimFieldLabel, style: NxType.body(14, weight: FontWeight.w700, color: nx.text)),
              const SizedBox(height: 8),
              Semantics(
                label: l.claimFieldLabel,
                child: TextField(
                  key: const ValueKey('claim-field'),
                  controller: _field,
                  enabled: !_busy,
                  // An LTR island in Arabic too.
                  textDirection: TextDirection.ltr,
                  textAlign: TextAlign.left,
                  textCapitalization: TextCapitalization.characters,
                  autocorrect: false,
                  enableSuggestions: false,
                  keyboardType: TextInputType.visiblePassword,
                  inputFormatters: [_CodeFormatter(), LengthLimitingTextInputFormatter(20)],
                  style: NxType.mono(18, color: nx.text, latin: true),
                  decoration: nxInput(nx, hint: 'NXC-ABCDE-FGHJK', hintTextDirection: TextDirection.ltr),
                  onChanged: (_) => setState(() => _error = null),
                  onSubmitted: (_) {
                    final code = normalizeClaimCode(_field.text);
                    if (code != null) _claim(code);
                  },
                ),
              ),
              const SizedBox(height: 12),
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(Icons.info_outline, size: 16, color: nx.muted),
                const SizedBox(width: 8),
                Expanded(child: Text(l.claimNote, style: NxType.body(12.5, color: nx.muted, height: 1.4))),
              ]),
              const SizedBox(height: 22),
              if (_error != null) _errorBanner(l, nx),
              ElevatedButton(
                key: const ValueKey('claim-button'),
                onPressed: ready ? () => _claim(normalizeClaimCode(_field.text)!) : null,
                style: NxButtonStyle.solid(nx),
                child: _busy
                    ? Semantics(
                        label: l.claimBusy,
                        child: SizedBox(
                            width: 20, height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2.5, color: nx.onButton)),
                      )
                    : Text(l.claimButton),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// The phone's camera. QR only, so no other format is ever decoded.
  Widget _liveScanner(BuildContext context, void Function(String) onCode, void Function(bool) onUnavailable) =>
      _LiveScanner(onCode: onCode, onUnavailable: onUnavailable);
}

class _LiveScanner extends StatefulWidget {
  final void Function(String raw) onCode;
  final void Function(bool denied) onUnavailable;
  const _LiveScanner({required this.onCode, required this.onUnavailable});

  @override
  State<_LiveScanner> createState() => _LiveScannerState();
}

class _LiveScannerState extends State<_LiveScanner> {
  final _controller = MobileScannerController(
    formats: const [BarcodeFormat.qrCode],
    detectionSpeed: DetectionSpeed.noDuplicates,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MobileScanner(
        controller: _controller,
        fit: BoxFit.cover,
        onDetect: (capture) {
          for (final b in capture.barcodes) {
            final v = b.rawValue;
            if (v != null) widget.onCode(v);
          }
        },
        errorBuilder: (context, error) {
          WidgetsBinding.instance.addPostFrameCallback(
              (_) => widget.onUnavailable(error.errorCode == MobileScannerErrorCode.permissionDenied));
          return const SizedBox.shrink();
        },
      );
}

/// Four white corner brackets over the camera image (white, not the action colour:
/// the one action on this screen is the Claim button).
class _BracketPainter extends CustomPainter {
  const _BracketPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round;
    const inset = 28.0;
    const len = 28.0;
    final r = Rect.fromLTRB(inset, inset, size.width - inset, size.height - inset);
    for (final (x, dx) in [(r.left, 1.0), (r.right, -1.0)]) {
      for (final (y, dy) in [(r.top, 1.0), (r.bottom, -1.0)]) {
        canvas.drawPath(
          Path()
            ..moveTo(x, y + dy * len)
            ..lineTo(x, y)
            ..lineTo(x + dx * len, y),
          p,
        );
      }
    }
  }

  @override
  bool shouldRepaint(covariant CustomPainter old) => false;
}
