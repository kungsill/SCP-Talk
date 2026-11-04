import 'dart:convert';
import 'package:cryptography/cryptography.dart';
import 'engine.dart';

/// Keys are exchanged outside the server and persisted by the app's OS secure store.
/// A group key protects text content; participant identities/metadata remain visible.
class SecretChat {
  final KeyValueStore store;
  final String accountScope;
  final _cipher = AesGcm.with256bits();
  SecretChat(this.store, this.accountScope);
  String _key(String conv) => 'secret.v1.$accountScope.$conv';
  Future<String> createKey(String conv) async {
    final key = base64UrlEncode(
      await (await _cipher.newSecretKey()).extractBytes(),
    );
    await importKey(conv, key);
    return key;
  }

  Future<void> importKey(String conv, String key) async {
    if (base64Url.decode(key.trim()).length != 32) {
      throw const FormatException('กุญแจต้องมี 32 ไบต์');
    }
    await store.set(_key(conv), key.trim());
  }

  Future<String?> exportKey(String conv) => store.get(_key(conv));
  Future<String> encrypt(String conv, String text) async {
    final key = await exportKey(conv);
    if (key == null) throw StateError('กรุณานำเข้ากุญแจของห้องก่อนส่งข้อความ');
    final box = await _cipher.encrypt(
      utf8.encode(text),
      secretKey: SecretKey(base64Url.decode(key)),
      aad: utf8.encode(conv),
    );
    return 'enc:v1:${base64UrlEncode(box.concatenation())}';
  }

  Future<String> decrypt(String conv, String body) async {
    if (!body.startsWith('enc:v1:')) return body;
    final key = await exportKey(conv);
    if (key == null) return '🔒 ต้องนำเข้ากุญแจของห้องเพื่ออ่านข้อความ';
    try {
      final box = SecretBox.fromConcatenation(
        base64Url.decode(body.substring(7)),
        nonceLength: 12,
        macLength: 16,
      );
      final bytes = await _cipher.decrypt(
        box,
        secretKey: SecretKey(base64Url.decode(key)),
        aad: utf8.encode(conv),
      );
      return utf8.decode(bytes);
    } catch (_) {
      return '🔒 ถอดรหัสไม่ได้ กุญแจไม่ตรงกันหรือข้อความเปลี่ยนแปลง';
    }
  }
}
