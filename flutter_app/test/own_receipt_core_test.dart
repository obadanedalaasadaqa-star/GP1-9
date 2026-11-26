// Phase 13 core: the Receipt fields, categories, the form state, the API
// calls and the offline cache (plan 6.3 F1-F6b, F19, F24 labels, F3, F3b).
import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexus_app/core/api_client.dart';
import 'package:nexus_app/core/constants.dart';
import 'package:nexus_app/core/design.dart';
import 'package:nexus_app/core/formatting.dart';
import 'package:nexus_app/core/locale_provider.dart';
import 'package:nexus_app/core/offline_cache.dart';
import 'package:nexus_app/core/own_receipt_form.dart';
import 'package:nexus_app/core/receipt_model.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/l10n_harness.dart';

Future<T> withHttp<T>(Future<http.Response> Function(http.Request) handler, Future<T> Function() body) =>
    http.runWithClient(body, () => MockClient(handler));

Map<String, dynamic> ownJson({String id = 'o1', String store = 'Electricity', String category = 'Bills',
        double total = 23.4, List<Map<String, dynamic>>? lines, String? note, DateTime? at}) =>
    {
      'id': id, 'storeName': store, 'category': category, 'totalAmount': total,
      'items': [for (final l in lines ?? const []) l['qty'] > 1 ? '${l['name']} x${l['qty']}' : l['name']],
      'lineItems': lines, 'pointsEarned': 0, 'source': 'user', 'note': note,
      'createdAt': (at ?? DateTime(2026, 11, 20, 12)).toUtc().toIso8601String(),
      'addedAt': DateTime.utc(2026, 11, 20, 10).toIso8601String(),
    };

// The invisible characters, built from code points (never written literally).
final rlm = String.fromCharCode(0x200F);
final alm = String.fromCharCode(0x061C);

