// Phase 13: the own-receipt form (plan 6.3 F5b-F11b, F15 form part).
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:http/http.dart' as http;
import 'package:nexus_app/core/design.dart';
import 'package:nexus_app/core/realtime_service.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:nexus_app/screens/own_receipt_form_screen.dart';
import 'package:nexus_app/screens/verify_email_screen.dart';
import 'package:nexus_app/widgets/notice_banner.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'arabic_screens_test.dart' as harness show pumpScreen, run;
import 'arabic_screens_test.dart' show handler, fakeServer;
import 'own_receipt_core_test.dart' show ownJson;
import 'support/l10n_harness.dart' show enStrings, arStrings;

/// Requests the form sent (method, path, JSON body).
final sent = <(String, String, Map<String, dynamic>?)>[];
Receipt? popped;

/// Every server answer for a form test; [reply] picks the one for a save.
Future<http.Response> Function(http.Request)? reply;

Future<http.Response> server(http.Request req) async {
  final p = req.url.path;
  if (p.contains('/user/receipts')) {
    sent.add((req.method, p, req.body.isEmpty ? null : jsonDecode(req.body) as Map<String, dynamic>));
    if (reply != null) return reply!(req);
    final body = jsonDecode(req.body) as Map<String, dynamic>;
    return http.Response(jsonEncode(ownJson(store: body['storeName'] as String, total: (body['totalAmount'] as num).toDouble())), 201);
  }
  return fakeServer(req);
}

Future<void> act(Future<void> Function() body) => harness.run(body);

/// A page with one button that opens the form; the form's result goes to [popped].
Future<RealtimeService> openForm(WidgetTester tester,
    {String lang = 'en', Receipt? edit, Map<String, dynamic>? draft, int? scansLeft}) async {
  final rt = RealtimeService();
  addTearDown(rt.dispose);
  popped = null;
  await harness.pumpScreen(tester, lang: lang, size: const Size(440, 2400), ChangeNotifierProvider.value(
    value: rt,
    child: Builder(builder: (ctx) => Scaffold(body: Center(child: ElevatedButton(
      key: const ValueKey('open'),
      onPressed: () async => popped = await OwnReceiptFormScreen.open(ctx, edit: edit, draft: draft, scansLeft: scansLeft),
      child: const SizedBox(),
    )))),
  ));
  handler = server;
  await act(() async {
    await tester.tap(find.byKey(const ValueKey('open')));
    await tester.pumpAndSettle();
  });
  return rt;
}

Finder key(String k) => find.byKey(ValueKey(k));

Future<void> type(WidgetTester tester, String k, String text) => act(() async {
      await tester.enterText(key(k), text);
      await tester.pump();
    });

Future<void> tap(WidgetTester tester, String k) => act(() async {
      await tester.ensureVisible(key(k));
      await tester.tap(key(k));
      await tester.pumpAndSettle();
    });

String fieldText(WidgetTester tester, String k) =>
    tester.widget<EditableText>(find.descendant(of: key(k), matching: find.byType(EditableText))).controller.text;

