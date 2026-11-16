import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:scp_talk/services/app_update.dart';
import 'package:scp_talk/ui/update_prompt.dart';

void main() {
  final apk = utf8.encode('PK fake apk');
  final sum = sha256.convert(apk).toString();
  final json = {'versionCode': 40, 'versionName': '1.0.0', 'sha256': sum, 'size': apk.length, 'notes': 'ใหม่', 'url': '/api/v1/app/android/apk'};

  group('AppRelease', () {
    test('parses the server manifest', () {
      final r = AppRelease.fromJson(json)!;
      expect(r.versionCode, 40);
      expect(r.versionName, '1.0.0');
      expect(r.sha256, sum);
      expect(r.size, apk.length);
      expect(r.notes, 'ใหม่');
      expect(r.url, '/api/v1/app/android/apk');
    });
    test('no release or a broken one is null', () {
      expect(AppRelease.fromJson(null), isNull);
      expect(AppRelease.fromJson({'versionName': 'x'}), isNull);
    });
    test('is newer only with a higher build number', () {
      final r = AppRelease.fromJson(json)!;
      expect(r.newerThan(39), isTrue);
      expect(r.newerThan(40), isFalse);
      expect(r.newerThan(41), isFalse);
    });
  });

  group('downloadVerified', () {
    late Directory dir;
    setUp(() => dir = Directory.systemTemp.createTempSync('scp-update'));
    tearDown(() => dir.deleteSync(recursive: true));

    test('saves the file when the checksum matches', () async {
      final progress = <int>[];
      final client = MockClient.streaming((req, _) async => http.StreamedResponse(Stream.value(apk), 200, contentLength: apk.length));
      final f = await downloadVerified(client, Uri.parse('http://s/api/v1/app/android/apk'), sum, File('${dir.path}/u.apk'), onProgress: (got, _) => progress.add(got));
      expect(await f.readAsBytes(), apk);
      expect(progress.last, apk.length);
    });
    test('deletes the file and throws when the checksum differs', () async {
      final client = MockClient.streaming((req, _) async => http.StreamedResponse(Stream.value(utf8.encode('tampered')), 200));
      final dest = File('${dir.path}/u.apk');
      await expectLater(downloadVerified(client, Uri.parse('http://s/x'), sum, dest), throwsA(isA<UpdateFailed>()));
      expect(dest.existsSync(), isFalse);
    });
    test('throws on an HTTP error', () async {
      final client = MockClient.streaming((req, _) async => http.StreamedResponse(const Stream.empty(), 404));
      final dest = File('${dir.path}/u.apk');
      await expectLater(downloadVerified(client, Uri.parse('http://s/x'), sum, dest), throwsA(isA<UpdateFailed>()));
      expect(dest.existsSync(), isFalse);
    });
  });

  group('update dialog', () {
    testWidgets('offers a newer build and installs it', (t) async {
      AppRelease? installed;
      final u = Updater(fetch: () async => _rel(41), currentBuild: () async => 40, install: (r, p) async {
        p(1);
        installed = r;
      });
      await t.pumpWidget(_host((ctx) => checkForUpdate(ctx, u)));
      await t.tap(find.text('go'));
      await t.pumpAndSettle();
      expect(find.text('มีรุ่นใหม่'), findsOneWidget);
      expect(find.textContaining('สแกนหน้า'), findsOneWidget);
      await t.tap(find.text('อัปเดต'));
      await t.pumpAndSettle();
      expect(installed?.versionCode, 41);
      expect(find.text('มีรุ่นใหม่'), findsNothing);
    });
    testWidgets('later closes without installing', (t) async {
      var installs = 0;
      final u = Updater(fetch: () async => _rel(41), currentBuild: () async => 40, install: (r, p) async => installs++);
      await t.pumpWidget(_host((ctx) => checkForUpdate(ctx, u)));
      await t.tap(find.text('go'));
      await t.pumpAndSettle();
      await t.tap(find.text('ภายหลัง'));
      await t.pumpAndSettle();
      expect(installs, 0);
      expect(find.text('มีรุ่นใหม่'), findsNothing);
    });
    testWidgets('same build: silent at startup, says up to date when asked', (t) async {
      final u = Updater(fetch: () async => _rel(40), currentBuild: () async => 40, install: (r, p) async {});
      var manual = false;
      await t.pumpWidget(_host((ctx) => checkForUpdate(ctx, u, manual: manual)));
      await t.tap(find.text('go'));
      await t.pumpAndSettle();
      expect(find.text('มีรุ่นใหม่'), findsNothing);
      expect(find.text('ใช้รุ่นล่าสุดแล้ว'), findsNothing);
      manual = true;
      await t.tap(find.text('go'));
      await t.pumpAndSettle();
      expect(find.text('ใช้รุ่นล่าสุดแล้ว'), findsOneWidget);
    });
    testWidgets('an unreachable server is silent at startup', (t) async {
      final u = Updater(fetch: () async => throw Exception('offline'), currentBuild: () async => 40, install: (r, p) async {});
      await t.pumpWidget(_host((ctx) => checkForUpdate(ctx, u)));
      await t.tap(find.text('go'));
      await t.pumpAndSettle();
      expect(find.byType(AlertDialog), findsNothing);
      expect(find.byType(SnackBar), findsNothing);
    });
    testWidgets('a failed download says so', (t) async {
      final u = Updater(fetch: () async => _rel(41), currentBuild: () async => 40, install: (r, p) async => throw UpdateFailed('ไฟล์ไม่ถูกต้อง ลองใหม่อีกครั้ง'));
      await t.pumpWidget(_host((ctx) => checkForUpdate(ctx, u)));
      await t.tap(find.text('go'));
      await t.pumpAndSettle();
      await t.tap(find.text('อัปเดต'));
      await t.pumpAndSettle();
      expect(find.text('ไฟล์ไม่ถูกต้อง ลองใหม่อีกครั้ง'), findsOneWidget);
    });
  });

}

// ---- update dialog ----
Widget _host(void Function(BuildContext) onReady) => MaterialApp(
      home: Scaffold(body: Builder(builder: (ctx) => TextButton(onPressed: () => onReady(ctx), child: const Text('go')))),
    );

AppRelease _rel(int code) => AppRelease(versionCode: code, versionName: '1.0.0', sha256: 'ab', size: 30 * 1024 * 1024, notes: 'สแกนหน้า', url: '/api/v1/app/android/apk');