TextEditingValue fmt(TextInputFormatter f, String text) =>
    f.formatEditUpdate(TextEditingValue.empty,
        TextEditingValue(text: text, selection: TextSelection.collapsed(offset: text.length)));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({'nexus_token': 't'}));

  group('F1 Receipt', () {
    test('no source → store; user + note + addedAt round-trip', () {
      final old = Receipt.fromJson({...ownJson()}..remove('source')..remove('note')..remove('addedAt'));
      expect(old.source, 'store');
      expect(old.isOwn, isFalse);
      final own = Receipt.fromJson(ownJson(note: 'November'));
      expect(own.isOwn, isTrue);
      final back = Receipt.fromJson(own.toJson());
      expect([back.source, back.note, back.addedAt], ['user', 'November', own.addedAt]);
    });
  });

  group('F2 categories', () {
    test('colours and icons cover the new three, in the server order', () {
      expect(CategoryColors.map.keys.toList(), allCategories);
      for (final c in ['Services', 'Bills', 'Other']) {
        expect(CategoryColors.of(c), isNot(AppColors.textMuted));
        expect(categoryIcon(c), isNot(Icons.receipt_long_outlined));
      }
      expect([CategoryColors.of('Services'), CategoryColors.of('Bills'), CategoryColors.of('Other')],
          [AppColors.tide6, AppColors.tide7, AppColors.tide8]);
    });

    test('F2b onColor: white on Supermarket and Pharmacy, ink on the rest', () {
      for (final c in allCategories) {
        final white = c == 'Supermarket' || c == 'Pharmacy';
        expect(CategoryColors.onColor(c), white ? Colors.white : AppColors.ink, reason: c);
      }
    });

    test('F24 labels in English and Arabic', () {
      expect([for (final c in ['Services', 'Bills', 'Other']) categoryLabel(enStrings, c)], ['Services', 'Bills', 'Other']);
      expect([for (final c in ['Services', 'Bills', 'Other']) categoryLabel(arStrings, c)], ['خدمات', 'فواتير', 'أخرى']);
    });
  });

  group('form state', () {
    test('F4 lines and the total in fils', () {
      final f = OwnReceiptForm(mode: OwnMode.items);
      f.lines.first
        ..name = 'a'
        ..price = '0.1';
      f.addLine();
      f.lines.last
        ..name = 'b'
        ..price = '0.2';
      expect(f.totalFils, 300);
      f.removeLine(0);
      f.removeLine(0); // the last line stays
      expect(f.lines, hasLength(1));
      for (var i = 0; i < 120; i++) {
        f.addLine();
      }
      expect(f.lines, hasLength(100));
      expect(f.canAddLine, isFalse);
    });

    for (final (lang, l) in [('en', enStrings), ('ar', arStrings)]) {
      test('F5 validate gives the ARB texts ($lang)', () {
        final e = OwnReceiptForm(amount: '0').validate(l);
        expect([e.store, e.category, e.amount], [l.ownErrWhereEmpty, l.ownErrCategory, l.ownErrAmount]);
        expect(OwnReceiptForm(amount: '1.2345').validate(l).amount, l.ownErrDecimals);
        final items = OwnReceiptForm(mode: OwnMode.items, storeName: 's', category: 'Bills',
            lines: [OwnLine(price: '1'), OwnLine(name: 'x', qty: '0', price: '1')]).validate(l);
        expect(items.lines, {0: l.ownErrItemName, 1: l.ownErrQty});
        final big = OwnReceiptForm(mode: OwnMode.items, storeName: 's', category: 'Bills',
            lines: [OwnLine(name: 'TV', qty: '2', price: '6000')]).validate(l);
        expect(big.total, l.ownErrTotal);
        expect(OwnReceiptForm(storeName: 'x' * 61, category: 'Bills', amount: '1').validate(l).store, l.ownErrWhereLong);
        expect(OwnReceiptForm(storeName: 'Shop', category: 'Bills', amount: '23.4').validate(l).isEmpty, isTrue);
      });
    }

    test('F5b kInvisibleChars matches the server boundaries; the formatters', () {
      for (final c in [0x061C, 0x200B, 0x200F, 0x202A, 0x202E, 0x2066, 0x2069]) {
        expect(kInvisibleChars.hasMatch('a${String.fromCharCode(c)}b'), isTrue, reason: c.toRadixString(16));
      }
      for (final c in [0x00A0, 0x2010, 0x061B, 0x202F, 0x2065, 0x206A, 0x200A]) {
        expect(kInvisibleChars.hasMatch('a${String.fromCharCode(c)}b'), isFalse, reason: c.toRadixString(16));
      }
      expect(fmt(const StripInvisibleFormatter(), '${rlm}Shop').text, 'Shop');
      expect(fmt(const StripInvisibleFormatter(), '${alm}Shop').text, 'Shop');
      expect(fmt(const SingleLineFormatter(), 'a\nb\tc').text, 'a b c');
    });

    test('F5c fromReceipt keeps the raw name, in Arabic too', () {
      LocaleProvider.currentCode = 'ar';
      addTearDown(() => LocaleProvider.currentCode = 'en');
      final f = OwnReceiptForm.fromReceipt(Receipt.fromJson(ownJson(store: 'Carrefour')));
      final name = f.toJson()['storeName'] as String;
      expect(name, 'Carrefour');
      expect(name.runes.any((r) => r >= 0x2066 && r <= 0x2069), isFalse);
    });

    test('F6 fromReceipt and fromScanDraft', () {
      final itemised = OwnReceiptForm.fromReceipt(Receipt.fromJson(ownJson(lines: [
        {'name': 'Screen', 'qty': 1, 'unitPrice': 5.0}, {'name': 'Screw', 'qty': 2, 'unitPrice': 0.25},
      ], total: 5.5, note: 'fix')));
      expect(itemised.mode, OwnMode.items);
      expect([itemised.lines[1].name, itemised.lines[1].qty, itemised.lines[1].price], ['Screw', '2', '0.25']);
      expect(itemised.note, 'fix');
      final amount = OwnReceiptForm.fromReceipt(Receipt.fromJson(ownJson()));
      expect([amount.mode, amount.amount, amount.category], [OwnMode.amount, '23.4', 'Bills']);

      final draft = OwnReceiptForm.fromScanDraft({
        'kind': 'items', 'storeName': 'Carrefour', 'category': 'Toys', 'date': null, 'debug': 'x',
        'items': [{'name': 'Milk', 'qty': 2, 'unitPrice': 1.25}], 'totalAmount': 2.5,
      });
      final now = DateTime.now();
      expect(draft.mode, OwnMode.items);
      expect(draft.category, isNull);
      expect(draft.day, DateTime(now.year, now.month, now.day));
      expect(draft.lines.single.price, '1.25');
      // A date after local today (code review #3) counts as missing → today.
      final tomorrow = DateTime(now.year, now.month, now.day + 1);
      final ahead = OwnReceiptForm.fromScanDraft({'kind': 'amount', 'totalAmount': 1,
          'date': '${tomorrow.year}-${tomorrow.month.toString().padLeft(2, '0')}-${tomorrow.day.toString().padLeft(2, '0')}'});
      expect(ahead.day, DateTime(now.year, now.month, now.day));
      expect(OwnReceiptForm.fromScanDraft({'kind': 'amount', 'totalAmount': 4.75, 'category': 'Bills',
          'date': '2026-11-02'}).amount, '4.75');
    });

    test('F6b the date instant', () {
      final now = DateTime(2026, 11, 20, 15, 30, 10, 123, 456);
      final today = OwnReceiptForm(day: now);
      expect(DateTime.parse(today.dateIso(now)).millisecondsSinceEpoch, now.millisecondsSinceEpoch);
      expect(today.dateIso(now), endsWith('.123Z')); // at most 3 decimals for the server
      final other = OwnReceiptForm(day: DateTime(2026, 11, 2));
      final local = DateTime.parse(other.dateIso(now)).toLocal();
      expect([local.year, local.month, local.day, local.hour], [2026, 11, 2, 12]);
      final stored = DateTime.utc(2025, 8, 26, 17, 5, 1, 7);
      final edit = OwnReceiptForm.fromReceipt(Receipt.fromJson(ownJson(at: stored)));
      expect(edit.dateIso(now), '2025-08-26T17:05:01.007Z');
    });

    test('toJson sends only the visible mode', () {
      final f = OwnReceiptForm(storeName: ' Shop ', category: 'Bills', amount: '23.4', note: '  ',
          lines: [OwnLine(name: 'x', qty: '2', price: '1')]);
      final j = f.toJson();
      expect([j['kind'], j['storeName'], j['note'], j['totalAmount'], j.containsKey('items')],
          ['amount', 'Shop', null, 23.4, false]);
      f.mode = OwnMode.items;
      expect(f.toJson()['items'], [{'name': 'x', 'qty': 2, 'unitPrice': 1.0}]);
      expect(f.toJson()['totalAmount'], 2.0);
    });

    test('isDirty', () {
      final f = OwnReceiptForm.fromReceipt(Receipt.fromJson(ownJson()));
      expect(f.isDirty, isFalse);
      f.storeName = 'x';
      expect(f.isDirty, isTrue);
    });
  });

  group('F3 ApiClient', () {
    test('create, update and delete hit the right method and path, with Accept-Language', () async {
      final seen = <String>[];
      await withHttp((req) async {
        seen.add('${req.method} ${req.url.path} ${req.headers['Accept-Language']}');
        if (req.method == 'DELETE') return http.Response('', 204);
        return http.Response(jsonEncode(ownJson()), req.method == 'POST' ? 201 : 200);
      }, () async {
        expect((await ApiClient.createOwnReceipt({'kind': 'amount'})).isOwn, isTrue);
        await ApiClient.updateOwnReceipt('o1', {'kind': 'amount'});
        await ApiClient.deleteOwnReceipt('o1');
      });
      expect(seen, ['POST /api/user/receipts en', 'PATCH /api/user/receipts/o1 en', 'DELETE /api/user/receipts/o1 en']);
    });

    test('a 429 with a code becomes an ApiException with status and code', () async {
      await withHttp((_) async => http.Response(jsonEncode({'error': 'cap', 'code': 'cap_day'}), 429), () async {
        await expectLater(ApiClient.createOwnReceipt({}), throwsA(isA<ApiException>()
            .having((e) => e.statusCode, 'status', 429).having((e) => e.code, 'code', 'cap_day')
            .having((e) => e.isNoConnection, 'isNoConnection', false)));
      });
    });

    test('a socket error is isNoConnection with apiUnreachable, in the current language', () async {
      LocaleProvider.currentCode = 'ar';
      addTearDown(() => LocaleProvider.currentCode = 'en');
      await withHttp((_) async => throw const SocketExceptionLike(), () async {
        await expectLater(ApiClient.deleteOwnReceipt('o1'), throwsA(isA<ApiException>()
            .having((e) => e.isNoConnection, 'isNoConnection', true)
            .having((e) => e.message, 'message', arStrings.apiUnreachable)));
      });
    });

    testWidgets('a request that never answers is isNoConnection with apiWaking', (tester) async {
      final never = Completer<http.Response>();
      Object? error;
      await withHttp((_) => never.future, () async {
        ApiClient.createOwnReceipt({}).then<void>((_) {}, onError: (Object e) {
          error = e;
        });
        await tester.pump(const Duration(seconds: 16));
      });
      expect(error, isA<ApiException>().having((e) => e.isNoConnection, 'isNoConnection', true)
          .having((e) => e.message, 'message', enStrings.apiWaking));
    });

    test('scanReceipt sends the raw JPEG and parses code; F3b no bytes in the error', () async {
      final bytes = Uint8List.fromList([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
      late http.Request sent;
      await withHttp((req) async {
        sent = req;
        return http.Response(jsonEncode({'error': 'busy', 'code': 'ai_busy'}), 503);
      }, () async {
        await expectLater(ApiClient.scanReceipt(bytes),
            throwsA(isA<ApiException>().having((e) => e.code, 'code', 'ai_busy')));
      });
      expect(sent.url.path, '/api/ai/receipt-scan');
      expect(sent.headers['Content-Type'], startsWith('image/jpeg'));
      expect(sent.bodyBytes, bytes);
      await withHttp((_) async => http.Response('<html>oops</html>', 500), () async {
        try {
          await ApiClient.scanReceipt(bytes);
          fail('should throw');
        } on ApiException catch (e) {
          expect(e.toString(), isNot(contains(base64Encode(bytes))));
          expect(e.toString(), isNot(contains(String.fromCharCodes(bytes))));
        }
      });
    });
  });

  test('F19 removeReceipt drops the id; a stale generation writes nothing', () async {
    final a = Receipt.fromJson(ownJson(id: 'a'));
    final b = Receipt.fromJson(ownJson(id: 'b'));
    await OfflineCache.saveReceipts([a, b], generation: OfflineCache.generation);
    await OfflineCache.removeReceipt('a', generation: OfflineCache.generation);
    expect((await OfflineCache.loadReceipts())!.map((r) => r.id), ['b']);
    await OfflineCache.removeReceipt('b', generation: OfflineCache.generation - 1);
    expect((await OfflineCache.loadReceipts())!.map((r) => r.id), ['b']);
  });
}

/// Any non-ApiException error from the client counts as "no connection".
class SocketExceptionLike implements Exception {
  const SocketExceptionLike();
}
