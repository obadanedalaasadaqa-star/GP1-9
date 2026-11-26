import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:pdf/pdf.dart';
import 'package:provider/provider.dart';

import '../core/ai_models.dart';
import '../core/comparison_labels.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/theme_provider.dart';
import 'report_sections.dart';

/// The signature of [ReportPdf.build].
typedef ReportPdfMaker = Future<Uint8List?> Function(BuildContext context, SpendingReport report,
    {required String cacheKey, int? maxBytes, DateTime? now});

/// Where one block goes: page [page], [top] points below the body start,
/// drawn [height] points high (smaller than captured only when a block is
/// taller than a page).
@immutable
class PdfPlacement {
  final int block;
  final int page;
  final double top;
  final double height;
  const PdfPlacement(this.block, this.page, this.top, this.height);

  @override
  String toString() => 'PdfPlacement(block $block, page $page, top $top, height $height)';
}

/// The report as an A4 PDF that looks like the Report tab (Phase 14 add-on).
///
/// Each block (the range title with the AI card, then each card) is drawn
/// off-screen by the same [ReportSection] widgets, in the app's language and
/// direction, always in the light theme, at a fixed width of 539 pt with no
/// text scaling and no animation (final state, as with Reduce Motion). The
/// images go on A4 pages with a header (Nexus, the range, the day it was
/// made) and a "Page n of m" footer. A page never splits a card. The text is
/// pictures, so it can't be selected (accepted in the design spec).
class ReportPdf {
  ReportPdf._();

  static const double pageWidth = 595;
  static const double pageHeight = 842;
  // About 10 mm: safe on every printer, and leaves room for 3 pages (1
  // month) and 4 pages (12 months).
  static const double margin = 28;
  static const double contentWidth = pageWidth - 2 * margin; // 539
  static const double contentHeight = pageHeight - 2 * margin; // 786
  static const double gap = 16;
  static const double footerGap = 12;

  /// The server's cap on the decoded PDF (3 MiB). Over it at every scale,
  /// the email goes without the PDF.
  static const int maxEmailBytes = 3 * 1024 * 1024;

  /// Raster scales, sharpest first. The email steps down until the file fits.
  static const List<double> scales = [2.5, 2.0, 1.5];

  // Taller than any block can be (a 12-month card is about 560 pt).
  static const double _maxBlockHeight = 6000;

  /// Builds the PDF of [report] at 2.5x. With [maxBytes], tries the smaller
  /// scales when it is too big and returns null if none fits.
  /// [context]: below the app's Localizations and MediaQuery (the Report tab).
  static Future<Uint8List?> build(BuildContext context, SpendingReport report,
      {required String cacheKey, int? maxBytes, DateTime? now}) async {
    final tried = maxBytes == null ? scales.take(1) : scales;
    final made = now ?? DateTime.now();
    await _fontsReady();
    for (final scale in tried) {
      if (!context.mounted) return null;
      final bytes = await _buildAt(context, report, cacheKey, scale, made);
      if (maxBytes == null || bytes.length <= maxBytes) return bytes;
    }
    return null;
  }

  /// The Latin fonts come from google_fonts and load in the background; a
  /// capture is drawn at once, so a face still loading would print in the
  /// fallback font. Asks for every face the report uses and waits for them
  /// (Arabic is bundled). A face that can't load (offline on first use)
  /// doesn't stop the PDF: it prints in the fallback, as on screen.
  static Future<void> _fontsReady() async {
    for (final w in const [FontWeight.w700, FontWeight.w800]) {
      GoogleFonts.bricolageGrotesque(fontWeight: w);
    }
    for (final w in const [FontWeight.w400, FontWeight.w500, FontWeight.w600, FontWeight.w700]) {
      GoogleFonts.instrumentSans(fontWeight: w);
    }
    for (final w in const [FontWeight.w400, FontWeight.w500]) {
      GoogleFonts.dmMono(fontWeight: w);
    }
    try {
      await GoogleFonts.pendingFonts().timeout(const Duration(seconds: 10));
    } catch (_) {}
  }

