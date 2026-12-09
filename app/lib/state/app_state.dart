import 'dart:async';
import 'dart:io';

import 'package:client_core/client_core.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:local_auth/local_auth.dart';

import '../ui/avatar_photos.dart';
import '../ui/chat_fun.dart';
import '../services/notifier.dart';
import '../services/storage.dart';
import '../services/push_service.dart';
import '../services/web_bridge.dart';

enum AppStatus { starting, loggedOut, locked, mustChangePassword, noOrg, ready }

/// Top-level application state: session, organization, chat engine.
class AppState extends ChangeNotifier {
  final SharedPreferences prefs;
  final Notifier notifier;
  final SessionStore sessionStore;

  AppState({required this.prefs, required this.notifier, SessionStore? sessionStore}) : sessionStore = sessionStore ?? SecureSessionStore() {
    // Profile pictures load through whichever API is signed in at the time.
    AvatarPhotos.fetch = (userId) => api.avatarBytes(userId);
    Stickers.source = () => api;
    Stickers.orgOf = () => org?.id;
  }

  static const defaultServer = String.fromEnvironment('SCP_SERVER', defaultValue: '');

  AppStatus status = AppStatus.starting;
  late ScpApi api;
  /// Sign-in for website pages shown inside the app (workbench, docs tab).
  late final webBridge = WebBridge((next) => api.webHandoff(next));
  RealtimeClient? rt;
  ChatEngine? engine;
  SecretChat? secrets;
  final push = PushService();
  String? pendingPushTarget;
  final _localAuth = LocalAuthentication();
  String get _lockKey => 'device-lock.${api.baseUrl}|${api.me?.id}';
  bool get deviceLockEnabled => prefs.getBool(_lockKey) ?? false;
  Future<void> setDeviceLock(bool value) async {
    if (!await _localAuth.isDeviceSupported()) throw StateError('อุปกรณ์นี้ยังไม่ได้ตั้งค่าการปลดล็อก');
    if (!await _localAuth.authenticate(localizedReason: 'ยืนยันตัวตนเพื่อตั้งค่าล็อก SCP Talk', options: const AuthenticationOptions(stickyAuth: true))) return;
    await prefs.setBool(_lockKey,value); notifyListeners();
  }
  Future<void> unlock() async {
    if (!await _localAuth.authenticate(localizedReason: 'ปลดล็อก SCP Talk', options: const AuthenticationOptions(stickyAuth: true))) return;
    await _afterLogin();
  }
  List<Org> orgs = [];
  Org? org;
  List<Member> members = [];
  Map<String, dynamic>? serverInfo;
  String? startupError;
  bool appInForeground = true;

  final List<StreamSubscription> _subs = [];
  final List<StreamSubscription> _engineSubs = [];

  /// Navigation requests (e.g. tapping a notification) consumed by the home page.
  final navRequests = StreamController<String>.broadcast();

  String get serverUrl => prefs.getString('server_url') ?? defaultServer;
  String get platformName => Platform.isAndroid ? 'android' : (Platform.isWindows ? 'windows' : Platform.operatingSystem); // 'ios' on iPhone
  User? get me => api.me;
  RtState get connection => rt?.state ?? RtState.offline;

  String get _deviceName {
    try {
      return '${Platform.isAndroid ? 'Android' : (Platform.isIOS ? 'iPhone' : 'Windows')} · ${Platform.localHostname}';
    } catch (_) {
      return platformName;
    }
  }

  Future<void> init() async {
    api = ScpApi(baseUrl: serverUrl, store: sessionStore, platform: platformName, deviceName: _deviceName);
    _subs.add(api.onAuthLost.listen((_) => _onAuthLost()));
    _subs.add(notifier.taps.listen(navRequests.add));
    await push.init(navRequests.add, server: api.baseUrl);
    pendingPushTarget = push.initialTarget;
    _subs.add(Connectivity().onConnectivityChanged.listen((r) {
      if (!r.contains(ConnectivityResult.none)) rt?.nudge();
    }));
    await resumeSession();
  }

