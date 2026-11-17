// End-to-end tests of the client core against a real SCP Talk server process.
//
// The test starts `server/bin/scptalk-server(.exe)` (override with SCP_SERVER_BIN)
// on a random port with a fresh SQLite database, then drives two clients that
// identify as "windows" and "android" platforms.
@Timeout(Duration(minutes: 3))
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:client_core/client_core.dart';
import 'package:path/path.dart' as p;
import 'package:test/test.dart';

late Process server;
late int serverPort;
late Directory workDir;
final serverLog = StringBuffer();

Future<int> freePort() async {
  final s = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
  final port = s.port;
  await s.close();
  return port;
}

String serverBinary() {
  final env = Platform.environment['SCP_SERVER_BIN'];
  if (env != null && env.isNotEmpty) return env;
  final exe = Platform.isWindows ? 'scptalk-server.exe' : 'scptalk-server';
  return p.normalize(p.join(Directory.current.path, '..', 'server', 'bin', exe));
}

/// TCP proxy that can simulate the network going down and coming back.
class FlakyProxy {
  final int target;
  ServerSocket? _server;
  final _sockets = <Socket>{};
  int port = 0;
  FlakyProxy(this.target);

  Future<void> start() async {
    _server = await ServerSocket.bind(InternetAddress.loopbackIPv4, port);
    port = _server!.port;
    _server!.listen((client) async {
      try {
        final upstream = await Socket.connect(InternetAddress.loopbackIPv4, target);
        _sockets..add(client)..add(upstream);
        client.listen(upstream.add, onDone: () => upstream.destroy(), onError: (_) => upstream.destroy());
        upstream.listen(client.add, onDone: () => client.destroy(), onError: (_) => client.destroy());
      } catch (_) {
        client.destroy();
      }
    });
  }

  /// Network outage: refuse new connections and cut existing ones.
  Future<void> down() async {
    await _server?.close();
    _server = null;
    for (final s in _sockets) {
      s.destroy();
    }
    _sockets.clear();
  }

  Future<void> up() => start();
}

class Device {
  final ScpApi api;
  final RealtimeClient rt;
  final ChatEngine engine;
  Device(this.api, this.rt, this.engine);

  static Device create(String baseUrl, String platform) {
    final api = ScpApi(baseUrl: baseUrl, store: MemorySessionStore(), platform: platform, deviceName: 'test-$platform');
    final rt = RealtimeClient(api, heartbeat: const Duration(seconds: 2), staleAfter: const Duration(seconds: 5), maxBackoff: const Duration(seconds: 2));
    return Device(api, rt, ChatEngine(api, rt, MemoryKeyValueStore()));
  }

  Future<void> waitOnline() => waitUntil(() => rt.state == RtState.online, 'realtime online');
  Future<void> dispose() => engine.dispose();
}

Future<void> waitUntil(bool Function() cond, String what, {Duration timeout = const Duration(seconds: 20)}) async {
  final end = DateTime.now().add(timeout);
  while (!cond()) {
    if (DateTime.now().isAfter(end)) fail('timeout waiting for $what');
    await Future.delayed(const Duration(milliseconds: 50));
  }
}

final _rnd = Random();
String uniqueEmail(String name) => '$name-${_rnd.nextInt(1 << 30)}@scp.local';

