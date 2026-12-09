import 'dart:async';
import 'dart:io';
import 'package:client_core/client_core.dart';
import 'package:flutter/services.dart';

const _apiKey = String.fromEnvironment('SCP_FIREBASE_API_KEY');
const _appId = String.fromEnvironment('SCP_FIREBASE_APP_ID');
const _sender = String.fromEnvironment('SCP_FIREBASE_SENDER_ID');
const _project = String.fromEnvironment('SCP_FIREBASE_PROJECT_ID');

/// What the iPhone's own call screen (CallKit) did: started ringing for a
/// call, or the person hung up there.
typedef CallKitEvent = ({String event, String callId});

class PushService {
  bool ready = false;
  String? initialTarget;
  String? _token;
  String? _voip; // iPhone: the token that rings calls with CallKit
  ScpApi? _api;
  static const _channel = MethodChannel('th.scp.talk/push');
  final callKit = StreamController<CallKitEvent>.broadcast();

  Future<void> init(void Function(String) onTap, {String server = ''}) async {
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
        'server': server,
      });
      initialTarget = await _channel.invokeMethod<String>('initialTarget');
      _channel.setMethodCallHandler((call) async {
        if (call.method == 'opened' && call.arguments is String) {
          onTap(call.arguments as String);
        }
        if (call.method == 'token' && call.arguments is String) {
          final token = call.arguments as String;
          if (token.startsWith('voip:')) {
            _voip = token;
          } else {
            _token = token;
          }
          try {
            await _api?.registerPushToken(token);
          } catch (_) {}
        }
        if ((call.method == 'ringing' || call.method == 'hangup') && call.arguments is String) {
          callKit.add((event: call.method, callId: call.arguments as String));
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
      if (Platform.isIOS) {
        _voip = await _channel.invokeMethod<String>('getVoipToken');
        if (_voip != null) await api.registerPushToken(_voip!);
      }
      _token = await _channel.invokeMethod<String>('getToken');
      if (_token != null) await api.registerPushToken(_token!);
    } catch (_) {}
  }

  /// iPhone: the app's call screen is open for this call (the phone's call
  /// screen keeps showing it until [endCallKit]).
  Future<void> callShown(String callId) => _callKit('callShown', callId);

  /// iPhone: take the call off the phone's own call screen, telling no one
  /// (the app answered, declined or hung up itself).
  Future<void> endCallKit(String callId) => _callKit('endCall', callId);

  Future<void> _callKit(String method, String callId) async {
    if (!ready || !Platform.isIOS) return;
    try {
      await _channel.invokeMethod(method, callId);
    } catch (_) {}
  }

  Future<void> unbind() async {
    final api = _api;
    _api = null;
    if (!ready) return;
    try {
      if (_token != null) await api?.removePushToken(_token!);
      if (_voip != null) await api?.removePushToken(_voip!);
    } catch (_) {}
    try {
      await _channel.invokeMethod('deleteToken');
    } catch (_) {}
    _token = null;
    _voip = null;
  }

  void dispose() {
    if (Platform.isAndroid || Platform.isIOS) _channel.setMethodCallHandler(null);
    callKit.close();
  }
}
