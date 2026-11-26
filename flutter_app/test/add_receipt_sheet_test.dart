// Phase 13: the "Add a receipt" sheet, the scan states and the entry points
// (plan 6.3 F12-F14, F15 scan part, F23).
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/design.dart';
import 'package:nexus_app/core/receipt_photo.dart';
import 'package:nexus_app/core/user_model.dart';
import 'package:nexus_app/screens/archive_screen.dart';
import 'package:nexus_app/screens/dashboard_screen.dart';
import 'package:nexus_app/screens/own_receipt_form_screen.dart';
import 'package:nexus_app/screens/verify_email_screen.dart';
import 'package:nexus_app/widgets/add_receipt_sheet.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as harness show pumpScreen, run;
import 'arabic_screens_test.dart' show handler, fakeServer;
import 'support/auth_fixtures.dart';
import 'support/l10n_harness.dart' show enStrings, arStrings;

final photo = Uint8List.fromList([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 0xff, 0xd9]);

/// The picker seam: answers [next] and counts the calls.
class FakePicker extends ReceiptPhotoPicker {
  PhotoResult next = PhotoPicked(photo);
  final calls = <PhotoSource>[];
  @override
  Future<PhotoResult> pick(PhotoSource source) async {
    calls.add(source);
    return next;
  }
}

class ThrowingPicker extends ReceiptPhotoPicker {
  @override
  Future<PhotoResult> pick(PhotoSource source) async => throw PlatformException(code: 'no_available_camera');
}

late FakePicker picker;
int scans = 0;

/// The scan route's answer for the next scans.
late Future<http.Response> Function() scanReply;

Future<http.Response> server(http.Request req) async {
  if (req.url.path.endsWith('/ai/receipt-scan')) {
    scans++;
    return scanReply();
  }
  return fakeServer(req);
}

http.Response json(Object body, int status) => http.Response.bytes(utf8.encode(jsonEncode(body)), status,
    headers: {'content-type': 'application/json; charset=utf-8'});

final okDraft = {
  'draft': {
    'kind': 'items', 'storeName': 'Carrefour', 'category': 'Supermarket', 'date': null,
    'items': [{'name': 'Milk', 'qty': 2, 'unitPrice': 1.25}], 'totalAmount': 2.5, 'modelTotal': 2.5,
    'warnings': ['no_date'],
  },
  'scansLeft': 4,
};

Future<void> act(Future<void> Function() body) => harness.run(body);
Finder key(String k) => find.byKey(ValueKey(k));

Future<void> tap(WidgetTester tester, String k, {bool settle = true}) => act(() async {
      await tester.tap(key(k));
      if (settle) {
        await tester.pumpAndSettle();
      } else {
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 50));
      }
    });