  static Future<Uint8List> _buildAt(
      BuildContext context, SpendingReport report, String cacheKey, double scale, DateTime now) async {
    final kinds = reportSectionKinds(report);
    final wrap = _wrapper(context);
    final view = View.of(context);
    Widget section(ReportSectionKind k) =>
        ReportSection(report: report, kind: k, cacheKey: cacheKey, forPrint: true);

    // The title always sits with the AI card (no orphan), so they are one block.
    final blocks = <Widget>[
      Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        section(kinds[0]),
        const SizedBox(height: gap),
        section(kinds[1]),
      ]),
      for (final k in kinds.skip(2)) section(k),
    ];

    final header = await _capture(view, wrap(_PdfHeader(report: report, now: now)), scale);
    final images = <_Raster>[];
    for (final b in blocks) {
      images.add(await _capture(view, wrap(b), scale));
    }
    // The footer is the same height on every page; measure it with page 1.
    final footerHeight = (await _capture(view, wrap(const _PdfFooter(page: 1, total: 1)), scale)).height;

    final bodyHeight = contentHeight - header.height - gap - footerHeight - footerGap;
    final placements = paginate([for (final i in images) i.height], bodyHeight);
    final pages = placements.isEmpty ? 1 : placements.last.page + 1;

    final doc = PdfDocument();
    final format = const PdfPageFormat(pageWidth, pageHeight);
    final headerImage = header.toPdf(doc);
    final bodyTop = margin + header.height + gap;
    for (var p = 0; p < pages; p++) {
      final page = PdfPage(doc, pageFormat: format);
      final g = page.getGraphics();
      _draw(g, headerImage, margin, header.height);
      for (final at in placements.where((x) => x.page == p)) {
        final img = images[at.block];
        // Centred if a too-tall block was scaled down.
        final width = contentWidth * at.height / img.height;
        _draw(g, img.toPdf(doc), bodyTop + at.top, at.height,
            left: margin + (contentWidth - width) / 2, width: width);
      }
      final footer = await _capture(view, wrap(_PdfFooter(page: p + 1, total: pages)), scale);
      _draw(g, footer.toPdf(doc), pageHeight - margin - footer.height, footer.height);
    }
    return doc.save();
  }

  /// Fills pages greedily: a block that doesn't fit in what is left starts
  /// the next page; a block taller than a page is scaled down to fit it.
  /// [heights] in points; [bodyHeight]: the free height of one page.
  @visibleForTesting
  static List<PdfPlacement> paginate(List<double> heights, double bodyHeight, {double gap = gap}) {
    final out = <PdfPlacement>[];
    var page = 0;
    var y = 0.0;
    var empty = true;
    for (var i = 0; i < heights.length; i++) {
      final h = heights[i] > bodyHeight ? bodyHeight : heights[i];
      final top = empty ? 0.0 : y + gap;
      if (!empty && top + h > bodyHeight) {
        page++;
        out.add(PdfPlacement(i, page, 0, h));
        y = h;
      } else {
        out.add(PdfPlacement(i, page, top, h));
        y = top + h;
      }
      empty = false;
    }
    return out;
  }

  // Draws [img] with its top [top] points below the page top.
  static void _draw(PdfGraphics g, PdfImage img, double top, double height,
      {double left = margin, double width = contentWidth}) {
    g.drawImage(img, left, pageHeight - top - height, width, height);
  }

  /// The app's language, direction and fonts; the light theme; white ground;
  /// no text scaling and no animation.
  static Widget Function(Widget) _wrapper(BuildContext context) {
    final theme = Theme.of(context);
    final light = theme.copyWith(colorScheme: theme.colorScheme.copyWith(brightness: Brightness.light));
    final media = MediaQuery.of(context).copyWith(
      size: const Size(contentWidth, _maxBlockHeight),
      textScaler: TextScaler.noScaling,
      disableAnimations: true,
      padding: EdgeInsets.zero,
      viewPadding: EdgeInsets.zero,
      viewInsets: EdgeInsets.zero,
    );
    // The charts read ThemeProvider too.
    final lightTheme = ThemeProvider.fixed(dark: false);
    return (child) => Localizations.override(
      context: context,
      child: MediaQuery(
        data: media,
        child: ChangeNotifierProvider<ThemeProvider>.value(
          value: lightTheme,
          child: Theme(
            data: light,
            child: Material(
              color: AppColors.surfaceLight,
              // Unbounded height inside, so each block is as tall as its content.
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [child],
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// Lays out and paints [widget] in its own render tree (never on screen)
  /// and returns its pixels.
  static Future<_Raster> _capture(ui.FlutterView view, Widget widget, double scale) async {
    final boundary = RenderRepaintBoundary();
    final positioned = RenderPositionedBox(alignment: Alignment.topLeft, child: boundary);
    final renderView = RenderView(
      view: view,
      child: positioned,
      configuration: ViewConfiguration(
        logicalConstraints: const BoxConstraints(maxWidth: contentWidth, maxHeight: _maxBlockHeight),
        physicalConstraints: BoxConstraints(maxWidth: contentWidth * scale, maxHeight: _maxBlockHeight * scale),
        devicePixelRatio: scale,
      ),
    );
    final pipeline = PipelineOwner()..rootNode = renderView;
    renderView.prepareInitialFrame();
    final focus = FocusManager();
    final owner = BuildOwner(focusManager: focus);
    final root = RenderObjectToWidgetAdapter<RenderBox>(container: boundary, child: widget)
        .attachToRenderTree(owner);
    try {
      owner.buildScope(root);
      owner.finalizeTree();
      pipeline.flushLayout();
      pipeline.flushCompositingBits();
      pipeline.flushPaint();
      final image = await boundary.toImage(pixelRatio: scale);
      try {
        final data = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
        return _Raster.fromRgba(data!.buffer.asUint8List(), image.width, image.height, boundary.size.height);
      } finally {
        image.dispose();
      }
    } finally {
      // Unmount after the app's next frame, so every State is disposed and
      // every paragraph stops listening for font changes. Not now: a font
      // that finished loading meanwhile (google_fonts) leaves a relayout on
      // each paragraph that runs at the start of that frame, and a paragraph
      // must not be detached before it has.
      SchedulerBinding.instance.addPostFrameCallback((_) {
        RenderObjectToWidgetAdapter<RenderBox>(container: boundary).attachToRenderTree(owner, root);
        owner.buildScope(root);
        owner.finalizeTree();
        pipeline.rootNode = null;
        boundary.dispose();
        positioned.dispose();
        renderView.dispose();
        pipeline.dispose();
        focus.dispose();
      });
      SchedulerBinding.instance.ensureVisualUpdate();
    }
  }
}

/// One captured block: RGB pixels on white (no alpha) and its height in
/// points.
class _Raster {
  final Uint8List rgb;
  final int width;
  final int pixelHeight;
  final double height;
  _Raster(this.rgb, this.width, this.pixelHeight, this.height);

  factory _Raster.fromRgba(Uint8List rgba, int width, int pixelHeight, double height) {
    // rawRgba is premultiplied: on white, each channel is c + (255 - alpha).
    // Only the last, partly covered pixel column (539 x 2.5 = 1347.5) is not
    // opaque.
    final rgb = Uint8List(width * pixelHeight * 3);
    for (var i = 0, j = 0; j < rgb.length; i += 4, j += 3) {
      final white = 255 - rgba[i + 3];
      rgb[j] = rgba[i] + white;
      rgb[j + 1] = rgba[i + 1] + white;
      rgb[j + 2] = rgba[i + 2] + white;
    }
    return _Raster(rgb, width, pixelHeight, height);
  }

  PdfImage? _pdf;
  PdfImage toPdf(PdfDocument doc) =>
      _pdf ??= PdfImage(doc, image: rgb, width: width, height: pixelHeight, alpha: false);
}

/// Every page: Nexus at the start, the range and the day it was made at the
/// end, then a dashed ink rule.
class _PdfHeader extends StatelessWidget {
  final SpendingReport report;
  final DateTime now;
  const _PdfHeader({required this.report, required this.now});

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    return Column(mainAxisSize: MainAxisSize.min, children: [
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Directionality(
          textDirection: TextDirection.ltr,
          child: Text('Nexus', style: NxType.wordmark(32, AppColors.cobalt)),
        ),
        const Spacer(),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text(reportRangeLabel(report.range, l),
            style: NxType.body(12, weight: FontWeight.w600, color: AppColors.ink)),
          Text(l.pdfMadeOn(context.fmt.dayMonthYear(now)),
            style: NxType.mono(12, color: AppColors.textMutedLight)),
        ]),
      ]),
      const SizedBox(height: 8),
      const DashedRule(color: AppColors.ink),
    ]);
  }
}

/// Every page: a dashed hairline, then "Page n of m" in the middle.
class _PdfFooter extends StatelessWidget {
  final int page;
  final int total;
  const _PdfFooter({required this.page, required this.total});

  @override
  Widget build(BuildContext context) => Column(mainAxisSize: MainAxisSize.min, children: [
    const DashedRule(color: AppColors.borderLight),
    const SizedBox(height: 8),
    Center(child: Text(context.l10n.pdfPageOf(page, total),
      style: NxType.mono(12, color: AppColors.textMutedLight))),
  ]);
}
