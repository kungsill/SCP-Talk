import 'dart:convert';

import 'package:client_core/client_core.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:test/test.dart';

ScpApi api(http.Client c) => ScpApi(baseUrl: 'http://s', store: MemorySessionStore(), platform: 'android', deviceName: 't', client: c);

void main() {
  test('androidRelease returns the manifest', () async {
    final c = MockClient((req) async {
      expect(req.url.path, '/api/v1/app/android');
      return http.Response(jsonEncode({'versionCode': 40, 'url': '/api/v1/app/android/apk'}), 200);
    });
    expect((await api(c).androidRelease())!['versionCode'], 40);
  });
  test('androidRelease is null when nothing is published', () async {
    final c = MockClient((req) async => http.Response(jsonEncode({'error': {'code': 'no_release', 'message': 'x'}}), 404));
    expect(await api(c).androidRelease(), isNull);
  });
  test('androidRelease still reports other failures', () async {
    final c = MockClient((req) async => http.Response('', 500));
    expect(api(c).androidRelease(), throwsA(isA<ApiException>()));
  });
}
