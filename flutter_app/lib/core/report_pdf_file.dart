import 'dart:io';
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import 'ai_models.dart';

/// The report PDF (and the receipt picture, extra 1) as a file for the iOS share sheet (Save to Files, AirDrop,
/// Mail). The file lives only in the temporary directory, under a fixed
/// name with no name, email or serial in it, and is deleted as soon as the
/// sheet closes or fails. Leftovers (the app was killed while the sheet was
/// open) are swept on start-up, on the next export and on sign-out. The
/// bytes are never cached or printed.
class ReportPdfFile {
  ReportPdfFile._();

  /// Where the file goes (swapped in tests).
  @visibleForTesting
  static Future<Directory> Function() tempDir = getTemporaryDirectory;

  /// Opens the share sheet (swapped in tests).
  @visibleForTesting
  static Future<ShareResult> Function(ShareParams params) shareSheet =
      (params) => SharePlus.instance.share(params);

  static final _iso = RegExp(r'^\d{4}-\d{2}-\d{2}$');
  static final _ours = RegExp(r'^Nexus-(report-[A-Za-z0-9-]*\.pdf|receipt-[0-9-]*\.png)$');

  /// `Nexus-report-<from>-to-<to>.pdf` (one day: `Nexus-report-<day>.pdf`),
  /// the same name the server gives the email attachment. ASCII only.
  static String fileName(ReportRange range) {
    if (_iso.hasMatch(range.from) && _iso.hasMatch(range.to)) {
      return range.from == range.to
          ? 'Nexus-report-${range.from}.pdf'
          : 'Nexus-report-${range.from}-to-${range.to}.pdf';
    }
    final period = RegExp(r'^[a-z0-9]{1,8}$').hasMatch(range.period) ? range.period : 'report';
    return 'Nexus-report-$period.pdf';
  }

  /// Writes [bytes] as [name], opens the share sheet and deletes the file
  /// afterwards, whether the sheet was used, cancelled or failed.
  /// [origin]: the button's rect, where the sheet points on an iPad.
  static Future<void> share(Uint8List bytes, String name,
      {Rect? origin, String mimeType = 'application/pdf'}) async {
    await sweep();
    final dir = await tempDir();
    final file = File('${dir.path}/$name');
    try {
      await file.writeAsBytes(bytes, flush: true);
      await shareSheet(ShareParams(
        files: [XFile(file.path, mimeType: mimeType, name: name)],
        sharePositionOrigin: origin,
      ));
    } finally {
      await _delete(file);
    }
  }

  /// Deletes every `Nexus-report-*.pdf` and `Nexus-receipt-*.png` left in the temporary directory.
  /// Never throws.
  static Future<void> sweep() async {
    try {
      final dir = await tempDir();
      if (!await dir.exists()) return;
      await for (final entry in dir.list(followLinks: false)) {
        final base = entry.path.split(Platform.pathSeparator).last;
        if (entry is File && _ours.hasMatch(base)) await _delete(entry);
      }
    } catch (_) {
      // No temporary directory (tests, or a platform without one).
    }
  }

  static Future<void> _delete(File file) async {
    try {
      if (await file.exists()) await file.delete();
    } catch (_) {}
  }
}
