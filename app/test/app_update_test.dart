import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:scp_talk/services/app_update.dart';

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
}
