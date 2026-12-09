import 'dart:io';
import 'package:client_core/client_core.dart';
import 'package:flutter/services.dart';

const _apiKey = String.fromEnvironment('SCP_FIREBASE_API_KEY');
const _appId = String.fromEnvironment('SCP_FIREBASE_APP_ID');
const _sender = String.fromEnvironment('SCP_FIREBASE_SENDER_ID');
const _project = String.fromEnvironment('SCP_FIREBASE_PROJECT_ID');

class PushService {
  bool ready = false;
  String? initialTarget;
  String? _token;
  ScpApi? _api;
  static const _channel = MethodChannel('th.scp.talk/push');

  Future<void> init(void Function(String) onTap) async {
    // Android through Firebase (needs its settings); iPhone through Apple directly.
    if (!(Platform.isAndroid || Platform.isIOS) ||
        (Platform.isAndroid && [_apiKey, _appId, _sender, _project].any((s) => s.isEmpty))) {
      return;
    }
    try {
      await _channel.invokeMethod('initialize', {
        'apiKey': _apiKey,
        'appId': _appId,
        'senderId': _sender,
        'projectId': _project,
      });
      initialTarget = await _channel.invokeMethod<String>('initialTarget');
      _channel.setMethodCallHandler((call) async {
        if (call.method == 'opened' && call.arguments is String) {
          onTap(call.arguments as String);
        }
        if (call.method == 'token' && call.arguments is String) {
          _token = call.arguments as String;
          try {
            await _api?.registerPushToken(_token!);
          } catch (_) {}
        }
      });
      ready = true;
    } catch (_) {
      ready = false;
    }
  }

  Future<void> bind(ScpApi api) async {
    _api = api;
    if (!ready) return;
    try {
      _token = await _channel.invokeMethod<String>('getToken');
      if (_token != null) await api.registerPushToken(_token!);
    } catch (_) {}
  }

  Future<void> unbind() async {
    final api = _api;
    _api = null;
    if (!ready) return;
    try {
      if (_token != null) await api?.removePushToken(_token!);
    } catch (_) {}
    try {
      await _channel.invokeMethod('deleteToken');
    } catch (_) {}
    _token = null;
  }

  void dispose() {
    if (Platform.isAndroid || Platform.isIOS) _channel.setMethodCallHandler(null);
  }
}