void main() {
  setUpAll(() async {
    workDir = await Directory.systemTemp.createTemp('scptalk-e2e');
    serverPort = await freePort();
    final bin = serverBinary();
    if (!File(bin).existsSync()) fail('server binary not found: $bin (build it with `go build -o bin/ ./cmd/scptalk-server`)');
    server = await Process.start(bin, ['-env', p.join(workDir.path, 'none.env')], environment: {
      'SCP_ADDR': '127.0.0.1:$serverPort',
      'SCP_DB_DRIVER': 'sqlite',
      'SCP_DATABASE_URL': p.join(workDir.path, 'db.sqlite'),
      'SCP_STORAGE_DIR': p.join(workDir.path, 'files'),
      'SCP_JWT_SECRET': 'e2e-secret-0123456789abcdef0123456789abcdef',
      'SCP_ACCESS_TTL': '5s', // short so the tests exercise transparent refresh
      'SCP_MAX_UPLOAD_MB': '5',
    });
    server.stdout.transform(utf8.decoder).listen(serverLog.write);
    server.stderr.transform(utf8.decoder).listen(serverLog.write);
    final client = HttpClient();
    final end = DateTime.now().add(const Duration(seconds: 15));
    while (true) {
      try {
        final req = await client.getUrl(Uri.parse('http://127.0.0.1:$serverPort/healthz'));
        final resp = await req.close();
        if (resp.statusCode == 200) break;
      } catch (_) {}
      if (DateTime.now().isAfter(end)) fail('server did not start:\n$serverLog');
      await Future.delayed(const Duration(milliseconds: 100));
    }
    client.close();
  });

  tearDownAll(() async {
    server.kill();
    await server.exitCode.timeout(const Duration(seconds: 5), onTimeout: () => -1);
    try {
      await workDir.delete(recursive: true);
    } catch (_) {}
  });

  String base() => 'http://127.0.0.1:$serverPort';

  /// Alice on Windows owns the org; Bob on Android joins it.
  Future<(Device, Device, String)> twoDevices({String? bobBaseUrl}) async {
    final win = Device.create(base(), 'windows');
    final android = Device.create(bobBaseUrl ?? base(), 'android');
    await win.api.register(email: uniqueEmail('alice'), password: 'Passw0rd!', displayName: 'Alice (Windows)');
    final org = await win.api.createOrg('โรงพยาบาลสีชมพู');
    await android.api.register(email: uniqueEmail('bob'), password: 'Passw0rd!', displayName: 'Bob (Android)', inviteCode: org.inviteCode);
    await win.engine.start();
    await android.engine.start();
    await win.waitOnline();
    await android.waitOnline();
    return (win, android, org.id);
  }

  test('sign up, login on a second device, wrong password rejected', () async {
    final a = Device.create(base(), 'windows');
    final email = uniqueEmail('signup');
    final u = await a.api.register(email: email, password: 'Passw0rd!', displayName: 'ทดสอบ สมัคร');
    expect(u.displayName, 'ทดสอบ สมัคร');

    final b = Device.create(base(), 'android');
    await expectLater(b.api.login(email, 'wrong-pass1'), throwsA(isA<ApiException>().having((e) => e.status, 'status', 401)));
    final u2 = await b.api.login(email, 'Passw0rd!');
    expect(u2.id, u.id);
    final sessions = await b.api.sessions();
    expect(sessions.map((s) => s.platform).toSet(), {'windows', 'android'});
    await expectLater(a.api.register(email: email, password: 'Passw0rd!', displayName: 'dup'), throwsA(isA<ApiException>().having((e) => e.status, 'status', 409)));
    a.api.close();
    b.api.close();
  });

  test('access token expiry is refreshed transparently', () async {
    final a = Device.create(base(), 'windows');
    await a.api.register(email: uniqueEmail('ttl'), password: 'Passw0rd!', displayName: 'TTL');
    final firstRefresh = a.api.session!.refreshToken;
    await Future.delayed(const Duration(seconds: 6)); // > SCP_ACCESS_TTL
    final me = await a.api.getMe();
    expect(me.displayName, 'TTL');
    expect(a.api.session!.refreshToken, isNot(firstRefresh), reason: 'refresh token must rotate');
    a.api.close();
  });

  test('messages flow Windows -> Android and Android -> Windows in realtime, with read receipts', () async {
    final (win, android, _) = await twoDevices();
    final conv = await win.api.openDirect(android.api.me!.id);
    win.engine.adopt(conv);
    await win.engine.open(conv.id);

    final got = android.engine.incoming.firstWhere((m) => m.body == 'สวัสดีจาก Windows');
    await win.engine.sendText(conv.id, 'สวัสดีจาก Windows');
    final m1 = await got.timeout(const Duration(seconds: 10));
    expect(m1.senderName, 'Alice (Windows)');
    // The new conversation is fetched on first message; unread becomes 1.
    await waitUntil(() => android.engine.conversations[conv.id]?.unread == 1, 'unread badge on android');

    final back = win.engine.incoming.firstWhere((m) => m.body == 'ตอบกลับจาก Android');
    await android.engine.open(conv.id);
    await android.engine.sendText(conv.id, 'ตอบกลับจาก Android');
    await back.timeout(const Duration(seconds: 10));

    // Android opened the chat → Windows sees its message as read.
    await waitUntil(() {
      final c = win.engine.conversations[conv.id]!;
      final mine = win.engine.messagesOf(conv.id).firstWhere((m) => m.body == 'สวัสดีจาก Windows');
      return win.engine.readCount(c, mine) == 1;
    }, 'read receipt');
    await waitUntil(() => android.engine.conversations[conv.id]?.unread == 0, 'android unread cleared');
    // Explicit read (not inferred) also reaches Windows.
    final c = await win.api.conversation(conv.id);
    expect(c.members!.firstWhere((m) => m.userId == android.api.me!.id).lastReadSeq, 2);
    await win.dispose();
    await android.dispose();
  });

  test('reconnect after internet loss: missed messages synced, queued messages sent exactly once', () async {
    final proxy = FlakyProxy(serverPort);
    await proxy.start();
    final (win, android, _) = await twoDevices(bobBaseUrl: 'http://127.0.0.1:${proxy.port}');
    final conv = await win.api.openDirect(android.api.me!.id);
    win.engine.adopt(conv);
    await win.engine.open(conv.id);
    await android.engine.resync();
    await android.engine.open(conv.id);

    // Internet on the Android device drops.
    await proxy.down();
    await waitUntil(() => android.rt.state != RtState.online, 'android offline', timeout: const Duration(seconds: 15));

    for (var i = 1; i <= 3; i++) {
      await win.engine.sendText(conv.id, 'ระหว่างออฟไลน์ $i');
    }
    await android.engine.sendText(conv.id, 'คิวออฟไลน์ A');
    await android.engine.sendText(conv.id, 'คิวออฟไลน์ B');
    expect(android.engine.messagesOf(conv.id).where((m) => m.isPending).length, 2);
    expect(android.engine.hasPendingOutbox, isTrue);

    // Internet returns.
    await proxy.up();
    android.rt.nudge();
    await android.waitOnline();

    await waitUntil(() => android.engine.messagesOf(conv.id).where((m) => m.body.startsWith('ระหว่างออฟไลน์')).length == 3, 'missed messages on android');
    await waitUntil(() => win.engine.messagesOf(conv.id).where((m) => m.body.startsWith('คิวออฟไลน์')).length == 2, 'queued messages on windows');
    expect(android.engine.hasPendingOutbox, isFalse);

    // No duplicates on either side, and order is by server sequence.
    final fromServer = await win.api.messages(conv.id, limit: 200);
    final bodies = fromServer.map((m) => m.body).toList();
    expect(bodies.where((b) => b == 'คิวออฟไลน์ A').length, 1);
    expect(bodies.where((b) => b == 'คิวออฟไลน์ B').length, 1);
    expect(bodies.indexOf('คิวออฟไลน์ A') < bodies.indexOf('คิวออฟไลน์ B'), isTrue);
    final seqs = fromServer.map((m) => m.seq).toList();
    expect(seqs, List.generate(seqs.length, (i) => i + 1));
    expect(android.engine.messagesOf(conv.id).where((m) => m.isPending), isEmpty);

    await win.dispose();
    await android.dispose();
    await proxy.down();
  });

  test('file transfer Windows -> Android (upload, deliver, download, verify bytes)', () async {
    final (win, android, _) = await twoDevices();
    final conv = await win.api.openDirect(android.api.me!.id);
    win.engine.adopt(conv);
    final bytes = List<int>.generate(300 * 1024, (i) => (i * 31) % 256);
    final src = File(p.join(workDir.path, 'รายงาน-เวร.pdf'));
    await src.writeAsBytes(bytes);

    final got = android.engine.incoming.firstWhere((m) => m.type == 'file');
    await win.engine.sendFile(conv.id, src.path);
    final m = await got.timeout(const Duration(seconds: 15));
    expect(m.file!.name, 'รายงาน-เวร.pdf');
    expect(m.file!.size, bytes.length);

    var progressCalls = 0;
    final out = await android.api.download(m.file!.id, p.join(workDir.path, 'dl', m.file!.name), onProgress: (_, __) => progressCalls++);
    expect(await out.readAsBytes(), bytes);
    expect(progressCalls, greaterThan(0));
    await win.dispose();
    await android.dispose();
  });

  test('blocked file type is rejected and marked failed (not retried forever)', () async {
    final (win, android, _) = await twoDevices();
    final conv = await win.api.openDirect(android.api.me!.id);
    win.engine.adopt(conv);
    final bad = File(p.join(workDir.path, 'setup.exe'));
    await bad.writeAsBytes([0x4d, 0x5a]);
    await win.engine.sendFile(conv.id, bad.path);
    await waitUntil(() => win.engine.messagesOf(conv.id).any((m) => m.state == SendState.failed), 'failed state');
    final failed = win.engine.messagesOf(conv.id).firstWhere((m) => m.state == SendState.failed);
    expect(failed.error, contains('.exe'));
    await win.engine.discard(failed.clientMsgId!);
    expect(win.engine.hasPendingOutbox, isFalse);
    await win.dispose();
    await android.dispose();
  });

  test('notifications: meeting invitation pushed to Android, response pushed to Windows', () async {
    final (win, android, orgId) = await twoDevices();
    final invited = android.engine.notifications.firstWhere((n) => n.type == 'meeting.invited');
    final start = DateTime.now().add(const Duration(hours: 1));
    final meeting = await win.api.createMeeting(
        orgId: orgId, title: 'ประชุมคณะกรรมการ', start: start, end: start.add(const Duration(hours: 1)), participantIds: [android.api.me!.id], location: 'ห้อง 301');
    final n = await invited.timeout(const Duration(seconds: 10));
    expect(n.data['meetingId'], meeting.id);
    expect(android.engine.unreadNotifications, greaterThanOrEqualTo(1));

    final responded = win.engine.notifications.firstWhere((n) => n.type == 'meeting.response');
    final m = await android.api.respondMeeting(meeting.id, 'accepted');
    expect(m.myResponse, 'accepted');
    await responded.timeout(const Duration(seconds: 10));

    final groupAdded = android.engine.notifications.firstWhere((n) => n.type == 'group.added');
    final g = await win.api.createGroup(orgId, 'ทีมพยาบาลเวรดึก', [android.api.me!.id]);
    await groupAdded.timeout(const Duration(seconds: 10));
    await waitUntil(() => android.engine.conversations.containsKey(g.id), 'group appears on android');
    await win.dispose();
    await android.dispose();
  });

  test('DING survives sync and reply, ack updates devices; forward and search work together', () async {
    final (win, android, orgId) = await twoDevices();
    addTearDown(win.dispose);
    addTearDown(android.dispose);
    final conv = await win.api.openDirect(android.api.me!.id);
    win.engine.adopt(conv);
    await android.engine.open(conv.id);
    await win.engine.sendText(conv.id, 'ด่วน กรุณายืนยัน 100%', ding: true);
    await waitUntil(() => (android.engine.pendingDings[conv.id]?.length ?? 0) == 1, 'pending DING banner');
    final ding = android.engine.pendingDings[conv.id]!.single;
    expect(ding.ding, isTrue);
    await android.engine.sendText(conv.id, 'กำลังตรวจสอบ');
    await waitUntil(() => !android.engine.hasPendingOutbox, 'reply delivered');
    await android.engine.markRead(conv.id);
    expect((await android.api.conversation(conv.id)).lastReadSeq, ding.seq - 1);
    expect(android.engine.conversations[conv.id]!.lastReadSeq, ding.seq - 1);
    await android.engine.resync();
    expect(android.engine.pendingDings[conv.id]!.single.id, ding.id);
    await android.engine.acknowledge(ding);
    expect(android.engine.pendingDings[conv.id], isEmpty);
    expect((await win.api.dingState(ding.id)).single.ackedAt, isNotNull);
    expect((await android.api.conversation(conv.id)).unread, 0);
    final group = await android.api.createGroup(orgId, 'ทีมส่งต่อ', [win.api.me!.id]);
    android.engine.adopt(group);
    await android.engine.forward(ding, [group.id]);
    final results = await win.api.searchMessages('100%');
    expect(results.map((m) => m.conversationId).toSet(), {conv.id, group.id});
    final forwarded = results.singleWhere((m) => m.conversationId == group.id);
    expect(forwarded.ding, isFalse);
    expect(forwarded.forwardedFrom, 'Alice (Windows)');
    await win.engine.reveal(forwarded);
    expect(win.engine.messagesOf(group.id).any((m) => m.id == forwarded.id), isTrue);
  });

  test('secret rooms, calendar, organization drive and QR login work through public client APIs', () async {
    final (win,android,org)=await twoDevices();
    addTearDown(win.dispose);addTearDown(android.dispose);
    final room=await win.api.createGroup(org,'ห้องเข้ารหัส',[android.api.me!.id],secret:true,retentionSeconds:60);
    expect(room.secret,isTrue);expect(room.retentionSeconds,60);
    final a=SecretChat(MemoryKeyValueStore(),'alice'),b=SecretChat(MemoryKeyValueStore(),'bob');
    await b.importKey(room.id,await a.createKey(room.id));
    final cipher=await a.encrypt(room.id,'ข้อมูลทดสอบเข้ารหัส');
    final sent=await win.api.sendMessage(room.id,clientMsgId:newClientId(),body:cipher);
    expect(sent.expiresAt,isNotNull);
    final received=(await android.api.messages(room.id)).last;
    expect(received.body,isNot(contains('ข้อมูลทดสอบ')));
    expect(await b.decrypt(room.id,received.body),'ข้อมูลทดสอบเข้ารหัส');
    expect(await android.api.searchMessages('enc:v1:'),isEmpty);
    final now=DateTime.now();
    final e=await win.api.saveCalendar(CalendarEvent(title:'นัดส่วนตัว',start:now,end:now.add(const Duration(hours:1))));
    expect((await win.api.calendarEvents(now.subtract(const Duration(days:1)),now.add(const Duration(days:1)))).single.id,e.id);
    expect(await android.api.calendarEvents(now.subtract(const Duration(days:1)),now.add(const Duration(days:1))),isEmpty);
    await win.api.deleteCalendar(e.id);
    final data=utf8.encode('organization document');
    final file=await win.api.uploadFile('','policy.txt',Stream.value(data),data.length,orgId:org);
    expect((await android.api.orgFiles(org)).single.id,file.id);
    expect(await android.api.downloadBytes(file.id),data);
    await win.api.renameOrgFile(file.id,'updated.txt');
    expect((await android.api.orgFiles(org,q:'updated')).single.name,'updated.txt');
    await win.api.deleteOrgFile(file.id);
    final pc=Device.create(base(),'windows');addTearDown(pc.dispose);
    final qr=await pc.api.createQrLogin();
    expect(await pc.api.pollQrLogin(qr['id'] as String,qr['pollSecret'] as String),isFalse);
    final inspected=await win.api.inspectQrLogin(qr['id'] as String,qr['approvalSecret'] as String);
    expect(inspected['platform'],'windows');
    await win.api.approveQrLogin(qr['id'] as String,qr['approvalSecret'] as String,'Passw0rd!','');
    expect(await pc.api.pollQrLogin(qr['id'] as String,qr['pollSecret'] as String),isTrue);
    expect(pc.api.me!.id,win.api.me!.id);
  });

  test('profile picture: set on one device, colleagues get it with members, chats and meetings, then removed', () async {
    final (win, android, org) = await twoDevices();
    addTearDown(win.dispose);
    addTearDown(android.dispose);
    // A tiny real PNG (1x1); the server sniffs the bytes, not the name.
    final png = base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
    final me = await win.api.setAvatar(png);
    expect(me.avatarFileId, isNotNull);
    expect(win.api.me!.avatarFileId, me.avatarFileId);
    final alice = me.id;
    expect(await android.api.avatarBytes(alice), png);

    final member = (await android.api.members(org)).firstWhere((m) => m.userId == alice);
    expect(member.avatarFileId, me.avatarFileId);
    final dm = await android.api.openDirect(alice);
    expect(dm.peerAvatarFileId, me.avatarFileId);
    expect((await android.api.conversation(dm.id)).members!.firstWhere((m) => m.userId == alice).avatarFileId, me.avatarFileId);
    final now = DateTime.now();
    final mtg = await win.api.createMeeting(orgId: org, title: 'รูป', start: now.add(const Duration(hours: 1)), end: now.add(const Duration(hours: 2)), participantIds: [android.api.me!.id]);
    expect(mtg.participants.firstWhere((p) => p.userId == alice).avatarFileId, me.avatarFileId);
    expect(User.fromJson(me.toJson()).avatarFileId, me.avatarFileId); // survives the saved session

    final cleared = await win.api.removeAvatar();
    expect(cleared.avatarFileId, isNull);
    await expectLater(android.api.avatarBytes(alice), throwsA(isA<ApiException>()));
  });

  test('revoking a device logs it out (auth-lost signal)', () async {
    final (win, android, _) = await twoDevices();
    final lost = android.api.onAuthLost.first;
    await win.api.login(android.api.me!.email, 'Passw0rd!'); // same account on Windows
    await win.api.revokeSession(android.api.session!.sessionId);
    await waitUntil(() => android.rt.state != RtState.online, 'socket kicked');
    // Next API call: 401 → refresh rejected → auth lost.
    await expectLater(android.api.getMe(), throwsA(isA<ApiException>()));
    await lost.timeout(const Duration(seconds: 5));
    expect(android.api.isLoggedIn, isFalse);
    await win.dispose();
    await android.dispose();
  });
}
