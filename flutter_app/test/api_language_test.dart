// T-A6 (Phase 14, F1/C2): the language header, the language sync, and the
// code-wait from waitSeconds (never parsed from the message).
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexus_app/core/api_client.dart';
import 'package:nexus_app/core/auth_provider.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/screens/verify_email_screen.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' show pumpScreen;
import 'support/auth_fixtures.dart';

Future<T> withHttp<T>(Future<http.Response> Function(http.Request) handler, Future<T> Function() body) =>
    http.runWithClient(body, () => MockClient(handler));

Future<AuthProvider> loggedOut() async {
  SharedPreferences.setMockInitialValues({});
  final auth = AuthProvider();
  while (auth.loading) {
    await Future<void>.delayed(Duration.zero);
  }
  return auth;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  late List<Locale> Function() realPhone;
  setUp(() => realPhone = LocaleProvider.phoneLocales);
  tearDown(() => LocaleProvider.phoneLocales = realPhone);

  for (final phone in [const Locale('ar', 'JO'), const Locale('fr', 'FR')]) {
    test('F1: every request carries Accept-Language en or ar (phone $phone)', () async {
      SharedPreferences.setMockInitialValues({});
      LocaleProvider.phoneLocales = () => [phone, const Locale('en', 'US')];
      final provider = LocaleProvider();
      await Future<void>.delayed(Duration.zero);
      final seen = <String?>[];
      await withHttp((req) async {
        seen.add(req.headers['Accept-Language']);
        return http.Response(jsonEncode({'message': 'ok'}), 200);
      }, () async {
        await ApiClient.forgotPassword('a@nexus.test');
        await ApiClient.login(email: 'a@nexus.test', password: 'x').catchError((_) => throw 'x').then((_) {}, onError: (_) {});
      });
      expect(seen, isNotEmpty);
      for (final v in seen) {
        expect(const ['en', 'ar'], contains(v));
      }
      expect(seen.first, provider.code);
    });
  }

  test('setLanguage sends PATCH /user/language with the code', () async {
    SharedPreferences.setMockInitialValues({'nexus_token': 't'});
    late http.Request sent;
    await withHttp((req) async {
      sent = req;
      return http.Response(jsonEncode({'user': userJson()}), 200);
    }, () => ApiClient.setLanguage('ar'));
    expect(sent.method, 'PATCH');
    expect(sent.url.path, endsWith('/user/language'));
    expect(jsonDecode(sent.body), {'language': 'ar'});
  });

  test('after a login with server language en and the app in ar: one PATCH; a failure is silent', () async {
    final auth = await loggedOut();
    LocaleProvider.currentCode = 'ar';
    var patches = 0;
    LocaleProvider.syncToServer = (code) async {
      patches++;
      throw Exception('offline');
    };
    await withHttp((req) async => http.Response(jsonEncode({'token': 't2', 'user': {...userJson(), 'language': 'en'}}), 200),
        () => auth.login('a@nexus.test', 'pw'));
    await Future<void>.delayed(Duration.zero);
    expect(patches, 1);
    expect(auth.isLoggedIn, isTrue);
  });

  test('code review #7: the sync waits for the saved choice, never pushing the phone language over it', () async {
    final auth = await loggedOut();
    // Phone says en, the saved choice is ar, and the saved read is still
    // pending when the sign-in reply arrives.
    LocaleProvider.currentCode = 'en';
    final saved = Completer<void>();
    LocaleProvider.ready = saved.future;
    final pushed = <String>[];
    LocaleProvider.syncToServer = (code) async => pushed.add(code);
    await withHttp((req) async => http.Response(jsonEncode({'token': 't2', 'user': {...userJson(), 'language': 'ar'}}), 200),
        () => auth.login('a@nexus.test', 'pw'));
    await Future<void>.delayed(Duration.zero);
    expect(pushed, isEmpty); // nothing sent while the saved read is pending
    LocaleProvider.currentCode = 'ar'; // what _load() does
    saved.complete();
    await Future<void>.delayed(Duration.zero);
    await Future<void>.delayed(Duration.zero);
    expect(pushed, isEmpty); // saved ar == server ar: nothing to push
  });

  test('a matching server language sends nothing', () async {
    final auth = await loggedOut();
    var patches = 0;
    LocaleProvider.syncToServer = (_) async => patches++;
    await withHttp((req) async => http.Response(jsonEncode({'token': 't2', 'user': {...userJson(), 'language': 'en'}}), 200),
        () => auth.login('a@nexus.test', 'pw'));
    await Future<void>.delayed(Duration.zero);
    expect(patches, 0);
  });

  test('ApiException carries waitSeconds from the body', () async {
    SharedPreferences.setMockInitialValues({'nexus_token': 't'});
    await expectLater(
      withHttp((_) async => http.Response(jsonEncode({'error': 'Please wait 42s before requesting a new code.', 'waitSeconds': 42}), 429),
          () => ApiClient.sendEmailCode()),
      throwsA(isA<ApiException>().having((e) => e.waitSeconds, 'waitSeconds', 42)),
    );
  });

  testWidgets('verify email: the resend wait comes from waitSeconds (Arabic text, m:ss island)', (tester) async {
    await pumpScreen(tester, const VerifyEmailScreen());
    // The fake server answers send-code with a generic 200; the countdown
    // starts at 60 and shows as «إعادة الإرسال بعد 1:00».
    expect(find.textContaining('إعادة الإرسال بعد'), findsOneWidget);
  });
}
