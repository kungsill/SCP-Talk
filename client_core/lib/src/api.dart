import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;

import 'models.dart';
import 'status.dart';

class ApiException implements Exception {
  final int status;
  final String code;
  final String message;
  ApiException(this.status, this.code, this.message);
  @override
  String toString() => message;
}

/// Thrown when the server cannot be reached (offline, DNS, refused, timeout).
class NetworkException implements Exception {
  final String message;
  NetworkException(this.message);
  @override
  String toString() => 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้: $message';
}

class StoredSession {
  final String serverUrl;
  final String accessToken;
  final String refreshToken;
  final DateTime expiresAt;
  final String sessionId;
  final User user;
  final DateTime issuedAt;
  StoredSession({required this.serverUrl, required this.accessToken, required this.refreshToken, required this.expiresAt, required this.sessionId, required this.user, DateTime? issuedAt})
      : issuedAt = issuedAt ?? DateTime.now();

  /// Refresh this long before expiry: 20% of the token lifetime, at most 30 s.
  Duration get refreshMargin {
    final life = expiresAt.difference(issuedAt);
    final m = life * 0.2;
    return m > const Duration(seconds: 30) ? const Duration(seconds: 30) : m;
  }

  bool get needsRefresh => expiresAt.isBefore(DateTime.now().add(refreshMargin));

  Map<String, dynamic> toJson() => {
        'serverUrl': serverUrl,
        'accessToken': accessToken,
        'refreshToken': refreshToken,
        'expiresAt': expiresAt.millisecondsSinceEpoch,
        'sessionId': sessionId,
        'user': user.toJson(),
        'issuedAt': issuedAt.millisecondsSinceEpoch,
      };
  factory StoredSession.fromJson(Map<String, dynamic> j) => StoredSession(
        serverUrl: j['serverUrl'] as String,
        accessToken: j['accessToken'] as String,
        refreshToken: j['refreshToken'] as String,
        expiresAt: DateTime.fromMillisecondsSinceEpoch(j['expiresAt'] as int),
        sessionId: j['sessionId'] as String,
        user: User.fromJson((j['user'] as Map).cast<String, dynamic>()),
        issuedAt: j['issuedAt'] is int ? DateTime.fromMillisecondsSinceEpoch(j['issuedAt'] as int) : null,
      );
}

/// Persists the login session (secure storage in the app, memory in tests).
abstract class SessionStore {
  Future<StoredSession?> load();
  Future<void> save(StoredSession s);
  Future<void> clear();
}

class MemorySessionStore implements SessionStore {
  StoredSession? _s;
  @override
  Future<StoredSession?> load() async => _s;
  @override
  Future<void> save(StoredSession s) async => _s = s;
  @override
  Future<void> clear() async => _s = null;
}

String normalizeServerUrl(String input) {
  var u = input.trim();
  if (u.isEmpty) return u;
  if (!u.startsWith('http://') && !u.startsWith('https://')) u = 'http://$u';
  while (u.endsWith('/')) {
    u = u.substring(0, u.length - 1);
  }
  return u;
}

typedef Progress = void Function(int sent, int total);

class ScpApi {
  final SessionStore store;
  final String platform;
  final String deviceName;
  final http.Client _http;
  final Duration timeout;

  String _baseUrl;
  StoredSession? _session;
  Future<bool>? _refreshing;
  final _authLost = StreamController<void>.broadcast();

  ScpApi({required String baseUrl, required this.store, required this.platform, required this.deviceName, http.Client? client, this.timeout = const Duration(seconds: 20)})
      : _baseUrl = normalizeServerUrl(baseUrl),
        _http = client ?? http.Client();

  String get baseUrl => _baseUrl;
  set baseUrl(String v) => _baseUrl = normalizeServerUrl(v);
  StoredSession? get session => _session;
  User? get me => _session?.user;
  bool get isLoggedIn => _session != null;

  /// Fires when the refresh token is rejected (revoked / expired) – the app must show login.
  Stream<void> get onAuthLost => _authLost.stream;

  Uri uri(String path, [Map<String, String>? query]) => Uri.parse('$_baseUrl$path').replace(queryParameters: (query == null || query.isEmpty) ? null : query);

  Future<bool> restore() async {
    final s = await store.load();
    if (s == null) return false;
    _session = s;
    _baseUrl = s.serverUrl;
    return true;
  }

