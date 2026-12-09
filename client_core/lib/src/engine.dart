import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:path/path.dart' as p;

import 'api.dart';
import 'models.dart';
import 'realtime.dart';
import 'secret_chat.dart';
import 'status.dart';

/// Simple string key/value persistence (SharedPreferences in the app).
abstract class KeyValueStore {
  Future<String?> get(String key);
  Future<void> set(String key, String? value);
}

class MemoryKeyValueStore implements KeyValueStore {
  final _m = <String, String>{};
  @override
  Future<String?> get(String key) async => _m[key];
  @override
  Future<void> set(String key, String? value) async => value == null ? _m.remove(key) : _m[key] = value;
}

String newClientId() {
  final r = Random.secure();
  return List.generate(16, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
}

/// A message waiting to be delivered. Persisted so it survives an app restart.
class OutboxItem {
  final bool ding;
  final String clientMsgId;
  final String conversationId;
  final String type;
  final String body;
  final String? replyTo;
  final String? localPath; // file to upload before sending
  final String? fileName;
  final int? fileSize;
  String? fileId; // set once uploaded
  final DateTime createdAt;
  bool failed;
  String? error;

  OutboxItem({
    this.ding = false,
    required this.clientMsgId,
    required this.conversationId,
    required this.type,
    this.body = '',
    this.replyTo,
    this.localPath,
    this.fileName,
    this.fileSize,
    this.fileId,
    required this.createdAt,
    this.failed = false,
    this.error,
  });

  Map<String, dynamic> toJson() => {
        'ding': ding,
        'c': clientMsgId,
        'conv': conversationId,
        't': type,
        'b': body,
        'r': replyTo,
        'p': localPath,
        'fn': fileName,
        'fs': fileSize,
        'f': fileId,
        'at': createdAt.millisecondsSinceEpoch,
        'x': failed,
        'e': error,
      };

  factory OutboxItem.fromJson(Map<String, dynamic> j) => OutboxItem(
        ding: j['ding'] == true,
        clientMsgId: j['c'] as String,
        conversationId: j['conv'] as String,
        type: j['t'] as String,
        body: j['b'] as String? ?? '',
        replyTo: j['r'] as String?,
        localPath: j['p'] as String?,
        fileName: j['fn'] as String?,
        fileSize: j['fs'] as int?,
        fileId: j['f'] as String?,
        createdAt: DateTime.fromMillisecondsSinceEpoch(j['at'] as int),
        failed: j['x'] == true,
        error: j['e'] as String?,
      );

  Message toPendingMessage(User me) => Message(
        ding: ding,
        id: 'local-$clientMsgId',
        conversationId: conversationId,
        seq: 1 << 52,
        senderId: me.id,
        senderName: me.displayName,
        clientMsgId: clientMsgId,
        type: type,
        body: body,
        file: fileName != null ? FileInfo(id: fileId ?? '', name: fileName!, mime: '', size: fileSize ?? 0) : null,
        replyTo: replyTo,
        createdAt: createdAt,
        state: failed ? SendState.failed : SendState.sending,
        error: error,
      );
}

/// Keeps conversations and messages in sync with the server, delivers queued
/// messages when the connection returns, and exposes change streams for the UI.
class ChatEngine {
  final ScpApi api;
  final RealtimeClient rt;
  final KeyValueStore kv;
  final SecretChat? secretChat;

  ChatEngine(this.api, this.rt, this.kv, {this.secretChat});

  final Map<String, Conversation> conversations = {};
  final Map<String, List<Message>> _messages = {};
  final Map<String, List<Message>> pendingDings = {};

  Future<void> refreshDings(String convId) async {
    final pending = await api.pendingDings(convId);
    pendingDings[convId] = pending;
    _emit();
  }

  Future<void> acknowledge(Message m) async {
    await api.ackDing(m.id);
    await refreshDings(m.conversationId);
    await markRead(m.conversationId);
  }

  /// Forwards to chats and to people (a direct chat is opened for each person).
  Future<void> forward(Message m, List<String> to, {List<String> people = const []}) async {
    final opened = await Future.wait(people.map((u) => api.openDirect(u)));
    final sent = await api.forwardMessage(m.id, [...to, ...opened.map((c) => c.id)]);
    for (final copy in sent) { _upsert(copy); }
    await resync();
  }

  Future<void> reveal(Message m) async {
    // Fetch a contiguous window around the result without moving the sync watermark.
    final batch = await api.messages(m.conversationId, before: m.seq + 26, limit: 50);
    for (final item in batch) { _upsert(item); }
    _emit();
  }
  final Map<String, bool> _hasMoreOlder = {};
  // Highest seq up to which this device holds every message (no gaps).
  // Realtime events can arrive out of band (e.g. right after reconnecting),
  // so catch-up fetches start here rather than at the highest seq seen.
  final Map<String, int> _synced = {};
  final Map<String, Future<void>> _catchingUp = {};
  final List<OutboxItem> _outbox = [];
  final Set<String> onlineUsers = {};

  /// My "do not disturb" / "in a meeting" status: kept current on connect,
  /// from my other devices, and each minute (meeting rooms set it by themselves).
  MyStatus myStatus = MyStatus.available;
  Timer? _statusTimer;

  /// Should this app stay silent now (no notifications of its own)?
  bool get quietNow => myStatus.quietAt(DateTime.now());

  Future<void> refreshMyStatus() async {
    try {
      myStatus = await api.myStatus();
      _emit();
    } catch (_) {}
  }

  Future<MyStatus> setMyStatus(String mode, {DateTime? until}) async {
    myStatus = await api.setMyStatus(mode, until: until);
    _emit();
    return myStatus;
  }
  final Map<String, Map<String, DateTime>> _typing = {};
  int unreadNotifications = 0;
  String? activeConversationId;
  bool _flushing = false;
  bool _flushAgain = false;
  bool _started = false;
  final List<StreamSubscription> _subs = [];
  Timer? _readDebounce;
  Timer? _expiryTimer;
  final Set<String> _expiredNotified = {};

  final _changes = StreamController<void>.broadcast();
  final _incoming = StreamController<Message>.broadcast();
  final _notifications = StreamController<AppNotification>.broadcast();
  final _calls = StreamController<ChatCall>.broadcast();
  final _removed = StreamController<String>.broadcast();
  bool _changeScheduled = false;

  /// Coalesced "something changed" signal for the UI.
  Stream<void> get changes => _changes.stream;

  /// New messages from other people (for OS notifications).
  Stream<Message> get incoming => _incoming.stream;

  /// Server notifications pushed in realtime.
  Stream<AppNotification> get notifications => _notifications.stream;

  /// Calls ringing me, answered or ended (call.ringing / call.updated).
  Stream<ChatCall> get calls => _calls.stream;

  /// Conversation ids the user was removed from.
  Stream<String> get removed => _removed.stream;

  String get _outboxKey => 'outbox.${api.me?.id ?? 'anon'}';

  void _emit() {
    if (_changeScheduled) return;
    _changeScheduled = true;
    scheduleMicrotask(() {
      _changeScheduled = false;
      if (!_changes.isClosed) _changes.add(null);
    });
  }

  Future<void> start() async {
    if (_started) return;
    _started = true;
    _expiryTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      for (final list in _messages.values) {
        for (final m in list) {
          if (m.isExpired && _expiredNotified.add(m.id)) _emit();
        }
      }
    });
    final raw = await kv.get(_outboxKey);
    if (raw != null) {
      try {
        _outbox.addAll((jsonDecode(raw) as List).map((e) => OutboxItem.fromJson((e as Map).cast<String, dynamic>())));
      } catch (_) {}
    }
    final me = api.me;
    if (me != null) {
      for (final o in _outbox) {
        _upsert(o.toPendingMessage(me));
      }
    }
    _subs.add(rt.events.listen(_onEvent));
    _statusTimer = Timer.periodic(const Duration(minutes: 1), (_) => unawaited(refreshMyStatus()));
    _subs.add(rt.states.listen((s) {
      if (s == RtState.online) {
        unawaited(resync());
        unawaited(refreshMyStatus());
      }
      _emit();
    }));
    rt.start();
    unawaited(refreshMyStatus());
    try {
      await resync();
    } catch (_) {
      // Offline at startup: the realtime client will trigger resync on connect.
    }
  }

  Future<void> stop() async {
    for (final s in _subs) {
      await s.cancel();
    }
    _subs.clear();
    _readDebounce?.cancel();
    _expiryTimer?.cancel();
    _statusTimer?.cancel();
    await rt.stop();
    _started = false;
  }

  Future<void> dispose() async {
    await stop();
    await _changes.close();
    await _incoming.close();
    await _notifications.close();
    await _calls.close();
    await _removed.close();
  }

  // ------------------------------------------------------------------ queries

  List<Conversation> get sortedConversations {
    final list = conversations.values.toList();
    list.sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    return list;
  }

  int get totalUnread => conversations.values.where((c) => !c.muted).fold(0, (s, c) => s + c.unread);

  List<Message> messagesOf(String convId) => List.unmodifiable((_messages[convId] ?? <Message>[]).map((m) => m.isExpired ? m.copyWith(recalled: true, body: '') : m));

  bool hasOlder(String convId) => _hasMoreOlder[convId] ?? true;

  bool get hasPendingOutbox => _outbox.isNotEmpty;

  List<String> typingIn(String convId) {
    final m = _typing[convId];
    if (m == null) return const [];
    final now = DateTime.now();
    m.removeWhere((_, until) => until.isBefore(now));
    return m.keys.toList();
  }

  /// Number of other members who have read message [m] (for read receipts).
  int readCount(Conversation c, Message m) {
    final members = c.members;
    if (members == null) return 0;
    return members.where((x) => x.userId != m.senderId && x.lastReadSeq >= m.seq).length;
  }

  // ------------------------------------------------------------------ sync

  int _maxSeq(String convId) {
    final list = _messages[convId];
    if (list == null) return 0;
    var m = 0;
    for (final x in list) {
      if (!x.isPending && x.seq > m) m = x.seq;
    }
    return m;
  }

  void _advance(String convId) {
    final list = _messages[convId];
    var synced = _synced[convId];
    if (list == null || synced == null) return;
    final have = {for (final m in list) if (!m.isPending) m.seq};
    while (have.contains(synced! + 1)) {
      synced++;
    }
    _synced[convId] = synced;
  }

  /// Fetches every message after the contiguous watermark (fills gaps).
  Future<void> catchUp(String convId) => _catchingUp[convId] ??= _doCatchUp(convId).whenComplete(() { _catchingUp.remove(convId); });

  Future<void> _doCatchUp(String convId) async {
    final c = conversations[convId];
    final from = _synced[convId];
    if (c == null || from == null) return;
    if (c.lastSeq - from > 500) {
      // Too far behind: drop the cache and start again from the latest page.
      _messages[convId]?.removeWhere((m) => !m.isPending);
      await loadInitial(convId);
      return;
    }
    var after = from;
    while (true) {
      final batch = await api.messages(convId, after: after, limit: 200);
      for (final m in batch) {
        _upsert(m);
      }
      if (batch.isNotEmpty) {
        after = batch.last.seq;
        _synced[convId] = max(_synced[convId] ?? 0, after);
        if (after > c.lastSeq) c.lastSeq = after;
      }
      if (batch.length < 200) break;
    }
    _advance(convId);
    if (activeConversationId == convId) _scheduleMarkRead(convId);
    _emit();
  }

  Future<void>? _resyncing;

  /// Re-fetches conversations, any messages missed while offline, and flushes the outbox.
  Future<void> resync() => _resyncing ??= _doResync().whenComplete(() => _resyncing = null);

  Future<void> _doResync() async {
    final list = await api.conversations();
    final fresh = {for (final c in list) c.id: c};
    for (final id in conversations.keys.toList()) {
      if (!fresh.containsKey(id)) {
        conversations.remove(id);
        _messages.remove(id);
        pendingDings.remove(id);
        _synced.remove(id);
      }
    }
    for (final c in list) {
      final old = conversations[c.id];
      if (old?.members != null && c.members == null) c.members = old!.members;
      conversations[c.id] = c;
    }
    _emit();
    // Catch up on conversations whose history is loaded locally.
    for (final convId in _synced.keys.toList()) {
      if (!conversations.containsKey(convId)) continue;
      await catchUp(convId);
    }
    // Refresh members (read receipts) of the open conversation.
    final active = activeConversationId;
    if (active != null && conversations.containsKey(active)) {
      try {
        final full = await api.conversation(active);
        conversations[active] = full;
        await refreshDings(active);
      } catch (_) {}
    }
    try {
      final (_, unread) = await api.notifications(unreadOnly: true);
      unreadNotifications = unread;
    } catch (_) {}
    _emit();
    await flushOutbox();
  }

  Future<void> loadInitial(String convId) async {
    final batch = await api.messages(convId, limit: 50);
    for (final m in batch) {
      _upsert(m);
    }
    // The latest page is contiguous up to its last seq (0 for an empty chat).
    _synced[convId] = batch.isEmpty ? 0 : batch.last.seq;
    _advance(convId);
    _hasMoreOlder[convId] = batch.length == 50;
    _emit();
  }

  Future<void> loadOlder(String convId) async {
    final list = _messages[convId] ?? [];
    final oldest = list.where((m) => !m.isPending).fold<int?>(null, (a, m) => a == null || m.seq < a ? m.seq : a);
    if (oldest == null) return loadInitial(convId);
    final batch = await api.messages(convId, before: oldest, limit: 50);
    for (final m in batch) {
      _upsert(m);
    }
    _hasMoreOlder[convId] = batch.length == 50;
    _emit();
  }

  /// Opens a conversation: loads history + members and marks it read.
  Future<void> open(String convId) async {
    activeConversationId = convId;
    try {
      final full = await api.conversation(convId);
      conversations[convId] = full;
    } catch (_) {}
    if (!_synced.containsKey(convId)) {
      await loadInitial(convId);
    } else {
      await catchUp(convId);
    }
    await refreshDings(convId);
    _scheduleMarkRead(convId);
    _emit();
  }

  void close(String convId) {
    if (activeConversationId == convId) activeConversationId = null;
  }

  void _scheduleMarkRead(String convId) {
    _readDebounce?.cancel();
    _readDebounce = Timer(const Duration(milliseconds: 400), () => unawaited(markRead(convId)));
  }

  Future<void> markRead(String convId) async {
    final c = conversations[convId];
    if (c == null) return;
    final seq = max(c.lastSeq, _maxSeq(convId));
    if (seq <= c.lastReadSeq) {
      if (c.unread != 0) {
        c.unread = 0;
        _emit();
      }
      return;
    }
    try {
      await api.markRead(convId, seq);
      final full = await api.conversation(convId);
      conversations[convId] = full;
      _emit();
    } catch (_) {}
  }

  void _upsert(Message m) {
    final list = _messages.putIfAbsent(m.conversationId, () => []);
    var idx = list.indexWhere((x) => x.id == m.id);
    if (idx < 0 && m.clientMsgId != null) {
      idx = list.indexWhere((x) => x.clientMsgId == m.clientMsgId && (x.isPending || x.id == m.id));
    }
    if (idx >= 0) {
      list[idx] = m;
    } else {
      list.add(m);
    }
    list.sort((a, b) {
      if (a.isPending != b.isPending) return a.isPending ? 1 : -1;
      if (a.isPending) return a.createdAt.compareTo(b.createdAt);
      return a.seq.compareTo(b.seq);
    });
  }

  // ------------------------------------------------------------------ realtime

  void _onEvent(RealtimeEvent e) {
    final d = e.data;
    switch (e.type) {
      case 'message.new':
        final m = Message.fromJson(d);
        final known = _messages[m.conversationId]?.any((x) => x.id == m.id) ?? false;
        _upsert(m);
        final synced = _synced[m.conversationId];
        if (synced != null) {
          if (m.seq == synced + 1) {
            _advance(m.conversationId);
          } else if (m.seq > synced + 1) {
            unawaited(catchUp(m.conversationId).catchError((_) {})); // gap: fetch what we missed
          }
        }
        final c = conversations[m.conversationId];
        if (c == null) {
          unawaited(_refreshConversation(m.conversationId));
        } else {
          if (m.seq > c.lastSeq) c.lastSeq = m.seq;
          c.lastMessage = m;
          c.updatedAt = m.createdAt;
          final mine = m.senderId == api.me?.id;
          if (mine) {
            unawaited(_refreshConversation(m.conversationId));
          } else if (!known) {
            if (activeConversationId == m.conversationId) {
              _scheduleMarkRead(m.conversationId);
            } else {
              c.unread = max(0, c.lastSeq - c.lastReadSeq);
            }
          }
          // Typing stops when the message arrives.
          if (m.senderId != null) _typing[m.conversationId]?.remove(m.senderId);
        }
        if (!known && m.senderId != null && m.senderId != api.me?.id && !_incoming.isClosed) _incoming.add(m);
        if (m.ding && !known && m.senderId != api.me?.id) {
          final pending = pendingDings.putIfAbsent(m.conversationId, () => []);
          if (!pending.any((x) => x.id == m.id)) pending.add(m);
        }
        _emit();
      case 'message.updated':
        // Edits and reactions: replace the copy we have, if we have it.
        final m = Message.fromJson(d);
        if (_messages[m.conversationId]?.any((x) => x.id == m.id) ?? false) {
          _upsert(m);
          final c = conversations[m.conversationId];
          if (c?.lastMessage?.id == m.id) c!.lastMessage = m;
          _emit();
        }
      case 'message.ding_ack':
        final convId = d['conversationId'] as String;
        unawaited(refreshDings(convId).catchError((_) {}));
        if (activeConversationId == convId) _scheduleMarkRead(convId);
        _emit();
      case 'message.recalled':
        final convId = d['conversationId'] as String;
        final id = d['messageId'] as String;
        pendingDings[convId]?.removeWhere((m) => m.id == id);
        if (activeConversationId == convId) _scheduleMarkRead(convId);
        final list = _messages[convId];
        final i = list?.indexWhere((x) => x.id == id) ?? -1;
        if (i >= 0) list![i] = list[i].copyWith(recalled: true, body: '');
        final c = conversations[convId];
        if (c?.lastMessage?.id == id) c!.lastMessage = c.lastMessage!.copyWith(recalled: true, body: '');
        _emit();
      case 'conversation.read':
        final c = conversations[d['conversationId']];
        final uid = d['userId'] as String?;
        final seq = (d['seq'] as num?)?.toInt() ?? 0;
        if (c != null) {
          for (final m in c.members ?? <ConvMember>[]) {
            if (m.userId == uid && seq > m.lastReadSeq) m.lastReadSeq = seq;
          }
          if (uid == api.me?.id && seq > c.lastReadSeq) {
            // Read on another device of mine.
            c.lastReadSeq = seq;
            c.unread = max(0, c.lastSeq - seq);
          }
          _emit();
        }
      case 'conversation.updated':
        unawaited(_refreshConversation(d['conversationId'] as String));
      case 'conversation.removed':
        final id = d['conversationId'] as String;
        conversations.remove(id);
        pendingDings.remove(id);
        _messages.remove(id);
        _synced.remove(id);
        if (!_removed.isClosed) _removed.add(id);
        _emit();
      case 'notification.new':
        final n = AppNotification.fromJson(d);
        unreadNotifications++;
        if (!_notifications.isClosed) _notifications.add(n);
        _emit();
      case 'call.ringing' || 'call.updated':
        if (!_calls.isClosed) _calls.add(ChatCall.fromJson(d));
      case 'status.updated':
        myStatus = MyStatus.fromJson(d);
        _emit();
      case 'presence':
        final uid = d['userId'] as String;
        if (d['online'] == true) {
          onlineUsers.add(uid);
        } else {
          onlineUsers.remove(uid);
        }
        _emit();
      case 'typing':
        final uid = d['userId'] as String;
        if (uid != api.me?.id) {
          _typing.putIfAbsent(d['conversationId'] as String, () => {})[uid] = DateTime.now().add(const Duration(seconds: 5));
          _emit();
        }
      case 'session.revoked':
        break;
    }
  }

  Future<void> _refreshConversation(String id) async {
    try {
      final c = await api.conversation(id);
      conversations[id] = c;
      _emit();
    } on ApiException catch (e) {
      if (e.status == 404) {
        conversations.remove(id);
        _emit();
      }
    } catch (_) {}
  }

  DateTime _lastTypingSent = DateTime.fromMillisecondsSinceEpoch(0);
  void sendTyping(String convId) {
    final now = DateTime.now();
    if (now.difference(_lastTypingSent) < const Duration(seconds: 3)) return;
    _lastTypingSent = now;
    rt.send('typing', {'conversationId': convId});
  }

  // ------------------------------------------------------------------ sending

  Future<void> _saveOutbox() => kv.set(_outboxKey, _outbox.isEmpty ? null : jsonEncode(_outbox.map((o) => o.toJson()).toList()));

  Future<void> _enqueue(OutboxItem item) async {
    _outbox.add(item);
    _upsert(item.toPendingMessage(api.me!));
    final c = conversations[item.conversationId];
    if (c != null) c.updatedAt = item.createdAt;
    _emit();
    await _saveOutbox();
    unawaited(flushOutbox());
  }

  Future<void> sendText(String convId, String text, {String? replyTo, bool ding = false}) async {
    var t = text.trim();
    if (t.isEmpty) return;
    if (conversations[convId]?.secret == true) {
      if (secretChat == null) throw StateError('ยังไม่ได้ตั้งค่ากุญแจเข้ารหัส');
      t = await secretChat!.encrypt(convId, t);
    }
    await _enqueue(OutboxItem(clientMsgId: newClientId(), conversationId: convId, type: 'text', body: t, replyTo: replyTo, ding: ding, createdAt: DateTime.now()));
  }

  Future<void> sendSticker(String convId, String sticker) async {
    if (stickerPath(sticker) == null) return;
    await _enqueue(OutboxItem(clientMsgId: newClientId(), conversationId: convId, type: 'sticker', body: sticker, createdAt: DateTime.now()));
  }

  /// Sends a GIF found through the server's GIPHY search.
  Future<void> sendGif(String convId, String gifId) async {
    final m = await api.sendGif(convId, gifId, newClientId());
    _upsert(m);
    _advance(m.conversationId);
    _emit();
  }

  /// Sets (or with null removes) my reaction to a message.
  Future<void> react(Message m, String? emoji) async {
    final updated = await api.react(m.id, emoji);
    if (updated != null) {
      _upsert(updated);
      _emit();
    }
  }

  Future<void> sendFile(String convId, String path) async {
    final f = File(path);
    final name = p.basename(path).isEmpty ? 'file' : p.basename(path);
    final lower = name.toLowerCase();
    final isImage = ['.png', '.jpg', '.jpeg', '.gif', '.webp'].any(lower.endsWith);
    await _enqueue(OutboxItem(
      clientMsgId: newClientId(),
      conversationId: convId,
      type: isImage ? 'image' : 'file',
      localPath: path,
      fileName: name,
      fileSize: await f.length(),
      createdAt: DateTime.now(),
    ));
  }

  Future<void> retry(String clientMsgId) async {
    for (final o in _outbox) {
      if (o.clientMsgId == clientMsgId) {
        o.failed = false;
        o.error = null;
        _upsert(o.toPendingMessage(api.me!));
      }
    }
    _emit();
    await _saveOutbox();
    await flushOutbox();
  }

  Future<void> discard(String clientMsgId) async {
    _outbox.removeWhere((o) => o.clientMsgId == clientMsgId);
    for (final list in _messages.values) {
      list.removeWhere((m) => m.clientMsgId == clientMsgId && m.isPending);
    }
    _emit();
    await _saveOutbox();
  }

  /// Delivers queued messages in order. Stops at the first network failure
  /// (they stay queued and are retried on reconnect); server rejections mark
  /// the item failed so the user can retry or discard it.
  Future<void> flushOutbox() async {
    if (api.me == null) return;
    if (_flushing) {
      // Items queued while a flush is running are picked up by that flush.
      _flushAgain = true;
      return;
    }
    _flushing = true;
    try {
      var networkDown = false;
      do {
        _flushAgain = false;
        for (final item in List.of(_outbox)) {
          if (item.failed || !_outbox.contains(item)) continue;
          try {
            await _deliver(item);
          } on NetworkException {
            networkDown = true;
            break;
          } on ApiException catch (e) {
            if (e.status == 401 || e.status >= 500 || e.status == 429) {
              networkDown = true;
              break;
            }
            item.failed = true;
            item.error = e.message;
            _upsert(item.toPendingMessage(api.me!));
            await _saveOutbox();
            _emit();
          }
        }
      } while (_flushAgain && !networkDown);
    } finally {
      _flushing = false;
    }
  }

  Future<void> _deliver(OutboxItem item) async {
    if (item.localPath != null && item.fileId == null) {
      final f = File(item.localPath!);
      if (!await f.exists()) throw ApiException(400, 'missing_file', 'ไม่พบไฟล์ต้นทาง');
      final info = await api.uploadFile(item.conversationId, item.fileName ?? 'file', f.openRead(), await f.length());
      item.fileId = info.id;
      await _saveOutbox();
    }
    final m = await api.sendMessage(item.conversationId, clientMsgId: item.clientMsgId, type: item.type, body: item.body, fileId: item.fileId, replyTo: item.replyTo, ding: item.ding);
    _outbox.remove(item);
    _upsert(m);
    _advance(m.conversationId);
    final c = conversations[m.conversationId];
    if (c != null) {
      if (m.seq > c.lastSeq) c.lastSeq = m.seq;
      unawaited(_refreshConversation(m.conversationId));
      c.lastMessage = m;
      c.updatedAt = m.createdAt;
    }
    await _saveOutbox();
    _emit();
  }

  Future<void> recall(Message m) async {
    await api.recall(m.id);
    final list = _messages[m.conversationId];
    final i = list?.indexWhere((x) => x.id == m.id) ?? -1;
    if (i >= 0) list![i] = list[i].copyWith(recalled: true, body: '');
    _emit();
  }

  /// Adds a conversation fetched/created elsewhere (e.g. after creating a group).
  void adopt(Conversation c) {
    conversations[c.id] = c;
    _emit();
  }

  Future<void> markNotificationsSeen() async {
    unreadNotifications = 0;
    _emit();
  }
}