  /// Opens the saved session, if any, at app start.
  Future<void> resumeSession() async {
    if (await api.restore()) {
      if(deviceLockEnabled) { status = AppStatus.locked; notifyListeners(); }
      else {
        try {
          await _afterLogin();
        } on ApiException catch (e) {
          // The server no longer accepts this session: show login, never a blank start.
          // (ScpApi's onAuthLost already ran the sign-out clean-up.)
          if (e.status != 401) rethrow;
          _resetSessionState();
          startupError = 'เซสชันหมดอายุหรือถูกยกเลิก กรุณาเข้าสู่ระบบอีกครั้ง';
          notifyListeners();
        }
      }
    } else {
      status = AppStatus.loggedOut;
      notifyListeners();
    }
  }

  Future<void> setServer(String url) async {
    final u = normalizeServerUrl(url);
    await prefs.setString('server_url', u);
    api.baseUrl = u;
  }

  Future<Map<String, dynamic>> checkServer(String url) async {
    await setServer(url);
    serverInfo = await api.serverInfo();
    return serverInfo!;
  }

  Future<void> login(String server, String email, String password, {String code = ''}) async {
    await setServer(server);
    await api.login(email.trim(), password, code: code);
    await _afterLogin();
  }

  Future<void> register(String server, {required String email, required String password, required String name, String? inviteCode}) async {
    await setServer(server);
    await api.register(email: email.trim(), password: password, displayName: name.trim(), inviteCode: inviteCode?.trim());
    await _afterLogin();
  }

  Future<void> _afterLogin() async {
    // Imported staff set their own password before anything else; a restored
    // session may only learn that from the server's refusal.
    if (api.me?.mustChangePassword == true) return _needPasswordChange();
    try {
      await _openSession();
    } on ApiException catch (e) {
      if (e.code != 'password_change_required') rethrow;
      _needPasswordChange();
    }
  }

  void _needPasswordChange() {
    status = AppStatus.mustChangePassword;
    notifyListeners();
  }

  /// Replaces the temporary staff password, then opens the app.
  Future<void> changeInitialPassword(String current, String next) async {
    await api.changePassword(current, next);
    await api.getMe();
    await _afterLogin();
  }

  Future<void> _openSession() async {
    await push.bind(api);
    try {
      orgs = await api.orgs();
    } on NetworkException catch (e) {
      // Offline start with a saved session: open with what we have, sync later.
      startupError = e.toString();
    }
    final saved = prefs.getString('org_id');
    org = orgs.where((o) => o.id == saved).firstOrNull ?? orgs.firstOrNull;
    await _startEngine();
    if (orgs.isEmpty && startupError == null) {
      status = AppStatus.noOrg;
    } else {
      status = AppStatus.ready;
      unawaited(refreshMembers());
    }
    notifyListeners();
  }

  Future<void> finishAlternativeLogin() => _afterLogin();

  Future<void> _startEngine() async {
    await _stopEngine();
    final r = RealtimeClient(api);
    secrets = SecretChat(SecureKeyValueStore(), '${api.baseUrl}|${api.me!.id}');
    final e = ChatEngine(api, r, PrefsKeyValueStore(prefs), secretChat: secrets);
    rt = r;
    engine = e;
    _engineSubs.add(e.changes.listen((_) => notifyListeners()));
    _engineSubs.add(e.incoming.listen(_onIncoming));
    _engineSubs.add(e.notifications.listen((n) {
      if (e.quietNow) return; // "do not disturb" / "in a meeting": it waits in the list
      final target = n.data['conversationId'] != null ? 'conv:${n.data['conversationId']}' : (n.data['meetingId'] != null ? 'meeting:${n.data['meetingId']}' : 'notifications');
      notifier.show(n.title, n.body, channel: 'alerts', payload: target);
    }));
    _engineSubs.add(r.states.listen((s) {
      if (s == RtState.online && status == AppStatus.ready && startupError != null) {
        startupError = null;
        unawaited(reloadOrgs());
      }
      notifyListeners();
    }));
    try {
      await e.start();
    } catch (err) {
      startupError = '$err';
    }
  }

