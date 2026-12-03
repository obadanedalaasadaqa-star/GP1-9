import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';
import '../core/auth_provider.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/l10n.dart';

// ── Quick-look QR bottom sheet ───────────────────────────────────────────────

/// The "Show my code" sheet (public for the Phase 14 layout tests).
class QrSheet extends StatefulWidget {
  final String qrData;
  final String serial;
  const QrSheet({super.key, required this.qrData, required this.serial});

  @override
  State<QrSheet> createState() => QrSheetState();
}

class QrSheetState extends State<QrSheet> {
  bool _copied = false;

  void _copy() {
    Clipboard.setData(ClipboardData(text: widget.serial));
    setState(() => _copied = true);
    Future.delayed(const Duration(seconds: 2), () {
      if (mounted) setState(() => _copied = false);
    });
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AuthProvider>().user;
    String cap(String v) => v.isEmpty ? v : v[0].toUpperCase() + v.substring(1);
    final name = user == null
        ? ''
        : (user.lastName.isEmpty
            ? cap(user.firstName)
            : '${cap(user.firstName)} ${user.lastName[0].toUpperCase()}.');

    final l = context.l10n;
    // Scrolls when the content is taller than the screen (Arabic title is
    // 26 pt taller; design 7.1 #2). The route is isScrollControlled.
    return Container(
      decoration: const BoxDecoration(
        color: AppColors.lime,
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      child: SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
          24, 14, 24, 24 + MediaQuery.of(context).padding.bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Center(
            child: Container(
              width: 44, height: 5,
              decoration: BoxDecoration(
                color: AppColors.ink.withValues(alpha: 0.3),
                borderRadius: BorderRadius.circular(3))),
          ),
          const SizedBox(height: 16),
          Row(
            children: [
              NxBackButton(icon: Icons.close_rounded, tooltip: l.close,
                onTap: () => Navigator.of(context).maybePop()),
              const Spacer(),
              Text(l.qrNoPaper,
                style: NxType.label(AppColors.ink)),
            ],
          ),
          const SizedBox(height: 16),
          Text(l.qrTitle,
            style: NxType.display(40, color: AppColors.ink, height: 0.98,
              letterSpacing: -1.8)),
          const SizedBox(height: 20),

          // ── The code, printed on a slip ───────────────────────────────
          Center(
            child: Transform.rotate(
              angle: -0.035,
              child: Container(
                width: 290,
                decoration: const BoxDecoration(boxShadow: [
                  BoxShadow(color: AppColors.ink, offset: Offset(6, 8)),
                ]),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const ReceiptEdge(color: Colors.white, up: true),
                    Container(
                      color: Colors.white,
                      padding: const EdgeInsets.fromLTRB(20, 14, 20, 16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Center(
                            child: QrImageView(
                              data: widget.qrData,
                              version: QrVersions.auto,
                              size: 200,
                              backgroundColor: Colors.white,
                              eyeStyle: const QrEyeStyle(
                                eyeShape: QrEyeShape.square,
                                color: AppColors.ink),
                              dataModuleStyle: const QrDataModuleStyle(
                                dataModuleShape: QrDataModuleShape.square,
                                color: AppColors.ink),
                              errorCorrectionLevel: QrErrorCorrectLevel.H,
                            ),
                          ),
                          const SizedBox(height: 12),
                          const DashedRule(color: AppColors.ink),
                          const SizedBox(height: 10),
                          Text(l.qrMember,
                            style: NxType.label(AppColors.textMutedLight)),
                          const SizedBox(height: 2),
                          Row(
                            children: [
                              Expanded(
                                child: Text(context.asSent(name),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: NxType.display(17,
                                    color: AppColors.ink)),
                              ),
                              GestureDetector(
                                onTap: _copy,
                                child: _copied
                                    ? Text(l.copied,
                                        style: NxType.mono(12.5,
                                          color: AppColors.teal,
                                          weight: FontWeight.w500))
                                    // The serial is read out character by
                                    // character: always left to right.
                                    : Text(widget.serial,
                                        textDirection: TextDirection.ltr,
                                        style: NxType.mono(12.5,
                                          color: AppColors.ink,
                                          weight: FontWeight.w500,
                                          latin: true)),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    const ReceiptEdge(color: Colors.white),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 22),
          Center(
            child: Pressable(
              onTap: _copy,
              child: Container(
                height: 44,
                padding: const EdgeInsets.symmetric(horizontal: 18),
                decoration: BoxDecoration(
                  color: AppColors.ink,
                  borderRadius: BorderRadius.circular(22)),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 10, height: 10,
                      decoration: const BoxDecoration(
                        color: AppColors.lime, shape: BoxShape.circle)),
                    const SizedBox(width: 10),
                    Text(_copied ? l.codeCopied : l.copyMyCode,
                      style: NxType.body(14, color: Colors.white,
                        weight: FontWeight.w700)),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 24),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: _QrStep(n: '01', text: l.qrStep1)),
              const SizedBox(width: 10),
              Expanded(child: _QrStep(n: '02', text: l.qrStep2)),
              const SizedBox(width: 10),
              Expanded(child: _QrStep(n: '03', text: l.qrStep3)),
            ],
          ),
        ],
      ),
      ),
    );
  }
}

class _QrStep extends StatelessWidget {
  final String n;
  final String text;
  const _QrStep({required this.n, required this.text});

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.only(top: 8),
        decoration: const BoxDecoration(
          border: Border(top: BorderSide(color: AppColors.ink, width: 2))),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(n, style: NxType.mono(12, color: AppColors.ink)),
            const SizedBox(height: 4),
            Text(text, style: NxType.body(13, color: AppColors.ink,
              weight: FontWeight.w700, height: 1.2)),
          ],
        ),
      );
}
