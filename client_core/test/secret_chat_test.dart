import 'dart:convert';
import 'package:client_core/client_core.dart';
import 'package:test/test.dart';

void main() {
  test(
    'AES-GCM roundtrip uses independent nonces and binds ciphertext to its room',
    () async {
      final a = SecretChat(MemoryKeyValueStore(), 'alice');
      final b = SecretChat(MemoryKeyValueStore(), 'bob');
      final key = await a.createKey('room');
      await b.importKey('room', key);
      final first = await a.encrypt('room', 'ข้อมูลทดสอบ'),
          second = await a.encrypt('room', 'ข้อมูลทดสอบ');
      expect(first, startsWith('enc:v1:'));
      expect(first, isNot(contains('ข้อมูลทดสอบ')));
      expect(first, isNot(second));
      expect(await b.decrypt('room', first), 'ข้อมูลทดสอบ');
      await b.importKey('other-room', key);
      expect(await b.decrypt('other-room', first), contains('ถอดรหัสไม่ได้'));
      final bytes = base64Url.decode(first.substring(7));
      bytes[15] ^= 1;
      expect(
        await b.decrypt('room', 'enc:v1:${base64UrlEncode(bytes)}'),
        contains('ถอดรหัสไม่ได้'),
      );
      await b.createKey('room');
      expect(await b.decrypt('room', first), contains('ถอดรหัสไม่ได้'));
    },
  );
  test(
    'keys are isolated by account, unknown keys do not expose ciphertext',
    () async {
      final kv = MemoryKeyValueStore();
      final a = SecretChat(kv, 'server|alice'),
          b = SecretChat(kv, 'server|bob');
      await a.createKey('room');
      final encrypted = await a.encrypt('room', 'hello');
      expect(await b.exportKey('room'), isNull);
      expect(await b.decrypt('room', encrypted), contains('นำเข้ากุญแจ'));
      await expectLater(b.importKey('room', 'bad-key'), throwsFormatException);
    },
  );
}
