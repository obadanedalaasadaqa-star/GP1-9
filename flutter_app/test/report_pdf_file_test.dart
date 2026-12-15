// Phase 14 add-on, security note 15: the report PDF file lives only in the
// temporary directory, is deleted after the share sheet (used, cancelled or
// failed), and leftovers are swept.
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexus_app/core/ai_models.dart';
import 'package:nexus_app/core/report_pdf_file.dart';
import 'package:share_plus/share_plus.dart';

ReportRange range(String from, String to, {String period = '1m'}) =>
    ReportRange(period: period, from: from, to: to, label: 'x', days: 1);

void main() {
  late Directory dir;
  final shared = <ShareParams>[];
  final seenOnDisk = <bool>[];

  setUp(() async {
    dir = await Directory.systemTemp.createTemp('nexus_pdf_test');
    ReportPdfFile.tempDir = () async => dir;
    shared.clear();
    seenOnDisk.clear();
    ReportPdfFile.shareSheet = (params) async {
      shared.add(params);
      seenOnDisk.add(File(params.files!.single.path).existsSync());
      return const ShareResult('', ShareResultStatus.success);
    };
  });
  tearDown(() async {
    if (await dir.exists()) await dir.delete(recursive: true);
  });

  test('file name: dated, one day, else the period; ASCII only', () {
    expect(ReportPdfFile.fileName(range('2026-11-01', '2026-11-26')), 'Nexus-report-2026-11-01-to-2026-11-26.pdf');
    expect(ReportPdfFile.fileName(range('2026-11-26', '2026-11-26')), 'Nexus-report-2026-11-26.pdf');
    expect(ReportPdfFile.fileName(range('', '', period: 'custom')), 'Nexus-report-custom.pdf');
    expect(ReportPdfFile.fileName(range('../x', 'y', period: '../../evil')), 'Nexus-report-report.pdf');
  });

  test('share: written to the temp dir, shown as a PDF, deleted after', () async {
    final bytes = Uint8List.fromList('%PDF-1.4\n%%EOF\n'.codeUnits);
    await ReportPdfFile.share(bytes, 'Nexus-report-2026-11-26.pdf');
    expect(shared, hasLength(1));
    final file = shared.single.files!.single;
    expect(file.path, '${dir.path}/Nexus-report-2026-11-26.pdf');
    expect(file.mimeType, 'application/pdf');
    expect(seenOnDisk, [true]);
    expect(File(file.path).existsSync(), isFalse);
    expect(dir.listSync(), isEmpty);
  });

  test('share sheet cancelled or throwing: the file is still deleted', () async {
    ReportPdfFile.shareSheet = (params) async {
      seenOnDisk.add(File(params.files!.single.path).existsSync());
      throw StateError('sheet failed');
    };
    final bytes = Uint8List.fromList('%PDF-1.4\n%%EOF\n'.codeUnits);
    await expectLater(ReportPdfFile.share(bytes, 'Nexus-report-1m.pdf'), throwsStateError);
    expect(seenOnDisk, [true]);
    expect(dir.listSync(), isEmpty);

    ReportPdfFile.shareSheet = (params) async => const ShareResult('', ShareResultStatus.dismissed);
    await ReportPdfFile.share(bytes, 'Nexus-report-1m.pdf');
    expect(dir.listSync(), isEmpty);
  });

  test('sweep: deletes leftover Nexus-report-*.pdf only', () async {
    File('${dir.path}/Nexus-report-2026-10-01-to-2026-10-31.pdf').writeAsStringSync('old');
    File('${dir.path}/Nexus-report-1m.pdf').writeAsStringSync('old');
    File('${dir.path}/other.pdf').writeAsStringSync('keep');
    File('${dir.path}/Nexus-report-notes.txt').writeAsStringSync('keep');
    await ReportPdfFile.sweep();
    final left = dir.listSync().map((e) => e.path.split('/').last).toList()..sort();
    expect(left, ['Nexus-report-notes.txt', 'other.pdf']);
  });

  test('the next export sweeps first', () async {
    File('${dir.path}/Nexus-report-2026-01-01.pdf').writeAsStringSync('old');
    await ReportPdfFile.share(Uint8List.fromList('%PDF-1.4\n%%EOF\n'.codeUnits), 'Nexus-report-1m.pdf');
    expect(dir.listSync(), isEmpty);
  });

  test('sweep never throws without a temp dir', () async {
    ReportPdfFile.tempDir = () async => throw const FileSystemException('none');
    await ReportPdfFile.sweep();
  });

  test('a receipt picture: shared as a PNG, deleted after share, cancel and failure; sweep removes a leftover and keeps neighbours (S127)', () async {
    final png = Uint8List.fromList([0x89, 0x50, 0x4E, 0x47]);
    await ReportPdfFile.share(png, 'Nexus-receipt-2026-12-14.png', mimeType: 'image/png');
    expect(shared.single.files!.single.mimeType, 'image/png');
    expect(seenOnDisk, [true]);
    expect(dir.listSync(), isEmpty);

    ReportPdfFile.shareSheet = (params) async => throw StateError('sheet failed');
    await expectLater(ReportPdfFile.share(png, 'Nexus-receipt-2026-12-14.png', mimeType: 'image/png'), throwsStateError);
    expect(dir.listSync(), isEmpty);
    ReportPdfFile.shareSheet = (params) async => const ShareResult('', ShareResultStatus.dismissed);
    await ReportPdfFile.share(png, 'Nexus-receipt-2026-12-14.png', mimeType: 'image/png');
    expect(dir.listSync(), isEmpty);

    File('${dir.path}/Nexus-receipt-2026-01-01.png').writeAsStringSync('old');
    File('${dir.path}/Nexus-receipt-x.png.bak').writeAsStringSync('keep');
    File('${dir.path}/Nexus-receipt-Tea.png').writeAsStringSync('keep'); // a name with letters is never ours
    await ReportPdfFile.sweep();
    final left = dir.listSync().map((e) => e.path.split('/').last).toList()..sort();
    expect(left, ['Nexus-receipt-Tea.png', 'Nexus-receipt-x.png.bak']);
  });
}