  /// Does a new message get a notification from this app? Not while "do not
  /// disturb" or "in a meeting" is on (DING included), not in a muted chat
  /// (unless DING), not in the chat open on screen.
  bool notifiesFor(Message m) {
    final e = engine;
    if (e == null || e.quietNow) return false;
    final conv = e.conversations[m.conversationId];
    if (conv?.muted == true && !m.ding) return false;
    if (appInForeground && e.activeConversationId == m.conversationId && !m.ding) return false;
    return true;
  }

  void _onIncoming(Message m) {
    final e = engine;
    if (e == null || !notifiesFor(m)) return;
    final conv = e.conversations[m.conversationId];
    final title = conv == null || !conv.isGroup ? m.senderName : '${conv.name} · ${m.senderName}';
    final body = m.body.startsWith('enc:v1:') ? '🔒 ข้อความเข้ารหัส' : switch (m.type) {
      'file' => '📎 ${m.file?.name ?? 'ไฟล์'}',
      'image' => '🖼️ รูปภาพ',
      'sticker' => 'ส่งสติกเกอร์',
      _ => m.body,
    };
    notifier.show(m.ding ? 'ข้อความด่วน · $title' : title, body, channel: m.ding ? 'ding' : 'messages', payload: 'conv:${m.conversationId}');
  }

  Future<void> _stopEngine() async {
    for (final s in _engineSubs) {
      await s.cancel();
    }
    _engineSubs.clear();
    final e = engine;
    engine = null;
    rt = null;
    await e?.dispose();
  }

  Future<void> reloadOrgs() async {
    orgs = await api.orgs();
    org = orgs.where((o) => o.id == org?.id).firstOrNull ?? orgs.firstOrNull;
    status = orgs.isEmpty ? AppStatus.noOrg : AppStatus.ready;
    notifyListeners();
    await refreshMembers();
  }

  Future<void> selectOrg(Org o) async {
    org = o;
    await prefs.setString('org_id', o.id);
    notifyListeners();
    await refreshMembers();
  }

  Future<void> createOrg(String name) async {
    final o = await api.createOrg(name);
    await prefs.setString('org_id', o.id);
    org = o;
    await reloadOrgs();
  }

  Future<void> joinOrg(String code) async {
    final o = await api.joinOrg(code);
    await prefs.setString('org_id', o.id);
    org = o;
    await reloadOrgs();
    await engine?.resync();
  }

  Future<void> refreshMembers() async {
    final o = org;
    if (o == null) return;
    try {
      members = await api.members(o.id);
      notifyListeners();
    } catch (_) {}
  }

  bool isOnline(String userId) => engine?.onlineUsers.contains(userId) == true || members.any((m) => m.userId == userId && m.online);

  Member? memberById(String id) => members.where((m) => m.userId == id).firstOrNull;

  Future<Conversation> openDirect(String userId) async {
    final c = await api.openDirect(userId);
    engine?.adopt(c);
    return c;
  }

  Future<void> logout() async {
    await push.unbind();
    await _stopEngine();
    await webBridge.signOut();
    await api.logout();
    _resetSessionState();
  }

  void _onAuthLost() {
    unawaited(_stopEngine());
    unawaited(webBridge.signOut());
    _resetSessionState();
    startupError = 'เซสชันหมดอายุหรือถูกยกเลิก กรุณาเข้าสู่ระบบอีกครั้ง';
  }

  /// Sets my profile picture from a photo (cropped to a square first).
  Future<void> setAvatar(List<int> squarePng) async {
    await api.setAvatar(squarePng);
    notifyListeners();
  }

  Future<void> removeAvatar() async {
    await api.removeAvatar();
    notifyListeners();
  }

  void _resetSessionState() {
    AvatarPhotos.reset();
    Stickers.reset();
    secrets = null;
    orgs = [];
    org = null;
    members = [];
    status = AppStatus.loggedOut;
    notifyListeners();
  }

  void setForeground(bool fg) {
    appInForeground = fg;
    if (fg) rt?.nudge();
  }

  @override
  void dispose() {
    push.dispose();
    for (final s in _subs) {
      s.cancel();
    }
    _stopEngine();
    navRequests.close();
    super.dispose();
  }
}
