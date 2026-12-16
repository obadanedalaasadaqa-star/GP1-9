// Extra 4: what a deleted account leaves on the phone (S166), Google confirm (S167), and the reminder card
// on the receipt detail (the date picker's range, and a shared picture).
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/google_auth_service.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/core/report_pdf_file.dart';
import 'package:nexus_app/core/token_store.dart';
import 'package:nexus_app/core/user_model.dart';
import 'package:nexus_app/screens/delete_account_screen.dart';
import 'package:nexus_app/screens/receipt_detail_screen.dart';
import 'package:nexus_app/widgets/google_sign_in_button.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as h show pumpScreen, run;
import 'arabic_screens_test.dart' show handler, fakeServer;
import 'fixtures/report_json.dart' show utf8Json;
import 'support/auth_fixtures.dart';
import 'support/fake_google_auth_service.dart';
import 'support/fake_secure_store.dart';
import 'support/l10n_harness.dart' show enStrings;

const _token = 'secret-session-token';
Finder key(String k) => find.byKey(ValueKey(k));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;

  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));

  late List<http.Request> sent;
  var sweeps = 0;
  Future<http.Response> Function(http.Request) server(int status, [Map<String, dynamic> body = const {}]) =>
      (req) async {
        sent.add(req);
        if (req.method == 'DELETE' && req.url.path.endsWith('/user/me')) {
          return status == 204 ? http.Response('', 204) : utf8Json(body, status);
        }
        return fakeServer(req);
      };

  Future<AuthProvider> signedInAuth(WidgetTester tester, Future<http.Response> Function(http.Request) srv,
      {GoogleAuthService? google, Map<String, dynamic>? user}) async {
    handler = srv;
    late AuthProvider auth;
    await h.run(() async {
      auth = AuthProvider(google: google);
      for (var i = 0; i < 20 && auth.loading; i++) {
        await tester.pump(const Duration(milliseconds: 10));
      }
      auth.updateUser(User.fromJson(user ?? userJson()));
    });
    return auth;
  }

  group('S166 the phone after a delete', () {
    // Face ID on for u1, "not now" remembered, every offline copy saved, and report/receipt temp files left behind.
    Future<(AuthProvider, Directory)> faceIdOn(WidgetTester tester, Future<http.Response> Function(http.Request) srv) async {
      SharedPreferences.setMockInitialValues({
        'nexus_bio_declined': true,
        'nexus_cache_user': jsonEncode(userJson()),
        'nexus_cache_receipts': '[{"id":"r1","userId":"u1"}]',
        'nexus_cache_saved_at': '2026-01-01T00:00:00.000Z',
        'nexus_cache_stats': '{"u":"u1"}',
        'nexus_cache_insight': '{"u":"u1"}',
        'nexus_cache_report': '{"u":"u1"}',
        'nexus_cache_budgets': '{"u":"u1"}',
      });
      await TokenStore.saveSession(_token);
      await TokenStore.enableProtection('u1');
      expect(fakeStore.protected, _token); // set up: Face ID really on
      final dir = Directory.systemTemp.createTempSync('nx-delete');
      File('${dir.path}/Nexus-receipt-2026-01-01.png').writeAsBytesSync([1]);
      File('${dir.path}/Nexus-report-2026-01.pdf').writeAsBytesSync([1]);
      ReportPdfFile.tempDir = () async {
        sweeps++;
        return dir;
      };
      addTearDown(() {
        ReportPdfFile.tempDir = getTemporaryDirectoryForTest;
        dir.deleteSync(recursive: true);
      });
      return (await signedInAuth(tester, srv), dir);
    }

    testWidgets('after a delete nothing holds the user id or a token', (tester) async {
      sent = [];
      sweeps = 0;
      final (auth, dir) = await faceIdOn(tester, server(204));
      // What the screen calls once the server says 204 (the screen itself is covered in extra4_screens_test).
      await h.run(() => auth.finishAccountDeleted());
      await tester.pump(const Duration(milliseconds: 50));
      expect(auth.user, isNull);

      final prefs = await SharedPreferences.getInstance();
      for (final k in prefs.getKeys()) {
        expect(k, isNot(startsWith('nexus_bio')), reason: k);
        expect(k, isNot(startsWith('nexus_cache')), reason: k);
        expect(k, isNot('nexus_token'), reason: k);
        expect(prefs.get(k).toString(), isNot(contains('u1')), reason: k);
        expect(prefs.get(k).toString(), isNot(contains(_token)), reason: k);
      }
      expect(fakeStore.plain, isNull);
      expect(fakeStore.protected, isNull);
      expect(TokenStore.bioUser, isNull);
      expect(sweeps, greaterThan(0)); // logout swept the report and receipt temp files (the sweep itself: report_pdf_file_test)
    });

    testWidgets('a normal sign-out keeps Face ID and "not now", as today', (tester) async {
      sent = [];
      final (auth, _) = await faceIdOn(tester, server(204));
      await h.run(() => auth.logout());
      final prefs = await SharedPreferences.getInstance();
      expect(prefs.getString('nexus_bio_user'), 'u1');
      expect(prefs.getBool('nexus_bio_declined'), isTrue);
      expect(prefs.getKeys().where((k) => k.startsWith('nexus_cache')), isEmpty); // offline copies do go
    });
  });

  group('S167 confirming with Google', () {
    final googleOnly = {...userJson(), 'passwordSet': false};

    testWidgets('another Google account: the error, the same user, never /auth/google', (tester) async {
      sent = [];
      final google = FakeGoogleAuthService(available: true)..results.add(const GoogleIdToken('other-id-token', 'other@x.test'));
      final srv = server(401, {'error': 'x', 'code': 'wrong_google'});
      final auth = await signedInAuth(tester, srv, google: google, user: googleOnly);
      await h.pumpScreen(tester, const DeleteAccountScreen(), lang: 'en', auth: auth, server: srv);
      await h.run(() async {
        await tester.ensureVisible(find.byType(GoogleSignInButton));
        await tester.tap(find.byType(GoogleSignInButton));
        await tester.pumpAndSettle();
        await tester.tap(key('delete-account-confirm'));
        for (var i = 0; i < 6; i++) {
          await tester.pump(const Duration(milliseconds: 200));
        }
      });
      expect(find.text(enStrings.deleteWrongGoogle), findsOneWidget);
      expect(auth.user?.id, 'u1');
      expect(sent.where((r) => r.url.path.contains('/auth/google')), isEmpty);
      final del = sent.where((r) => r.method == 'DELETE').single;
      expect(jsonDecode(del.body), {'idToken': 'other-id-token'}); // the only place the token goes
      expect(google.signIns, 1);
      expect(google.signOuts, 1); // the next try offers the account choice
    });

    testWidgets('cancelling Google shows no message and sends nothing', (tester) async {
      sent = [];
      final google = FakeGoogleAuthService(available: true); // no answer queued: cancelled
      final srv = server(204);
      final auth = await signedInAuth(tester, srv, google: google, user: googleOnly);
      await h.pumpScreen(tester, const DeleteAccountScreen(), lang: 'en', auth: auth, server: srv);
      await h.run(() async {
        await tester.ensureVisible(find.byType(GoogleSignInButton));
        await tester.tap(find.byType(GoogleSignInButton));
        await tester.pumpAndSettle();
      });
      expect(google.signIns, 1);
      expect(find.text(enStrings.deleteWrongGoogle), findsNothing);
      expect(find.text(enStrings.deleteGoogleFailed), findsNothing);
      expect(find.text(enStrings.deleteGoogleDown), findsNothing);
      expect(sent.where((r) => r.method == 'DELETE'), isEmpty);
      expect(auth.user, isNotNull);
    });
  });

  group('receipt detail reminders', () {
    Receipt receipt(DateTime at) => Receipt.fromJson({
          'id': 'r1', 'storeName': 'Zara', 'category': 'Other', 'totalAmount': 20.0, 'items': <String>[],
          'pointsEarned': 0, 'createdAt': at.toUtc().toIso8601String(),
        });

    Future<void> openPicker(WidgetTester tester, Receipt r) async {
      await h.pumpScreen(tester, ReceiptDetailScreen(receipt: r), lang: 'en');
      await h.run(() async {
        await tester.ensureVisible(key('reminder-return-pick'));
        await tester.tap(key('reminder-return-pick'));
        await tester.pumpAndSettle();
      });
    }

    testWidgets('the picker opens for a receipt dated tomorrow', (tester) async {
      await openPicker(tester, receipt(DateTime.now().add(const Duration(days: 1))));
      expect(find.byType(DatePickerDialog), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('the picker opens for a receipt over 10 years old', (tester) async {
      final now = DateTime.now();
      await openPicker(tester, receipt(DateTime(now.year - 11, now.month, 15)));
      expect(find.byType(DatePickerDialog), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a shared picture leaves the reminders card out', (tester) async {
      await h.pumpScreen(tester, ReceiptDetailScreen(receipt: receipt(DateTime.now())), lang: 'en');
      final card = tester.renderObject(key('receipt-reminders-card'));
      // The picture is the RepaintBoundary around the slip: the nearest one above the total.
      final slip = tester.element(key('receipt-total')).findAncestorRenderObjectOfType<RenderRepaintBoundary>()!;
      for (RenderObject? o = card; o != null; o = o.parent) {
        expect(identical(o, slip), isFalse, reason: 'the reminders card sits inside the shared picture');
      }
    });
  });
}

Future<Directory> getTemporaryDirectoryForTest() async => Directory.systemTemp;