Future<void> fillBill(WidgetTester tester) async {
  await type(tester, 'own-form-amount', '23.4');
  await type(tester, 'own-form-store', 'Electricity');
  await tap(tester, 'own-form-category-Bills');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = false;
  setUp(() {
    SharedPreferences.setMockInitialValues({'nexus_token': 't'});
    sent.clear();
    reply = null;
  });

  testWidgets('F7 Add, amount only: sends kind amount, pops with the Receipt, refreshes, snackbar', (tester) async {
    final rt = await openForm(tester);
    final before = rt.refreshTick.value;
    expect(find.text(enStrings.addReceiptTitle), findsOneWidget);
    await fillBill(tester);
    await tap(tester, 'own-form-save');
    expect(sent.single.$1, 'POST');
    expect(sent.single.$3, containsPair('kind', 'amount'));
    expect(sent.single.$3!['totalAmount'], 23.4);
    expect(sent.single.$3!['category'], 'Bills');
    expect(popped?.isOwn, isTrue);
    expect(rt.refreshTick.value, before + 1);
    expect(find.text('23.40 JD at Electricity added.'), findsOneWidget);
  });

  testWidgets('F8 itemised: 3 lines, a live total, 3 items sent', (tester) async {
    await openForm(tester);
    await tap(tester, 'own-form-mode-items');
    await tap(tester, 'own-form-add-line');
    await tap(tester, 'own-form-add-line');
    final lines = [('Screen', '1', '5'), ('Screw', '2', '0.25'), ('Labour', '1', '1.5')];
    for (var i = 0; i < 3; i++) {
      await type(tester, 'own-form-line-$i-name', lines[i].$1);
      await type(tester, 'own-form-line-$i-qty', lines[i].$2);
      await type(tester, 'own-form-line-$i-price', lines[i].$3);
    }
    expect(tester.widget<Text>(key('own-form-total')).data, '7.00 JD');
    expect(find.text(enStrings.itemsCount(4)), findsOneWidget);
    await type(tester, 'own-form-store', 'Repair shop');
    await tap(tester, 'own-form-category-Services');
    await tap(tester, 'own-form-save');
    expect(sent.single.$3!['kind'], 'items');
    expect(sent.single.$3!['items'], hasLength(3));
    expect(sent.single.$3!['totalAmount'], 7.0);
  });

  testWidgets('F9 a double tap sends once; a server 400 shows in the banner', (tester) async {
    final gate = Completer<http.Response>();
    reply = (_) => gate.future;
    await openForm(tester);
    await fillBill(tester);
    await act(() async {
      await tester.ensureVisible(key('own-form-save'));
      await tester.tap(key('own-form-save'));
      await tester.pump();
      await tester.tap(key('own-form-save'));
      await tester.pump();
      gate.complete(http.Response(jsonEncode({'error': 'Enter where you paid (1 to 60 characters).'}), 400));
      await tester.pumpAndSettle();
    });
    expect(sent, hasLength(1));
    expect(find.text('Enter where you paid (1 to 60 characters).'), findsOneWidget);
    expect(find.byKey(const ValueKey('error-banner')), findsOneWidget);
  });

  testWidgets('F9b the banner: amber caps, Verify Email pill, coral otherwise, no connection', (tester) async {
    await openForm(tester);
    await fillBill(tester);
    Future<void> saveWith(http.Response Function() r) async {
      reply = (_) async => r();
      await tap(tester, 'own-form-save');
    }

    await saveWith(() => http.Response(jsonEncode({'error': 'Day cap.', 'code': 'cap_day'}), 429));
    expect(find.byKey(const ValueKey('notice-banner')), findsOneWidget);
    expect(key('own-form-verify'), findsNothing);
    final live = tester.widget<Semantics>(find.ancestor(of: key('own-form-error'), matching: find.byType(Semantics)).first);
    expect(live.properties.liveRegion, isTrue);

    await saveWith(() => http.Response(jsonEncode({'error': 'Verify first.', 'code': 'cap_unverified'}), 429));
    expect(key('own-form-verify'), findsOneWidget);
    await tap(tester, 'own-form-verify');
    expect(find.byType(VerifyEmailScreen), findsOneWidget);
    await act(() async {
      tester.state<NavigatorState>(find.byType(Navigator).first).pop();
      await tester.pumpAndSettle();
    });
    expect(fieldText(tester, 'own-form-store'), 'Electricity');
    expect(fieldText(tester, 'own-form-amount'), '23.4');
    expect(tester.widget<ElevatedButton>(key('own-form-save')).onPressed, isNotNull);

    await saveWith(() => http.Response(jsonEncode({'error': 'Bad.'}), 400));
    expect(find.byKey(const ValueKey('error-banner')), findsOneWidget);
    expect(find.text('Bad.'), findsOneWidget);

    reply = (_) async => throw Exception('socket');
    await tap(tester, 'own-form-save');
    expect(find.byKey(const ValueKey('error-banner')), findsOneWidget);
    expect(find.text(enStrings.apiUnreachable), findsOneWidget);

    await saveWith(() => http.Response('<html>bad gateway</html>', 502));
    expect(find.text(enStrings.ownSaveFailed), findsOneWidget);
  });

  testWidgets('F5b input rules in the fields; the digit formatters', (tester) async {
    await openForm(tester);
    final rlm = String.fromCharCode(0x200F);
    final alm = String.fromCharCode(0x061C);
    await type(tester, 'own-form-store', '${rlm}Shop');
    expect(fieldText(tester, 'own-form-store'), 'Shop');
    await type(tester, 'own-form-store', '${alm}Shop');
    expect(fieldText(tester, 'own-form-store'), 'Shop');
    await type(tester, 'own-form-note', 'a\nb\tc');
    expect(fieldText(tester, 'own-form-note'), 'a b c');
    final note = tester.widget<TextField>(find.descendant(of: key('own-form-note'), matching: find.byType(TextField)));
    expect([note.keyboardType, note.textInputAction], [TextInputType.text, TextInputAction.done]);
    await type(tester, 'own-form-amount', '١٢٫٥');
    expect(fieldText(tester, 'own-form-amount'), '12.5');
    await tap(tester, 'own-form-mode-items');
    await type(tester, 'own-form-line-0-name', '${rlm}Milk');
    expect(fieldText(tester, 'own-form-line-0-name'), 'Milk');
    await type(tester, 'own-form-line-0-qty', '٣a');
    expect(fieldText(tester, 'own-form-line-0-qty'), '3');
    await type(tester, 'own-form-line-0-price', '1');
    await tap(tester, 'own-form-category-Food');
    await tap(tester, 'own-form-save');
    expect(sent.single.$3, containsPair('storeName', 'Shop'));
    expect(sent.single.$3, containsPair('note', 'a b c'));
    expect(sent.single.$3!['items'], [{'name': 'Milk', 'qty': 3, 'unitPrice': 1.0}]);
  });

  testWidgets('F5c Edit in Arabic sends the raw store name', (tester) async {
    reply = (_) async => http.Response(jsonEncode(ownJson(store: 'Carrefour')), 200);
    await openForm(tester, lang: 'ar', edit: Receipt.fromJson(ownJson(store: 'Carrefour')));
    expect(find.text(arStrings.ownTitleEdit), findsOneWidget);
    await tap(tester, 'own-form-save');
    expect(sent.single.$1, 'PATCH');
    final name = sent.single.$3!['storeName'] as String;
    expect(name, 'Carrefour');
    expect(name.runes.any((r) => r >= 0x2066 && r <= 0x2069), isFalse);
    expect(find.text(arStrings.ownChangesSaved), findsOneWidget);
  });

  testWidgets('F10 scan review: notice, known warnings only, scans left', (tester) async {
    final draft = {
      'kind': 'items', 'storeName': '', 'category': 'Supermarket', 'date': null,
      'items': [{'name': 'Milk', 'qty': 2, 'unitPrice': 1.25}], 'totalAmount': 2.5, 'modelTotal': 3.0,
      'warnings': ['lines_dropped', 'total_mismatch', 'no_date', 'no_store', 'something_new'],
    };
    await openForm(tester, draft: draft, scansLeft: 19);
    expect(find.text(enStrings.ownTitleScan), findsOneWidget);
    expect(key('scan-notice'), findsOneWidget);
    for (final c in ['lines_dropped', 'total_mismatch', 'no_date', 'no_store']) {
      expect(key('scan-warning-$c'), findsOneWidget);
    }
    expect(key('scan-warning-something_new'), findsNothing);
    expect(find.textContaining('scans left today'), findsNothing);
    await tester.pumpWidget(const SizedBox());
    await openForm(tester, draft: draft, scansLeft: 5);
    expect(find.text('5 scans left today'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await openForm(tester, draft: draft, scansLeft: 1);
    expect(find.text('1 scan left today'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await openForm(tester, lang: 'ar', draft: draft, scansLeft: 2);
    expect(find.text('بقيت عمليتا مسح اليوم'), findsOneWidget);
  });

  testWidgets('F11 unsaved changes ask first (Add and Edit texts)', (tester) async {
    await openForm(tester);
    await type(tester, 'own-form-store', 'x');
    await act(() async {
      await tester.tap(find.byType(NxBackButton));
      await tester.pumpAndSettle();
    });
    expect(find.text(enStrings.ownDiscardAddTitle), findsOneWidget);
    await tap(tester, 'own-form-discard-confirm');
    expect(find.byType(OwnReceiptFormScreen), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await openForm(tester, edit: Receipt.fromJson(ownJson()));
    await type(tester, 'own-form-store', 'y');
    await act(() async {
      await tester.tap(find.byType(NxBackButton));
      await tester.pumpAndSettle();
    });
    expect(find.text(enStrings.ownDiscardEditTitle), findsOneWidget);
    expect(find.text(enStrings.ownDiscardEditBody), findsOneWidget);
  });

  testWidgets('F11b 100 lines: no Add line, the limit text; nothing pre-selected in Add', (tester) async {
    await openForm(tester);
    for (final c in ['Supermarket', 'Bills', 'Other']) {
      expect(tester.widget<NxChip>(key('own-form-category-$c')).filled, isFalse);
    }
    // Chips hug their label in the Wrap (design review 1), never a full row.
    expect(tester.getSize(key('own-form-category-Bills')).width,
        lessThan(tester.getSize(find.byType(Scaffold).first).width / 2));
    await tester.pumpWidget(const SizedBox());
    await openForm(tester, draft: {
      'kind': 'items', 'storeName': 'S', 'category': 'Food', 'totalAmount': 100.0,
      'items': [for (var i = 0; i < 100; i++) {'name': 'i$i', 'qty': 1, 'unitPrice': 1}],
    });
    expect(key('own-form-add-line'), findsNothing);
    expect(find.text(enStrings.ownLinesLimit), findsOneWidget);
  });

  testWidgets('F15 no points anywhere on the form', (tester) async {
    await openForm(tester);
    expect(find.textContaining('pts'), findsNothing);
    expect(find.byType(NxStamp), findsNothing);
    expect(find.byType(NxNoticeBanner), findsNothing);
  });
}