  /// Token lifetime from the JWT's own iat/exp, so device clock skew
  /// relative to the server does not matter.
  static Duration? _jwtLifetime(String token) {
    try {
      final parts = token.split('.');
      if (parts.length != 3) return null;
      final payload = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(parts[1])))) as Map;
      final iat = (payload['iat'] as num).toInt();
      final exp = (payload['exp'] as num).toInt();
      return Duration(seconds: exp - iat);
    } catch (_) {
      return null;
    }
  }

  Future<void> _adopt(Map<String, dynamic> j) async {
    final access = j['accessToken'] as String;
    final now = DateTime.now();
    final life = _jwtLifetime(access);
    _session = StoredSession(
      serverUrl: _baseUrl,
      accessToken: access,
      refreshToken: j['refreshToken'] as String,
      issuedAt: now,
      expiresAt: life != null ? now.add(life) : DateTime.fromMillisecondsSinceEpoch((j['expiresAt'] as num).toInt()),
      sessionId: j['sessionId'] as String,
      user: User.fromJson((j['user'] as Map).cast<String, dynamic>()),
    );
    await store.save(_session!);
  }

  // ---------------- core request ----------------

  Future<dynamic> _send(String method, String path, {Object? body, Map<String, String>? query, bool auth = true, bool retried = false}) async {
    if (auth && _session != null && _session!.needsRefresh) {
      await _refresh();
    }
    final req = http.Request(method, uri(path, query));
    req.headers['Accept'] = 'application/json';
    if (body != null) {
      req.headers['Content-Type'] = 'application/json; charset=utf-8';
      req.body = jsonEncode(body);
    }
    if (auth && _session != null) req.headers['Authorization'] = 'Bearer ${_session!.accessToken}';
    http.Response resp;
    try {
      resp = await http.Response.fromStream(await _http.send(req).timeout(timeout));
    } on SocketException catch (e) {
      throw NetworkException(e.message);
    } on TimeoutException {
      throw NetworkException('หมดเวลาเชื่อมต่อ');
    } on http.ClientException catch (e) {
      throw NetworkException(e.message);
    } on HandshakeException catch (e) {
      throw NetworkException('TLS: ${e.message}');
    }
    if (resp.statusCode == 401 && auth && !retried && _session != null) {
      if (await _refresh()) return _send(method, path, body: body, query: query, auth: auth, retried: true);
    }
    return _decode(resp.statusCode, resp.bodyBytes);
  }

  dynamic _decode(int status, List<int> bytes) {
    final text = utf8.decode(bytes, allowMalformed: true);
    dynamic data;
    if (text.isNotEmpty) {
      try {
        data = jsonDecode(text);
      } catch (_) {
        data = null;
      }
    }
    if (status >= 200 && status < 300) return data;
    if (data is Map && data['error'] is Map) {
      final e = data['error'] as Map;
      throw ApiException(status, '${e['code']}', '${e['message']}');
    }
    throw ApiException(status, 'http_$status', 'เซิร์ฟเวอร์ตอบกลับผิดพลาด ($status)');
  }

  /// Single-flight token refresh. Returns false (and signals auth loss) when the session is gone.
  Future<bool> _refresh() {
    return _refreshing ??= () async {
      try {
        final s = _session;
        if (s == null) return false;
        try {
          final j = await _send('POST', '/api/v1/auth/refresh', body: {'refreshToken': s.refreshToken}, auth: false);
          await _adopt((j as Map).cast<String, dynamic>());
          return true;
        } on ApiException catch (e) {
          if (e.status == 401) {
            _session = null;
            await store.clear();
            _authLost.add(null);
          }
          return false;
        }
      } finally {
        _refreshing = null;
      }
    }();
  }

  /// A non-expiring access token for the WebSocket handshake.
  Future<String?> freshAccessToken() async {
    final s = _session;
    if (s == null) return null;
    if (s.needsRefresh) {
      if (!await _refresh()) return null;
    }
    return _session?.accessToken;
  }

  /// Called by the realtime client when the handshake is rejected.
  Future<bool> forceRefresh() => _refresh();

  Uri get wsUri {
    final u = Uri.parse(_baseUrl);
    return u.replace(scheme: u.scheme == 'https' ? 'wss' : 'ws', path: '${u.path}/ws');
  }

  // ---------------- auth ----------------

  Future<Map<String, dynamic>> serverInfo() async => ((await _send('GET', '/api/v1/server-info', auth: false)) as Map).cast<String, dynamic>();

  /// The Android build the server offers for in-app update, or null when none is published.
  Future<Map<String, dynamic>?> androidRelease() async {
    try {
      return ((await _send('GET', '/api/v1/app/android', auth: false)) as Map).cast<String, dynamic>();
    } on ApiException catch (e) {
      if (e.status == 404) return null;
      rethrow;
    }
  }

  Future<User> register({required String email, required String password, required String displayName, String? inviteCode}) async {
    final j = await _send('POST', '/api/v1/auth/register',
        body: {
          'email': email,
          'password': password,
          'displayName': displayName,
          if (inviteCode != null && inviteCode.isNotEmpty) 'inviteCode': inviteCode,
          'platform': platform,
          'deviceName': deviceName,
        },
        auth: false);
    await _adopt((j as Map).cast<String, dynamic>());
    return _session!.user;
  }

  Future<User> login(String email, String password, {String code = ''}) async {
    final j = await _send('POST', '/api/v1/auth/login', body: {'email': email, 'password': password, 'code': code, 'platform': platform, 'deviceName': deviceName}, auth: false);
    await _adopt((j as Map).cast<String, dynamic>());
    return _session!.user;
  }

  Future<void> logout() async {
    try {
      await _send('POST', '/api/v1/auth/logout');
    } catch (_) {
      // Logging out locally must succeed even when offline.
    }
    _session = null;
    await store.clear();
  }

  Future<User> getMe() async {
    final u = User.fromJson(((await _send('GET', '/api/v1/me')) as Map).cast<String, dynamic>());
    if (_session != null) {
      _session = StoredSession(
          serverUrl: _session!.serverUrl,
          accessToken: _session!.accessToken,
          refreshToken: _session!.refreshToken,
          expiresAt: _session!.expiresAt,
          sessionId: _session!.sessionId,
          user: u,
          issuedAt: _session!.issuedAt);
      await store.save(_session!);
    }
    return u;
  }

  Future<User> updateMe({String? displayName, String? phone, String? title}) async {
    await _send('PATCH', '/api/v1/me', body: {
      if (displayName != null) 'displayName': displayName,
      if (phone != null) 'phone': phone,
      if (title != null) 'title': title,
    });
    return getMe();
  }

  /// Sets the profile picture (JPEG, PNG or WebP bytes, at most 2 MB).
  Future<User> setAvatar(List<int> image) async {
    final token = await freshAccessToken();
    final http.Response resp;
    try {
      resp = await _http
          .post(uri('/api/v1/me/avatar'), headers: {'Content-Type': 'application/octet-stream', if (token != null) 'Authorization': 'Bearer $token'}, body: image)
          .timeout(timeout);
    } on SocketException catch (e) {
      throw NetworkException(e.message);
    } on TimeoutException {
      throw NetworkException('หมดเวลาเชื่อมต่อ');
    } on http.ClientException catch (e) {
      throw NetworkException(e.message);
    }
    _decode(resp.statusCode, resp.bodyBytes);
    return getMe();
  }

  Future<User> removeAvatar() async {
    await _send('DELETE', '/api/v1/me/avatar');
    return getMe();
  }

  /// Someone's profile picture bytes (only colleagues may see it).
  Future<List<int>> avatarBytes(String userId) async {
    final token = await freshAccessToken();
    final http.Response resp;
    try {
      resp = await _http.get(uri('/api/v1/users/$userId/avatar'), headers: {if (token != null) 'Authorization': 'Bearer $token'}).timeout(timeout);
    } on SocketException catch (e) {
      throw NetworkException(e.message);
    } on TimeoutException {
      throw NetworkException('หมดเวลาเชื่อมต่อ');
    } on http.ClientException catch (e) {
      throw NetworkException(e.message);
    }
    if (resp.statusCode != 200) _decode(resp.statusCode, resp.bodyBytes);
    return resp.bodyBytes;
  }

  Future<void> changePassword(String current, String next) => _send('POST', '/api/v1/me/password', body: {'currentPassword': current, 'newPassword': next});

  /// My "do not disturb" / "in a meeting" status.
  Future<MyStatus> myStatus() async => MyStatus.fromJson(((await _send('GET', '/api/v1/me/status')) as Map).cast<String, dynamic>());

  /// Sets 'dnd' or 'meeting' until [until] (or until turned off when null); mode '' clears it.
  Future<MyStatus> setMyStatus(String mode, {DateTime? until}) async => MyStatus.fromJson(
      ((await _send('PUT', '/api/v1/me/status', body: {'mode': mode, 'until': mode.isEmpty ? null : until?.millisecondsSinceEpoch})) as Map).cast<String, dynamic>());

  /// Presence of up to 300 people who share an organization with me.
  Future<Map<String, Presence>> presence(List<String> ids) async {
    if (ids.isEmpty) return {};
    final j = ((await _send('GET', '/api/v1/presence', query: {'ids': ids.take(300).join(',')})) as Map).cast<String, dynamic>();
    return {for (final e in j.entries) e.key: Presence.fromJson((e.value as Map).cast<String, dynamic>())};
  }

  Future<List<DeviceSession>> sessions() async =>
      ((await _send('GET', '/api/v1/me/sessions')) as List).map((e) => DeviceSession.fromJson((e as Map).cast<String, dynamic>())).toList();

  Future<void> revokeSession(String id) => _send('DELETE', '/api/v1/me/sessions/$id');

  Future<User> getUser(String id) async => User.fromJson(((await _send('GET', '/api/v1/users/$id')) as Map).cast<String, dynamic>());

  // ---------------- organizations ----------------

  Future<List<Org>> orgs() async => ((await _send('GET', '/api/v1/orgs')) as List).map((e) => Org.fromJson((e as Map).cast<String, dynamic>())).toList();
  Future<Org> createOrg(String name) async => Org.fromJson(((await _send('POST', '/api/v1/orgs', body: {'name': name})) as Map).cast<String, dynamic>());
  Future<Org> joinOrg(String code) async => Org.fromJson(((await _send('POST', '/api/v1/orgs/join', body: {'inviteCode': code})) as Map).cast<String, dynamic>());
  Future<Org> rotateInvite(String orgId) async => Org.fromJson(((await _send('POST', '/api/v1/orgs/$orgId/invite-code')) as Map).cast<String, dynamic>());
  Future<Org> renameOrg(String orgId, String name) async => Org.fromJson(((await _send('PATCH', '/api/v1/orgs/$orgId', body: {'name': name})) as Map).cast<String, dynamic>());
  Future<void> leaveOrg(String orgId) => _send('POST', '/api/v1/orgs/$orgId/leave');

  Future<List<Member>> members(String orgId, {String? q, String? departmentId}) async =>
      ((await _send('GET', '/api/v1/orgs/$orgId/members', query: {if (q != null && q.isNotEmpty) 'q': q, if (departmentId != null) 'departmentId': departmentId}))
              as List)
          .map((e) => Member.fromJson((e as Map).cast<String, dynamic>()))
          .toList();

  Future<void> updateMember(String orgId, String userId, {String? role, String? title, String? departmentId}) => _send('PATCH', '/api/v1/orgs/$orgId/members/$userId', body: {
        if (role != null) 'role': role,
        if (title != null) 'title': title,
        if (departmentId != null) 'departmentId': departmentId,
      });
  Future<void> removeMember(String orgId, String userId) => _send('DELETE', '/api/v1/orgs/$orgId/members/$userId');

  Future<List<Department>> departments(String orgId) async =>
      ((await _send('GET', '/api/v1/orgs/$orgId/departments')) as List).map((e) => Department.fromJson((e as Map).cast<String, dynamic>())).toList();
  Future<void> createDepartment(String orgId, String name) => _send('POST', '/api/v1/orgs/$orgId/departments', body: {'name': name});
  Future<void> deleteDepartment(String orgId, String id) => _send('DELETE', '/api/v1/orgs/$orgId/departments/$id');

  Future<List<AuditEntry>> audit(String orgId) async =>
      ((await _send('GET', '/api/v1/orgs/$orgId/audit')) as List).map((e) => AuditEntry.fromJson((e as Map).cast<String, dynamic>())).toList();

  // ---------------- conversations ----------------

  Future<List<Conversation>> conversations() async =>
      ((await _send('GET', '/api/v1/conversations')) as List).map((e) => Conversation.fromJson((e as Map).cast<String, dynamic>())).toList();
  Future<Conversation> conversation(String id) async => Conversation.fromJson(((await _send('GET', '/api/v1/conversations/$id')) as Map).cast<String, dynamic>());
  Future<Conversation> openDirect(String userId) async =>
      Conversation.fromJson(((await _send('POST', '/api/v1/conversations/direct', body: {'userId': userId})) as Map).cast<String, dynamic>());
  Future<Conversation> createGroup(String orgId, String name, List<String> memberIds, {bool secret = false, int retentionSeconds = 0}) async => Conversation.fromJson(
      ((await _send('POST', '/api/v1/conversations/group', body: {'orgId': orgId, 'name': name, 'memberIds': memberIds, 'secret': secret, 'retentionSeconds': retentionSeconds})) as Map).cast<String, dynamic>());
  Future<Conversation> renameConversation(String id, String name) async =>
      Conversation.fromJson(((await _send('PATCH', '/api/v1/conversations/$id', body: {'name': name})) as Map).cast<String, dynamic>());
  Future<Conversation> addMembers(String id, List<String> userIds) async =>
      Conversation.fromJson(((await _send('POST', '/api/v1/conversations/$id/members', body: {'userIds': userIds})) as Map).cast<String, dynamic>());
  Future<void> removeConvMember(String id, String userId) => _send('DELETE', '/api/v1/conversations/$id/members/$userId');
  Future<void> setConvMemberRole(String id, String userId, String role) => _send('PATCH', '/api/v1/conversations/$id/members/$userId', body: {'role': role});
  Future<void> markRead(String id, int seq) => _send('POST', '/api/v1/conversations/$id/read', body: {'seq': seq});
  Future<void> setMuted(String id, bool muted) => _send('POST', '/api/v1/conversations/$id/mute', body: {'muted': muted});
  Future<Conversation> setRetention(String id, int seconds) async => Conversation.fromJson(((await _send('POST', '/api/v1/conversations/$id/retention', body: {'seconds': seconds})) as Map).cast<String, dynamic>());

  Future<Map<String, dynamic>> securityState() async => ((await _send('GET', '/api/v1/me/security')) as Map).cast<String, dynamic>();
  Future<Map<String, dynamic>> setupMfa(String password) async => ((await _send('POST', '/api/v1/me/mfa/setup', body: {'password': password})) as Map).cast<String, dynamic>();
  Future<List<String>> enableMfa(String code) async => (((await _send('POST', '/api/v1/me/mfa/enable', body: {'code': code})) as Map)['recoveryCodes'] as List).cast<String>();
  Future<void> disableMfa(String password, String code) => _send('POST', '/api/v1/me/mfa/disable', body: {'password': password, 'code': code});
  Future<Map<String, dynamic>> createQrLogin() async => ((await _send('POST', '/api/v1/auth/qr', body: {'deviceName': deviceName, 'platform': platform}, auth: false)) as Map).cast<String, dynamic>();
  Future<bool> pollQrLogin(String id, String pollSecret) async {
    final j = ((await _send('POST', '/api/v1/auth/qr/poll', body: {'id': id, 'pollSecret': pollSecret}, auth: false)) as Map).cast<String, dynamic>();
    if (j['accessToken'] == null) return false;
    await _adopt(j); return true;
  }
  Future<Map<String, dynamic>> inspectQrLogin(String id, String approvalSecret) async => ((await _send('POST', '/api/v1/auth/qr/inspect', body: {'id': id, 'approvalSecret': approvalSecret})) as Map).cast<String, dynamic>();
  Future<void> approveQrLogin(String id, String approvalSecret, String password, String code) => _send('POST', '/api/v1/auth/qr/approve', body: {'id': id, 'approvalSecret': approvalSecret, 'password': password, 'code': code});
  Future<String> requestSms(String phone, {String? password}) async => ((await _send('POST', password == null ? '/api/v1/auth/sms' : '/api/v1/me/phone', body: {'phone': phone, if (password != null) 'password': password}, auth: password != null)) as Map)['challengeId'] as String;
  Future<void> verifySms(String challenge, String code, {bool enroll = false, String mfaCode = ''}) async {
    final j = await _send('POST', enroll ? '/api/v1/me/phone/verify' : '/api/v1/auth/sms/verify', body: {'challengeId': challenge, 'code': code, 'mfaCode': mfaCode, 'platform': platform, 'deviceName': deviceName}, auth: enroll);
    if (!enroll) await _adopt((j as Map).cast<String, dynamic>());
  }
  Future<void> registerPushToken(String token) => _send('POST', '/api/v1/me/push-token', body: {'token': token});
  Future<void> removePushToken(String token) => _send('DELETE', '/api/v1/me/push-token', body: {'token': token});
  Future<List<CalendarEvent>> calendarEvents(DateTime from, DateTime to) async => ((await _send('GET', '/api/v1/calendar', query: {'from': '${from.millisecondsSinceEpoch}', 'to': '${to.millisecondsSinceEpoch}'})) as List).map((e) => CalendarEvent.fromJson((e as Map).cast<String, dynamic>())).toList();
  Future<CalendarEvent> saveCalendar(CalendarEvent e) async => CalendarEvent.fromJson(((await _send(e.id.isEmpty ? 'POST' : 'PUT', '/api/v1/calendar${e.id.isEmpty ? '' : '/${e.id}'}', body: e.toJson())) as Map).cast<String, dynamic>());
  Future<void> deleteCalendar(String id) => _send('DELETE', '/api/v1/calendar/$id');
  Future<List<FileInfo>> orgFiles(String orgId, {String q = ''}) async => ((await _send('GET', '/api/v1/orgs/$orgId/files', query: {'q': q})) as List).map((e) => FileInfo.fromJson((e as Map).cast<String, dynamic>())).toList();
  Future<void> renameOrgFile(String id, String name) => _send('PATCH', '/api/v1/files/$id', body: {'name': name});
  Future<void> deleteOrgFile(String id) => _send('DELETE', '/api/v1/files/$id');
  Future<String> createVideo(String id) async => ((await _send('POST', '/api/v1/meetings/$id/video')) as Map)['url'] as String;

  /// One-time link (valid 60 s) that opens [next] on the SCP Talk website
  /// already signed in as this user. The code travels in the URL fragment.
  Future<Uri> webHandoff(String next) async {
    final j = ((await _send('POST', '/api/v1/web-handoff', body: {'next': next})) as Map).cast<String, dynamic>();
    final url = j['url'] as String?;
    return Uri.parse(url != null && url.isNotEmpty ? url : '$_baseUrl${j['path']}');
  }

  Future<List<Message>> messages(String convId, {int? before, int? after, int limit = 50}) async => ((await _send('GET', '/api/v1/conversations/$convId/messages', query: {
        if (before != null) 'before': '$before',
        if (after != null) 'after': '$after',
        'limit': '$limit',
      })) as List)
          .map((e) => Message.fromJson((e as Map).cast<String, dynamic>()))
          .toList();

  Future<Message> sendMessage(String convId, {required String clientMsgId, String type = 'text', String body = '', String? fileId, String? replyTo, bool ding = false}) async =>
      Message.fromJson(((await _send('POST', '/api/v1/conversations/$convId/messages', body: {
        'clientMsgId': clientMsgId,
        'type': type,
        'body': body,
        'ding': ding,
        if (fileId != null) 'fileId': fileId,
        if (replyTo != null) 'replyTo': replyTo,
      })) as Map)
          .cast<String, dynamic>());

  Future<void> recall(String messageId) => _send('POST', '/api/v1/messages/$messageId/recall');

  /// Sets (or with null removes) my reaction; returns the message with everyone's reactions.
  Future<Message?> react(String messageId, String? emoji) async {
    final r = await _send(emoji == null ? 'DELETE' : 'PUT', '/api/v1/messages/$messageId/reaction', body: emoji == null ? null : {'emoji': emoji});
    return r is Map ? Message.fromJson(r.cast<String, dynamic>()) : null;
  }

  /// Posts an org Drive file into chats as a copy everyone there can open.
  Future<List<Message>> sendDriveFile(String fileId, List<String> to) async =>
      ((await _send('POST', '/api/v1/files/$fileId/send', body: {'to': to})) as List)
          .map((e) => Message.fromJson((e as Map).cast<String, dynamic>())).toList();

  /// The sticker packs the server ships, or null if it has none.
  Future<StickerCatalog?> stickerCatalog() async {
    try {
      final resp = await _http.get(uri('/stickers/catalog.json')).timeout(timeout);
      if (resp.statusCode != 200) return null;
      return StickerCatalog.fromJson((jsonDecode(utf8.decode(resp.bodyBytes)) as Map).cast<String, dynamic>());
    } catch (_) {
      return null;
    }
  }

  Future<List<OrgSticker>> orgStickers(String orgId) async =>
      ((await _send('GET', '/api/v1/orgs/$orgId/stickers')) as List).map((e) => OrgSticker.fromJson((e as Map).cast<String, dynamic>())).toList();

  Future<GifPage> searchGifs(String q, {int offset = 0}) async =>
      GifPage.fromJson(((await _send('GET', '/api/v1/gifs', query: {'q': q, 'offset': '$offset'})) as Map).cast<String, dynamic>());

  /// Sends a GIPHY GIF: the server keeps a copy and posts it as an image.
  Future<Message> sendGif(String convId, String gifId, String clientMsgId) async =>
      Message.fromJson(((await _send('POST', '/api/v1/conversations/$convId/gif', body: {'gifId': gifId, 'clientMsgId': clientMsgId})) as Map).cast<String, dynamic>());

  /// A signed-in picture: an organization sticker or a GIF preview.
  Future<List<int>?> _authedBytes(String path) async {
    try {
      final token = await freshAccessToken();
      final resp = await _http.get(uri(path), headers: {if (token != null) 'Authorization': 'Bearer $token'}).timeout(timeout);
      return resp.statusCode == 200 ? resp.bodyBytes : null;
    } catch (_) {
      return null;
    }
  }

  Future<List<int>?> gifPreviewBytes(String gifId) => _authedBytes('/api/v1/gifs/$gifId/preview');

  /// A sticker picture (public, cacheable) from the server.
  Future<List<int>?> stickerBytes(String id, {bool thumb = false}) async {
    final own = orgStickerId(id);
    if (own != null) return _authedBytes('/api/v1/stickers/$own');
    final path = stickerPath(id, thumb: thumb);
    if (path == null) return null;
    try {
      final resp = await _http.get(uri(path)).timeout(timeout);
      return resp.statusCode == 200 ? resp.bodyBytes : null;
    } catch (_) {
      return null;
    }
  }

  Future<List<Message>> forwardMessage(String id, List<String> to) async =>
      ((await _send('POST', '/api/v1/messages/$id/forward', body: {'to': to})) as List)
          .map((e) => Message.fromJson((e as Map).cast<String, dynamic>())).toList();

  Future<List<Message>> searchMessages(String q, {int limit = 100}) async =>
      ((await _send('GET', '/api/v1/messages/search', query: {'q': q, 'limit': '$limit'})) as List)
          .map((e) => Message.fromJson((e as Map).cast<String, dynamic>())).toList();

  Future<List<Message>> pendingDings(String convId) async =>
      ((await _send('GET', '/api/v1/conversations/$convId/pending-dings')) as List)
          .map((e) => Message.fromJson((e as Map).cast<String, dynamic>())).toList();

  Future<List<DingRecipient>> dingState(String id) async =>
      ((await _send('GET', '/api/v1/messages/$id/ding')) as List)
          .map((e) => DingRecipient.fromJson((e as Map).cast<String, dynamic>())).toList();

  Future<void> ackDing(String id) => _send('POST', '/api/v1/messages/$id/ding-ack');

  // ---------------- files ----------------

  Future<FileInfo> uploadFile(String convId, String filename, Stream<List<int>> data, int length, {Progress? onProgress, String? orgId}) async {
    Future<FileInfo> attempt() async {
      final token = await freshAccessToken();
      final req = http.MultipartRequest('POST', uri('/api/v1/files', {if (orgId != null) 'orgId': orgId else 'conversationId': convId}));
      if (token != null) req.headers['Authorization'] = 'Bearer $token';
      var sent = 0;
      final counted = data.map((chunk) {
        sent += chunk.length;
        onProgress?.call(sent, length);
        return chunk;
      });
      req.files.add(http.MultipartFile('file', counted, length, filename: filename));
      try {
        final resp = await http.Response.fromStream(await _http.send(req).timeout(const Duration(minutes: 30)));
        return FileInfo.fromJson((_decode(resp.statusCode, resp.bodyBytes) as Map).cast<String, dynamic>());
      } on SocketException catch (e) {
        throw NetworkException(e.message);
      } on http.ClientException catch (e) {
        throw NetworkException(e.message);
      } on TimeoutException {
        throw NetworkException('หมดเวลาอัปโหลด');
      }
    }

    return attempt();
  }

  Future<FileInfo> uploadPath(String convId, String path, {Progress? onProgress}) {
    final f = File(path);
    final name = p.basename(path).isEmpty ? 'file' : p.basename(path);
    return uploadFile(convId, name, f.openRead(), f.lengthSync(), onProgress: onProgress);
  }

  Future<FileInfo> uploadBytes(String convId, String filename, List<int> bytes) => uploadFile(convId, filename, Stream.value(bytes), bytes.length);

  /// Downloads a file to [savePath] (written to a temp file first, then renamed).
  Future<File> download(String fileId, String savePath, {Progress? onProgress}) async {
    final token = await freshAccessToken();
    final req = http.Request('GET', uri('/api/v1/files/$fileId'));
    if (token != null) req.headers['Authorization'] = 'Bearer $token';
    http.StreamedResponse resp;
    try {
      resp = await _http.send(req).timeout(timeout);
    } on SocketException catch (e) {
      throw NetworkException(e.message);
    } on http.ClientException catch (e) {
      throw NetworkException(e.message);
    } on TimeoutException {
      throw NetworkException('หมดเวลาเชื่อมต่อ');
    }
    if (resp.statusCode != 200) {
      _decode(resp.statusCode, await resp.stream.toBytes());
    }
    final tmp = File('$savePath.part');
    await tmp.parent.create(recursive: true);
    final sink = tmp.openWrite();
    var got = 0;
    final total = resp.contentLength ?? 0;
    try {
      await for (final chunk in resp.stream) {
        sink.add(chunk);
        got += chunk.length;
        onProgress?.call(got, total);
      }
      await sink.close();
    } catch (e) {
      await sink.close();
      if (await tmp.exists()) await tmp.delete();
      throw NetworkException('ดาวน์โหลดไม่สำเร็จ: $e');
    }
    final dest = File(savePath);
    if (await dest.exists()) await dest.delete();
    return tmp.rename(savePath);
  }

  Future<List<int>> downloadBytes(String fileId) async {
    final token = await freshAccessToken();
    final resp = await _http.get(uri('/api/v1/files/$fileId'), headers: {if (token != null) 'Authorization': 'Bearer $token'}).timeout(timeout);
    if (resp.statusCode != 200) _decode(resp.statusCode, resp.bodyBytes);
    return resp.bodyBytes;
  }

  // ---------------- notifications ----------------

  Future<(List<AppNotification>, int)> notifications({bool unreadOnly = false}) async {
    final j = ((await _send('GET', '/api/v1/notifications', query: {if (unreadOnly) 'unread': '1'})) as Map).cast<String, dynamic>();
    final items = (j['items'] as List).map((e) => AppNotification.fromJson((e as Map).cast<String, dynamic>())).toList();
    return (items, (j['unread'] as num).toInt());
  }

  Future<void> readNotification(String id) => _send('POST', '/api/v1/notifications/$id/read');

  Future<List<Announcement>> announcements(String orgId) async =>
      [for (final a in (await _send('GET', '/api/v1/orgs/$orgId/announcements')) as List) Announcement.fromJson((a as Map).cast<String, dynamic>())];
  // Calls: the call screen itself is the website page /call/<id>.
  Future<ChatCall> startCall(String conversationId, String kind) async =>
      ChatCall.fromJson((((await _send('POST', '/api/v1/conversations/$conversationId/calls', body: {'kind': kind})) as Map)['call'] as Map).cast<String, dynamic>());
  Future<List<ChatCall>> activeCalls() async =>
      [for (final c in (await _send('GET', '/api/v1/calls/active')) as List) ChatCall.fromJson((c as Map).cast<String, dynamic>())];
  Future<ChatCall> call(String id) async => ChatCall.fromJson(((await _send('GET', '/api/v1/calls/$id')) as Map).cast<String, dynamic>());
  Future<void> declineCall(String id) => _send('POST', '/api/v1/calls/$id/decline');
  Future<void> leaveCall(String id) => _send('POST', '/api/v1/calls/$id/leave');
  Future<void> readAnnouncement(String id) => _send('POST', '/api/v1/announcements/$id/read');
  Future<void> ackAnnouncement(String id) => _send('POST', '/api/v1/announcements/$id/ack');
  Future<void> readAllNotifications() => _send('POST', '/api/v1/notifications/read-all');

  // ---------------- meetings ----------------

  Future<List<Meeting>> meetings({DateTime? from, DateTime? to}) async => ((await _send('GET', '/api/v1/meetings', query: {
        if (from != null) 'from': '${from.millisecondsSinceEpoch}',
        if (to != null) 'to': '${to.millisecondsSinceEpoch}',
      })) as List)
          .map((e) => Meeting.fromJson((e as Map).cast<String, dynamic>()))
          .toList();

  Future<Meeting> meeting(String id) async => Meeting.fromJson(((await _send('GET', '/api/v1/meetings/$id')) as Map).cast<String, dynamic>());

  Future<Meeting> createMeeting({
    required String orgId,
    required String title,
    required DateTime start,
    required DateTime end,
    String description = '',
    String location = '',
    String onlineUrl = '',
    List<String> participantIds = const [],
  }) async =>
      Meeting.fromJson(((await _send('POST', '/api/v1/meetings', body: {
        'orgId': orgId,
        'title': title,
        'description': description,
        'location': location,
        'onlineUrl': onlineUrl,
        'startAt': start.millisecondsSinceEpoch,
        'endAt': end.millisecondsSinceEpoch,
        'participantIds': participantIds,
      })) as Map)
          .cast<String, dynamic>());

  Future<Meeting> updateMeeting(String id, Map<String, dynamic> changes) async =>
      Meeting.fromJson(((await _send('PATCH', '/api/v1/meetings/$id', body: changes)) as Map).cast<String, dynamic>());
  Future<Meeting> respondMeeting(String id, String response) async =>
      Meeting.fromJson(((await _send('POST', '/api/v1/meetings/$id/respond', body: {'response': response})) as Map).cast<String, dynamic>());
  Future<Meeting> cancelMeeting(String id) async => Meeting.fromJson(((await _send('POST', '/api/v1/meetings/$id/cancel')) as Map).cast<String, dynamic>());

  void close() {
    _http.close();
    _authLost.close();
  }
}
