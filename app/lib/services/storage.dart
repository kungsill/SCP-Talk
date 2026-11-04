import 'dart:convert';

import 'package:client_core/client_core.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Login session in the OS secure store (Android Keystore / Windows Credential Manager).
class SecureSessionStore implements SessionStore {
  static const _key = 'scp_session';
  final _storage = const FlutterSecureStorage();

  @override
  Future<StoredSession?> load() async {
    try {
      final raw = await _storage.read(key: _key);
      if (raw == null) return null;
      return StoredSession.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> save(StoredSession s) => _storage.write(key: _key, value: jsonEncode(s.toJson()));

  @override
  Future<void> clear() => _storage.delete(key: _key);
}

class PrefsKeyValueStore implements KeyValueStore {
  final SharedPreferences prefs;
  PrefsKeyValueStore(this.prefs);
  @override
  Future<String?> get(String key) async => prefs.getString(key);
  @override
  Future<void> set(String key, String? value) async {
    if (value == null) {
      await prefs.remove(key);
    } else {
      await prefs.setString(key, value);
    }
  }
}

class SecureKeyValueStore implements KeyValueStore {
  final _storage = const FlutterSecureStorage();
  @override
  Future<String?> get(String key) => _storage.read(key: key);
  @override
  Future<void> set(String key, String? value) => value == null ? _storage.delete(key: key) : _storage.write(key: key, value: value);
}