/// A page with one button that opens the sheet.
Future<void> openSheet(WidgetTester tester,
    {String lang = 'en', bool offline = false, bool verified = true, Size size = const Size(440, 956),
     double scale = 1}) async {
  AuthProvider? auth;
  if (!verified) {
    auth = AuthProvider();
    for (var i = 0; i < 20 && auth.loading; i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    auth.updateUser(User.fromJson(userJson(verified: false)));
  }
  await harness.pumpScreen(tester, lang: lang, size: size, scale: scale, auth: auth,
      Builder(builder: (ctx) => Scaffold(body: Center(child: ElevatedButton(
        key: const ValueKey('open'),
        onPressed: () => AddReceiptSheet.open(ctx, offline: offline),
        child: const SizedBox(),
      )))));
  handler = server;
  await tap(tester, 'open');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() {
    SharedPreferences.setMockInitialValues({'nexus_token': 't', kScanNoticeSeenKey: true});
    picker = FakePicker();
    ReceiptPhotoPicker.instance = picker;
    scans = 0;
    scanReply = () async => json(okDraft, 200);
  });

  testWidgets('F12 the three options; Type it in opens an empty form', (tester) async {
    await openSheet(tester);
    for (final k in ['add-receipt-type', 'add-receipt-camera', 'add-receipt-library']) {
      expect(key(k), findsOneWidget);
    }
    expect(find.text(enStrings.addReceiptFooter), findsOneWidget);
    await tap(tester, 'add-receipt-type');
    expect(find.byType(OwnReceiptFormScreen), findsOneWidget);
    expect(find.text(enStrings.addReceiptTitle), findsOneWidget);
  });

  testWidgets('F12 offline: the banner and all three options disabled', (tester) async {
    await openSheet(tester, offline: true);
    expect(find.text(enStrings.addReceiptOffline), findsOneWidget);
    await tap(tester, 'add-receipt-type');
    await tap(tester, 'add-receipt-camera');
    expect(find.byType(OwnReceiptFormScreen), findsNothing);
    expect(picker.calls, isEmpty);
  });

  testWidgets('F12 Home and Archive open the sheet', (tester) async {
    await harness.pumpScreen(tester, const DashboardScreen(), lang: 'en', size: const Size(440, 2000));
    handler = server;
    await act(() async {
      await tester.ensureVisible(key('add-receipt'));
      await tester.tap(key('add-receipt'));
      await tester.pumpAndSettle();
    });
    expect(key('add-receipt-camera'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await harness.pumpScreen(tester, const ArchiveScreen(), lang: 'en');
    expect(find.byTooltip(enStrings.addReceipt), findsOneWidget);
    await tap(tester, 'add-receipt');
    expect(key('add-receipt-library'), findsOneWidget);
  });

  testWidgets('F12c the Archive empty state has the new hint and a pill', (tester) async {
    await harness.pumpScreen(tester, const ArchiveScreen(), lang: 'en');
    handler = (req) async => req.url.path.endsWith('/user/receipts') ? json([], 200) : fakeServer(req);
    await act(() async {
      await tester.tap(find.byTooltip(enStrings.refresh));
      await tester.pumpAndSettle();
    });
    expect(find.text(enStrings.noReceiptsInPeriodHint), findsOneWidget);
    expect(enStrings.noReceiptsInPeriodHint, 'Try another period, or add a receipt for spending outside Nexus stores.');
    await tap(tester, 'archive-empty-add');
    expect(key('add-receipt-type'), findsOneWidget);
  });

  testWidgets('F12b unverified: scan subtitles ask to verify; a tap opens the verify screen', (tester) async {
    await openSheet(tester, verified: false);
    expect(find.text(enStrings.addScanNeedsVerify), findsNWidgets(2));
    await tap(tester, 'add-receipt-camera');
    expect(find.byType(VerifyEmailScreen), findsOneWidget);
    expect(picker.calls, isEmpty);
  });

  testWidgets('F13 scan: reading, then the form in scan review, pre-filled', (tester) async {
    await openSheet(tester);
    await tap(tester, 'add-receipt-camera');
    expect(picker.calls, [PhotoSource.camera]);
    expect(find.byType(OwnReceiptFormScreen), findsOneWidget);
    expect(find.text(enStrings.ownTitleScan), findsOneWidget);
    expect(find.text('Carrefour'), findsOneWidget);
    expect(find.text('4 scans left today'), findsOneWidget);
    // F15: no points in the scan flow either.
    expect(find.textContaining('pts'), findsNothing);
    expect(find.byType(NxStamp), findsNothing);
  });

  testWidgets('F13 Cancel goes back and ignores the late answer; still reading after 15 s', (tester) async {
    scanReply = () => Future<http.Response>.delayed(const Duration(seconds: 20), () => json(okDraft, 200));
    await openSheet(tester);
    await act(() async {
      await tester.tap(key('add-receipt-camera'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text(enStrings.scanReading), findsOneWidget);
      expect(find.text(enStrings.scanReadingSub), findsOneWidget);
      await tester.pump(const Duration(seconds: 15));
      expect(find.text(enStrings.scanStillReading), findsOneWidget);
      await tester.tap(key('scan-cancel'));
      await tester.pump();
      expect(key('add-receipt-camera'), findsOneWidget);
      await tester.pump(const Duration(seconds: 6)); // the late answer arrives
      await tester.pump(const Duration(milliseconds: 500));
    });
    expect(find.byType(OwnReceiptFormScreen), findsNothing);
    expect(key('add-receipt-camera'), findsOneWidget);
  });

  test('F13b the default picker deletes the temporary file after reading it', () async {
    final dir = await Directory.systemTemp.createTemp('nexus_scan_test');
    final file = File('${dir.path}/photo.jpg')..writeAsBytesSync(photo);
    final seam = ReceiptPhotoPicker((source) async => XFile(file.path));
    final result = await seam.pick(PhotoSource.library);
    expect((result as PhotoPicked).bytes, photo);
    expect(file.existsSync(), isFalse);
    expect(await ReceiptPhotoPicker((_) async => null).pick(PhotoSource.camera), isA<PhotoCancelled>());
    expect(await ReceiptPhotoPicker((_) async => throw PlatformException(code: 'camera_access_denied'))
        .pick(PhotoSource.camera), isA<PhotoDenied>());
    await dir.delete(recursive: true);
  });

  testWidgets('F13c the first scan shows "Before you scan" once; Type it in leaves the flag unset', (tester) async {
    SharedPreferences.setMockInitialValues({'nexus_token': 't'});
    await openSheet(tester);
    await tap(tester, 'add-receipt-library');
    expect(key('scan-privacy'), findsOneWidget);
    expect(tester.widget<Text>(find.descendant(of: key('scan-privacy-continue'), matching: find.byType(Text))).data,
        enStrings.addLibraryTitle);
    expect(picker.calls, isEmpty);
    await tap(tester, 'scan-type-instead');
    expect(find.byType(OwnReceiptFormScreen), findsOneWidget);
    expect((await SharedPreferences.getInstance()).getBool(kScanNoticeSeenKey), isNull);

    await tester.pumpWidget(const SizedBox());
    await openSheet(tester);
    await tap(tester, 'add-receipt-camera');
    expect(tester.widget<Text>(find.descendant(of: key('scan-privacy-continue'), matching: find.byType(Text))).data,
        enStrings.addCameraTitle);
    await tap(tester, 'scan-privacy-continue');
    expect((await SharedPreferences.getInstance()).getBool(kScanNoticeSeenKey), isTrue);
    expect(picker.calls, [PhotoSource.camera]);

    await tester.pumpWidget(const SizedBox());
    picker.calls.clear();
    await openSheet(tester);
    await tap(tester, 'add-receipt-camera');
    expect(key('scan-privacy'), findsNothing);
    expect(picker.calls, [PhotoSource.camera]);
  });

  testWidgets('F13c an unverified user never sees the notice', (tester) async {
    SharedPreferences.setMockInitialValues({'nexus_token': 't'});
    await openSheet(tester, verified: false);
    await tap(tester, 'add-receipt-camera');
    expect(key('scan-privacy'), findsNothing);
  });

  group('F14 one case per error row', () {
    // (reply, title, banner text, coral?, solid key)
    final rows = <String, (http.Response Function(), String, String, bool, String)>{
      'not_receipt': (() => json({'error': 'No receipt here.', 'code': 'not_receipt'}, 422),
          enStrings.scanTitleNotReceipt, 'No receipt here.', false, 'scan-another-photo'),
      'ai_failed': (() => json({'error': 'Failed.', 'code': 'ai_failed'}, 502),
          enStrings.scanTitleFailed, 'Failed.', true, 'scan-retry'),
      'ai_busy': (() => json({'error': 'Busy.', 'code': 'ai_busy'}, 503), enStrings.scanTitleBusy, 'Busy.', false, 'scan-retry'),
      'busy': (() => json({'error': 'Busy.', 'code': 'busy'}, 503), enStrings.scanTitleBusy, 'Busy.', false, 'scan-retry'),
      'ai_off': (() => json({'error': 'Off.', 'code': 'ai_off'}, 503), enStrings.scanTitleOff, 'Off.', false, 'scan-type-instead'),
      'cap': (() => json({'error': "You've used today's 20 receipt scans. You can still type it in.", 'code': 'cap'}, 429),
          enStrings.scanTitleCap, "You've used today's 20 receipt scans. You can still type it in.", false, 'scan-type-instead'),
      'rate': (() => json({'error': 'Rate.', 'code': 'rate'}, 429), enStrings.scanTitleRate, 'Rate.', false, 'scan-type-instead'),
      'in_flight': (() => json({'error': 'Running.', 'code': 'in_flight'}, 429),
          enStrings.scanTitleInFlight, 'Running.', false, 'scan-retry'),
      'unverified': (() => json({'error': 'Verify.', 'code': 'unverified'}, 403),
          enStrings.scanTitleUnverified, 'Verify.', false, 'scan-verify'),
      '413': (() => json({'error': 'Request body is too large.'}, 413),
          enStrings.scanTitleTooLarge, enStrings.scanErrTooLarge, false, 'scan-another-photo'),
      'bad_format': (() => json({'error': 'Format.', 'code': 'bad_format'}, 415),
          enStrings.scanTitleFormat, 'Format.', false, 'scan-another-photo'),
      '415 gzip': (() => json({'error': 'Unsupported request body.'}, 415),
          enStrings.scanTitleFormat, enStrings.scanErrFormat, false, 'scan-another-photo'),
      'unknown': (() => json({'error': 'xyz', 'code': 'xyz'}, 500),
          enStrings.scanTitleFailed, enStrings.scanErrFallback, true, 'scan-retry'),
    };
    for (final MapEntry(key: name, value: r) in rows.entries) {
      testWidgets(name, (tester) async {
        scanReply = () async => r.$1();
        await openSheet(tester);
        await tap(tester, 'add-receipt-camera');
        expect(find.text(r.$2), findsOneWidget);
        expect(find.text(r.$3), findsOneWidget);
        expect(find.byKey(ValueKey(r.$4 ? 'error-banner' : 'notice-banner')), findsOneWidget);
        expect(key(r.$5), findsOneWidget);
        expect(find.descendant(of: find.byType(AddReceiptSheet), matching: find.byType(ElevatedButton)),
            findsOneWidget); // at most one solid button
      });
    }

    testWidgets('no connection and a timeout, under "No connection"', (tester) async {
      scanReply = () async => throw Exception('socket');
      await openSheet(tester);
      await tap(tester, 'add-receipt-camera');
      expect(find.text(enStrings.scanTitleOffline), findsOneWidget);
      expect(find.text(enStrings.apiUnreachable), findsOneWidget);
      // Try again resends the same bytes; this time it never answers.
      scanReply = () => Completer<http.Response>().future;
      await act(() async {
        await tester.tap(key('scan-retry'));
        await tester.pump();
        await tester.pump(const Duration(seconds: 41));
        await tester.pump(const Duration(milliseconds: 100));
      });
      expect(find.text(enStrings.scanTitleOffline), findsOneWidget);
      expect(find.text(enStrings.apiWaking), findsOneWidget);
      expect(scans, 2);
    });

    testWidgets('camera and photos denied', (tester) async {
      picker.next = const PhotoDenied();
      await openSheet(tester);
      await tap(tester, 'add-receipt-camera');
      expect(find.text(enStrings.scanTitleCamera), findsOneWidget);
      expect(find.text(enStrings.scanErrCamera), findsOneWidget);
      expect(key('scan-type-instead'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      await openSheet(tester);
      await tap(tester, 'add-receipt-library');
      expect(find.text(enStrings.scanTitlePhotos), findsOneWidget);
      expect(scans, 0);
    });

    testWidgets('another picker failure shows the generic row', (tester) async {
      ReceiptPhotoPicker.instance = ThrowingPicker();
      await openSheet(tester);
      await tap(tester, 'add-receipt-camera');
      expect(find.text(enStrings.scanTitleFailed), findsOneWidget);
      expect(find.text(enStrings.scanErrFallback), findsOneWidget);
      expect(scans, 0);
    });

    testWidgets('a cancelled picker stays on the options', (tester) async {
      picker.next = const PhotoCancelled();
      await openSheet(tester);
      await tap(tester, 'add-receipt-camera');
      expect(key('add-receipt-type'), findsOneWidget);
      expect(scans, 0);
    });
  });

  testWidgets('F23 Arabic: the server text, a 413 and camera denied', (tester) async {
    const arError = 'تعذّرت قراءة إيصال في هذه الصورة. يمكنك تجربة صورة أخرى أو إدخال الإيصال يدويًا.';
    scanReply = () async => json({'error': arError, 'code': 'not_receipt'}, 422);
    await openSheet(tester, lang: 'ar');
    await tap(tester, 'add-receipt-camera');
    expect(find.text(arStrings.scanTitleNotReceipt), findsOneWidget);
    expect(find.textContaining(arError), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    scanReply = () async => json({'error': 'نص الطلب كبير جدًا.'}, 413);
    await openSheet(tester, lang: 'ar');
    await tap(tester, 'add-receipt-camera');
    expect(find.textContaining(arStrings.scanErrTooLarge), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    picker.next = const PhotoDenied();
    await openSheet(tester, lang: 'ar');
    await tap(tester, 'add-receipt-camera');
    expect(find.text(arStrings.scanTitleCamera), findsOneWidget);
    expect(find.textContaining('الإعدادات › Nexus'), findsOneWidget);
  });

  // F21 (chooser part): 320×640 at text scale 1.3, Arabic: it scrolls, no overflow.
  for (final (name, offline, verified) in [('normal', false, true), ('unverified', false, false), ('offline', true, true)]) {
    testWidgets('F21 the chooser ($name) fits 320×640 @1.3 in Arabic', (tester) async {
      await openSheet(tester, lang: 'ar', offline: offline, verified: verified,
          size: const Size(320, 640), scale: 1.3);
      expect(tester.takeException(), isNull);
      expect(find.descendant(of: find.byType(AddReceiptSheet), matching: find.byType(SingleChildScrollView)),
          findsOneWidget);
    });
  }

  testWidgets('F21 "Before you scan" and the in_flight state fit 320×640 @1.3 in Arabic', (tester) async {
    SharedPreferences.setMockInitialValues({'nexus_token': 't'});
    await openSheet(tester, lang: 'ar', size: const Size(320, 640), scale: 1.3);
    await tap(tester, 'add-receipt-camera');
    expect(key('scan-privacy'), findsOneWidget);
    expect(tester.takeException(), isNull);
    scanReply = () async => json({'error': 'هناك مسح قيد التنفيذ. يمكنك المحاولة بعد ثوانٍ أو إدخال الإيصال يدويًا.',
        'code': 'in_flight'}, 429);
    await tap(tester, 'scan-privacy-continue');
    expect(find.text(arStrings.scanTitleInFlight), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
