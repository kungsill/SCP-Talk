import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'api.dart';

enum RtState { offline, connecting, online }

class RealtimeEvent {
  final String type;
  final Map<String, dynamic> data;
  RealtimeEvent(this.type, this.data);
}

/// WebSocket client with automatic reconnection (exponential backoff + jitter)
/// and an application-level heartbeat that detects half-open connections
/// (e.g. Wi-Fi dropped without a TCP reset).
class RealtimeClient {
  final ScpApi api;
  final Duration heartbeat;
  final Duration staleAfter;
  final Duration maxBackoff;

  RealtimeClient(this.api, {this.heartbeat = const Duration(seconds: 20), this.staleAfter = const Duration(seconds: 50), this.maxBackoff = const Duration(seconds: 30)});

  WebSocket? _ws;
  bool _running = false;
  int _attempt = 0;
  Timer? _retryTimer;
  Timer? _pingTimer;
  DateTime _lastRx = DateTime.now();
  RtState _state = RtState.offline;
  final _rand = Random();
  int _generation = 0;

  final _stateCtl = StreamController<RtState>.broadcast();
  final _eventCtl = StreamController<RealtimeEvent>.broadcast();

  RtState get state => _state;
  Stream<RtState> get states => _stateCtl.stream;
  Stream<RealtimeEvent> get events => _eventCtl.stream;

  void _setState(RtState s) {
    if (_state == s) return;
    _state = s;
    _stateCtl.add(s);
  }

  void start() {
    if (_running) return;
    _running = true;
    _connect();
  }

  Future<void> stop() async {
    _running = false;
    _generation++;
    _retryTimer?.cancel();
    _pingTimer?.cancel();
    final ws = _ws;
    _ws = null;
    await ws?.close(1000);
    _setState(RtState.offline);
  }

  /// Reconnect immediately (e.g. the OS reports the network is back).
  void nudge() {
    if (!_running) return;
    if (_state == RtState.online) {
      // Verify the existing socket is alive.
      send('ping', const {});
      return;
    }
    _retryTimer?.cancel();
    _attempt = 0;
    _connect();
  }

  void send(String type, Map<String, dynamic> data) {
    final ws = _ws;
    if (ws == null || _state != RtState.online) return;
    try {
      ws.add(jsonEncode({'type': type, 'data': data}));
    } catch (_) {}
  }

  Future<void> _connect() async {
    if (!_running || _state == RtState.connecting) return;
    final gen = ++_generation;
    _setState(RtState.connecting);
    try {
      final token = await api.freshAccessToken();
      if (token == null) {
        if (!api.isLoggedIn) {
          // Session gone (logout / revoked). ScpApi.onAuthLost already fired.
          await stop();
          return;
        }
        throw StateError('token refresh failed temporarily');
      }
      final ws = await WebSocket.connect(api.wsUri.toString(), headers: {'Authorization': 'Bearer $token'}).timeout(const Duration(seconds: 10));
      if (!_running || gen != _generation) {
        await ws.close(1000);
        return;
      }
      ws.pingInterval = heartbeat;
      _ws = ws;
      _attempt = 0;
      _lastRx = DateTime.now();
      _setState(RtState.online);
      _startHeartbeat(gen);
      ws.listen(
        (data) {
          _lastRx = DateTime.now();
          if (data is! String) return;
          try {
            final j = jsonDecode(data) as Map<String, dynamic>;
            final type = j['type'] as String? ?? '';
            final d = j['data'] is Map ? (j['data'] as Map).cast<String, dynamic>() : <String, dynamic>{};
            if (type == 'pong') return;
            _eventCtl.add(RealtimeEvent(type, d));
          } catch (_) {}
        },
        onDone: () => _onDisconnected(gen),
        onError: (_) => _onDisconnected(gen),
        cancelOnError: true,
      );
    } catch (e) {
      if (gen != _generation) return;
      _ws = null;
      _setState(RtState.offline);
      // The handshake may have been rejected because the token was revoked or
      // expired: every few attempts, probe with an authenticated call, which
      // refreshes the token or reports auth loss.
      if (_attempt % 3 == 2) {
        try {
          await api.getMe();
        } on ApiException {
          // ignore – onAuthLost is raised by ScpApi when appropriate
        } catch (_) {}
        if (!api.isLoggedIn) {
          await stop();
          return;
        }
      }
      _scheduleReconnect();
    }
  }

  void _startHeartbeat(int gen) {
    _pingTimer?.cancel();
    _pingTimer = Timer.periodic(heartbeat, (_) {
      if (gen != _generation) return;
      if (DateTime.now().difference(_lastRx) > staleAfter) {
        // No traffic at all (not even a pong): the connection is dead.
        _ws?.close(4000, 'stale');
        _onDisconnected(gen);
        return;
      }
      send('ping', const {});
    });
  }

  void _onDisconnected(int gen) {
    if (gen != _generation) return;
    _generation++;
    _pingTimer?.cancel();
    _ws = null;
    _setState(RtState.offline);
    if (_running) _scheduleReconnect();
  }

  void _scheduleReconnect() {
    if (!_running) return;
    _retryTimer?.cancel();
    final base = min(maxBackoff.inMilliseconds, 1000 * pow(2, min(_attempt, 6)).toInt());
    final jitter = 0.8 + _rand.nextDouble() * 0.4;
    _attempt++;
    _retryTimer = Timer(Duration(milliseconds: (base * jitter).round()), _connect);
  }

  Future<void> dispose() async {
    await stop();
    await _stateCtl.close();
    await _eventCtl.close();
  }
}
