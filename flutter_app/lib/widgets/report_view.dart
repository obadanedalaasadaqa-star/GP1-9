import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../core/ai_models.dart';
import '../core/api_client.dart';
import '../core/auth_provider.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/l10n.dart';
import '../core/report_pdf_file.dart';
import '../core/token_store.dart';
import '../screens/verify_email_screen.dart';
import 'offline_banner.dart';
import 'report_pdf.dart';
import 'report_sections.dart';

/// The Report tab: a spending report for 1, 3, 6 or 12 months or chosen
/// dates. Every number comes from the server and is printed with formatJd;
/// the AI only adds the summary. The charts and the counting total are drawn
/// from the same JSON and animate once per period (reduce motion: at once).
/// Can be emailed to the verified address (with the PDF attached) and
/// downloaded as a PDF through the share sheet.
class ReportView extends StatefulWidget {
  const ReportView({super.key});

  static const maxDays = 731;

  /// Makes the report PDF (swapped in widget tests, where nothing can be
  /// rasterised).
  @visibleForTesting
  static ReportPdfMaker makePdf = ReportPdf.build;

  @override
  State<ReportView> createState() => _ReportViewState();
}

class _ReportViewState extends State<ReportView> with AutomaticKeepAliveClientMixin {
  ReportRequest _request = const ReportRequest(ReportPeriod.oneMonth);
  SpendingReport? _report;
  bool _loading = true;
  String? _error;
  bool _offline = false;
  DateTime? _savedAt;
  // The one job running: making the PDF to share, or emailing (the PDF is
  // made first). Both buttons are off while either runs.
  _Job? _job;
  int _requestId = 0;
  final _downloadKey = GlobalKey();

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final id = ++_requestId;
    setState(() {
      _loading = _report == null;
      _error = null;
    });
    try {
      final result = await ApiClient.loadReport(_request);
      if (!mounted || id != _requestId) return;
      setState(() {
        _report = result.report;
        _offline = result.offline;
        _savedAt = result.savedAt;
        _loading = false;
      });
    } catch (e) {
      if (!mounted || id != _requestId) return;
      setState(() {
        _report = null;
        _loading = false;
        _error = e.toString();
      });
    }
  }

  Future<void> _choose(ReportPeriod period) async {
    if (period == ReportPeriod.custom) {
      final now = DateTime.now();
      final today = DateTime(now.year, now.month, now.day);
      final picked = await showDateRangePicker(
        context: context,
        firstDate: DateTime(2020, 1, 1),
        lastDate: today,
        helpText: context.l10n.chooseReportDates,
        initialDateRange: _request.period == ReportPeriod.custom && _request.from != null
            ? DateTimeRange(start: _request.from!, end: _request.to!)
            : DateTimeRange(start: DateTime(today.year, today.month, 1), end: today),
      );
      if (picked == null || !mounted) return;
      final days = DateTime.utc(picked.end.year, picked.end.month, picked.end.day)
              .difference(DateTime.utc(picked.start.year, picked.start.month, picked.start.day))
              .inDays + 1;
      if (days > ReportView.maxDays) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(context.l10n.reportMaxTwoYears)));
        return;
      }
      setState(() => _request = ReportRequest(ReportPeriod.custom, from: picked.start, to: picked.end));
    } else {
      setState(() => _request = ReportRequest(period));
    }
    _report = null; // another period: never show the old numbers under it
    await _load();
  }

  Future<void> _email() async {
    final report = _report;
    final request = _request;
    setState(() => _job = _Job.email);
    final messenger = ScaffoldMessenger.of(context);
    // The app's own "sent" text (Q-S1): the server's message is not shown.
    final email = context.ltr(context.read<AuthProvider>().user?.email ?? '');
    final l = context.l10n;
    // Read before the PDF is made: if the session changes meanwhile, the
    // email is not sent (another account's address must never get it).
    final generation = TokenStore.generation;
    try {
      // The PDF of the report on screen; no new AI call. If it can't be made
      // (or is over the server's cap), the email still goes, without it.
      String? pdf;
      if (report != null) {
        try {
          final bytes = await ReportView.makePdf(context, report,
              cacheKey: request.cacheKey, maxBytes: ReportPdf.maxEmailBytes);
          if (bytes != null) pdf = base64Encode(bytes);
        } catch (_) {}
      }
      if (!mounted) return;
      bool sent;
      try {
        sent = await ApiClient.emailReport(request, pdf: pdf, sessionGeneration: generation);
      } on ApiException catch (e) {
        // The server refused the PDF (400 unreadable, 413 too large): the
        // report still goes, once, without it. The same session guard holds.
        if (pdf == null || (e.statusCode != 400 && e.statusCode != 413)) rethrow;
        pdf = null;
        sent = await ApiClient.emailReport(request, sessionGeneration: generation);
      }
      if (!sent) return;
      messenger.showSnackBar(SnackBar(content: Text(pdf != null ? l.reportSentTo(email) : l.reportSentNoPdf(email))));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.toString())));
    } finally {
      if (mounted) setState(() => _job = null);
    }
  }

  Future<void> _downloadPdf() async {
    final report = _report;
    if (report == null) return;
    setState(() => _job = _Job.pdf);
    final messenger = ScaffoldMessenger.of(context);
    final failed = context.l10n.reportPdfFailed;
    final box = _downloadKey.currentContext?.findRenderObject() as RenderBox?;
    final origin = box == null ? null : box.localToGlobal(Offset.zero) & box.size;
    try {
      final bytes = await ReportView.makePdf(context, report, cacheKey: _request.cacheKey);
      if (bytes == null || !mounted) return;
      // A cancelled sheet is not an error: no message.
      await ReportPdfFile.share(bytes, ReportPdfFile.fileName(report.range), origin: origin);
    } catch (_) {
      messenger.showSnackBar(SnackBar(content: Text(failed)));
    } finally {
      if (mounted) setState(() => _job = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final c = ReportColors(Nx.of(context).dark);
    final report = _report;

    return RefreshIndicator(
      color: AppColors.ink,
      backgroundColor: AppColors.lime,
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsetsDirectional.fromSTEB(20, 16, 20, 40),
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final p in ReportPeriod.values)
                ChoiceChip(
                  label: Text(p.chipLabel(context.l10n)),
                  selected: _request.period == p,
                  onSelected: (_) => _choose(p),
                  selectedColor: c.dark ? AppColors.lime : AppColors.ink,
                  backgroundColor: c.surface,
                  side: BorderSide(
                    color: _request.period == p
                        ? (c.dark ? AppColors.lime : AppColors.ink) : c.border,
                    width: 2),
                  shape: const StadiumBorder(),
                  labelStyle: NxType.body(13.5, weight: FontWeight.w700,
                    color: _request.period == p
                        ? (c.dark ? AppColors.ink : Colors.white) : c.primary),
                  showCheckmark: false,
                ),
            ],
          ),
          const SizedBox(height: 16),
          if (_loading)
            Padding(
              padding: const EdgeInsets.only(top: 40),
              child: Center(child: SizedBox(width: 22, height: 22,
                child: CircularProgressIndicator(strokeWidth: 2.5, color: c.primary))),
            )
          else if (report == null)
            _errorBox(c)
          else
            ..._content(report, c),
        ],
      ),
    );
  }

  Widget _errorBox(ReportColors c) => Padding(
    padding: const EdgeInsets.only(top: 24),
    child: Column(children: [
      Text(context.l10n.reportLoadFailed, style: NxType.body(14, weight: FontWeight.w400, color: c.primary)),
      if (_error != null) ...[
        const SizedBox(height: 6),
        Text(context.asSent(_error!), textAlign: TextAlign.center, style: NxType.body(12.5, weight: FontWeight.w400, color: c.dark ? c.muted : AppColors.ink)),
      ],
      const SizedBox(height: 8),
      TextButton(
        onPressed: _load,
        style: TextButton.styleFrom(foregroundColor: c.primary),
        child: Text(context.l10n.tryAgain),
      ),
    ]),
  );

  List<Widget> _content(SpendingReport r, ReportColors c) {
    final user = context.watch<AuthProvider>().user;
    final l = context.l10n;
    final nx = Nx.of(context);
    final verified = user?.emailVerified ?? false;
    final busy = _job != null;

    return [
      if (_offline) ...[
        OfflineBanner(savedAt: _savedAt, what: 'report'),
        const SizedBox(height: 12),
      ],
      // 1-7: range, AI summary, then the number cards (report_sections.dart)
      for (final (i, kind) in reportSectionKinds(r).indexed) ...[
        if (i > 0) const SizedBox(height: 16),
        ReportSection(report: r, kind: kind, cacheKey: _request.cacheKey),
      ],
      const SizedBox(height: 22),

      // 8. Email (the one filled button), then Download PDF (outlined). The
      // PDF uses the report on screen, so it works offline too.
      SizedBox(
        width: double.infinity,
        child: ElevatedButton.icon(
          onPressed: _offline || busy
              ? null
              : verified ? _email : () => VerifyEmailScreen.open(context),
          icon: _job == _Job.email
              ? SizedBox(width: 16, height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2, color: nx.onButton))
              : const Icon(Icons.mail_outline_rounded),
          label: Text(verified ? l.emailMeReport : l.verifyToGetReports),
          style: NxButtonStyle.solid(nx),
        ),
      ),
      const SizedBox(height: 10),
      SizedBox(
        key: _downloadKey,
        width: double.infinity,
        child: OutlinedButton.icon(
          onPressed: busy ? null : _downloadPdf,
          icon: _job == _Job.pdf
              ? SizedBox(width: 16, height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2, color: nx.text))
              : const Icon(Icons.download_rounded, size: 20),
          label: Text(_job == _Job.pdf ? l.makingReportPdf : l.downloadReportPdf),
          style: NxButtonStyle.outline(nx),
        ),
      ),
    ];
  }
}

enum _Job { pdf, email }
