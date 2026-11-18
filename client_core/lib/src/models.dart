// Data models mirroring the SCP Talk REST API (camelCase JSON).

int _int(dynamic v) => v is int ? v : (v is num ? v.toInt() : int.tryParse('$v') ?? 0);
String _str(dynamic v) => v == null ? '' : '$v';
DateTime _ms(dynamic v) => DateTime.fromMillisecondsSinceEpoch(_int(v));
String? _optStr(dynamic v) => v is String && v.isNotEmpty ? v : null;

class User {
  final String id;
  final String email;
  final String displayName;
  final String phone;
  final String title;
  final bool online;
  /// Still on the temporary password from the staff import.
  final bool mustChangePassword;
  /// Profile picture file id, or null for the initials.
  final String? avatarFileId;
  User({required this.id, required this.email, required this.displayName, this.phone = '', this.title = '', this.online = false, this.mustChangePassword = false, this.avatarFileId});
  factory User.fromJson(Map<String, dynamic> j) => User(
        id: _str(j['id']),
        email: _str(j['email']),
        displayName: _str(j['displayName']),
        phone: _str(j['phone']),
        title: _str(j['title']),
        online: j['online'] == true,
        mustChangePassword: j['mustChangePassword'] == true,
        avatarFileId: _optStr(j['avatarFileId']),
      );
  Map<String, dynamic> toJson() =>
      {'id': id, 'email': email, 'displayName': displayName, 'phone': phone, 'title': title, if (mustChangePassword) 'mustChangePassword': true, if (avatarFileId != null) 'avatarFileId': avatarFileId};
}

class Org {
  final String id;
  final String name;
  final String? inviteCode;
  final String myRole;
  final int memberCount;
  Org({required this.id, required this.name, this.inviteCode, required this.myRole, required this.memberCount});
  bool get isAdmin => myRole == 'admin' || myRole == 'owner';
  factory Org.fromJson(Map<String, dynamic> j) => Org(
        id: _str(j['id']),
        name: _str(j['name']),
        inviteCode: j['inviteCode'] as String?,
        myRole: _str(j['myRole']),
        memberCount: _int(j['memberCount']),
      );
}

class Member {
  final String userId;
  final String displayName;
  final String email;
  final String phone;
  final String title;
  final String role;
  final String? departmentId;
  final String? departmentName;
  final String? avatarFileId;
  bool online;
  Member({
    required this.userId,
    required this.displayName,
    required this.email,
    this.phone = '',
    this.title = '',
    required this.role,
    this.departmentId,
    this.departmentName,
    this.online = false,
    this.avatarFileId,
  });
  factory Member.fromJson(Map<String, dynamic> j) => Member(
        userId: _str(j['userId']),
        displayName: _str(j['displayName']),
        email: _str(j['email']),
        phone: _str(j['phone']),
        title: _str(j['title']),
        role: _str(j['role']),
        departmentId: j['departmentId'] as String?,
        departmentName: j['departmentName'] as String?,
        online: j['online'] == true,
        avatarFileId: _optStr(j['avatarFileId']),
      );
}

class Department {
  final String id;
  final String? parentId;
  final String name;
  final int memberCount;
  Department({required this.id, this.parentId, required this.name, this.memberCount = 0});
  factory Department.fromJson(Map<String, dynamic> j) =>
      Department(id: _str(j['id']), parentId: j['parentId'] as String?, name: _str(j['name']), memberCount: _int(j['memberCount']));
}

class FileInfo {
  final String? uploaderId;
  final String id;
  final String name;
  final String mime;
  final int size;
  FileInfo({required this.id, required this.name, required this.mime, required this.size, this.uploaderId});
  bool get isImage => mime.startsWith('image/');
  factory FileInfo.fromJson(Map<String, dynamic> j) => FileInfo(id: _str(j['id']), name: _str(j['name']), mime: _str(j['mime']), size: _int(j['size']), uploaderId: j['uploaderId'] as String?);
  Map<String, dynamic> toJson() => {'id': id, 'name': name, 'mime': mime, 'size': size};
}

enum SendState { sent, sending, failed }

class Message {
  final String id;
  final String conversationId;
  final int seq;
  final String? senderId;
  final String senderName;
  final String? clientMsgId;
  final String type; // text | file | image | system
  final String body;
  final FileInfo? file;
  final String? replyTo;
  final DateTime createdAt;
  final bool recalled;
  final bool ding;
  final String forwardedFrom;
  final DateTime? expiresAt;
  final SendState state;
  final String? error;
  final List<Reaction> reactions;

  Message({
    required this.id,
    required this.conversationId,
    required this.seq,
    this.senderId,
    this.senderName = '',
    this.clientMsgId,
    required this.type,
    this.body = '',
    this.file,
    this.replyTo,
    required this.createdAt,
    this.recalled = false,
    this.ding = false,
    this.forwardedFrom = '',
    this.expiresAt,
    this.state = SendState.sent,
    this.error,
    this.reactions = const [],
  });

  bool get isSystem => type == 'system';
  bool get isSticker => type == 'sticker';
  String? myReaction(String userId) {
    for (final r in reactions) {
      if (r.userIds.contains(userId)) return r.emoji;
    }
    return null;
  }
  bool get isExpired => expiresAt != null && !expiresAt!.isAfter(DateTime.now());
  bool get isPending => state != SendState.sent;

  factory Message.fromJson(Map<String, dynamic> j) => Message(
        id: _str(j['id']),
        conversationId: _str(j['conversationId']),
        seq: _int(j['seq']),
        senderId: j['senderId'] as String?,
        senderName: _str(j['senderName']),
        clientMsgId: j['clientMsgId'] as String?,
        type: _str(j['type']),
        body: _str(j['body']),
        file: j['file'] is Map ? FileInfo.fromJson((j['file'] as Map).cast<String, dynamic>()) : null,
        replyTo: j['replyTo'] as String?,
        createdAt: _ms(j['createdAt']),
        recalled: j['recalled'] == true,
        ding: j['ding'] == true,
        forwardedFrom: _str(j['forwardedFrom']),
        expiresAt: j['expiresAt'] == null ? null : _ms(j['expiresAt']),
        reactions: [for (final r in (j['reactions'] as List? ?? const [])) Reaction.fromJson((r as Map).cast<String, dynamic>())],
      );

  Message copyWith({bool? recalled, String? body, SendState? state, String? error, FileInfo? file}) => Message(
        id: id,
        conversationId: conversationId,
        seq: seq,
        senderId: senderId,
        senderName: senderName,
        clientMsgId: clientMsgId,
        type: type,
        body: body ?? this.body,
        file: recalled == true ? null : (file ?? this.file),
        replyTo: replyTo,
        createdAt: createdAt,
        recalled: recalled ?? this.recalled,
        ding: ding,
        forwardedFrom: forwardedFrom,
        expiresAt: expiresAt,
        state: state ?? this.state,
        error: error,
        reactions: recalled == true ? const [] : reactions,
      );
}

/// Everyone who reacted to a message with one emoji.
class Reaction {
  final String emoji;
  final List<String> userIds;
  const Reaction(this.emoji, this.userIds);
  factory Reaction.fromJson(Map<String, dynamic> j) => Reaction(_str(j['emoji']), [for (final u in (j['userIds'] as List? ?? const [])) '$u']);
}

/// The quick reactions under a message (the server accepts only these).
const quickReactions = ['👍', '❤️', '😂', '😮', '😢', '🙏', '✅'];

final _stickerId = RegExp(r'^([a-z0-9]{1,20})/([a-z0-9_-]{1,40})$');

/// The server path of a sticker's picture ("pack/sticker"), or null if malformed.
String? stickerPath(String id, {bool thumb = false}) {
  final m = _stickerId.firstMatch(id);
  return m == null || m[1] == 'org' ? null : '/stickers/${m[1]}/${m[2]}${thumb ? '-t' : ''}.webp';
}

/// The id of an organization's own sticker (`org/<id>`), loaded signed in.
String? orgStickerId(String ref) {
  final m = _stickerId.firstMatch(ref);
  return m != null && m[1] == 'org' ? m[2] : null;
}

/// A sticker an organization's admins uploaded.
class OrgSticker {
  final String id;
  final String pack;
  final String label;
  const OrgSticker(this.id, this.pack, this.label);
  factory OrgSticker.fromJson(Map<String, dynamic> j) => OrgSticker(_str(j['id']), _str(j['pack']), _str(j['label']));
}

class GifResult {
  final String id;
  final String title;
  final int width;
  final int height;
  const GifResult(this.id, this.title, this.width, this.height);
  double get aspect => width > 0 && height > 0 ? width / height : 1;
}

/// One page of GIF search results (GIPHY, through the server).
class GifPage {
  final List<GifResult> gifs;
  final int? next;
  const GifPage(this.gifs, this.next);
  factory GifPage.fromJson(Map<String, dynamic> j) => GifPage([
        for (final g in (j['gifs'] as List? ?? const []).cast<Map>()) GifResult(_str(g['id']), _str(g['title']), _int(g['width']), _int(g['height'])),
      ], j['next'] == null ? null : _int(j['next']));
}

class Sticker {
  final String pack;
  final String id;
  final String label;
  final String? caption;
  const Sticker(this.pack, this.id, this.label, this.caption);
  String get ref => '$pack/$id';
}

class StickerPack {
  final String id;
  final String name;
  final bool animated;
  final String credit;
  final List<Sticker> stickers;
  const StickerPack(this.id, this.name, this.animated, this.credit, this.stickers);
}

/// The sticker packs the server ships (web/public/stickers/catalog.json).
class StickerCatalog {
  final List<StickerPack> packs;
  const StickerCatalog(this.packs);
  factory StickerCatalog.fromJson(Map<String, dynamic> j) => StickerCatalog([
        for (final p in (j['packs'] as List? ?? const []).cast<Map>())
          StickerPack(_str(p['id']), _str(p['name']), p['animated'] == true, _str(p['credit']), [
            for (final s in (p['stickers'] as List? ?? const []).cast<Map>()) Sticker(_str(p['id']), _str(s['id']), _str(s['label']), s['caption'] as String?),
          ]),
      ]);
  /// The organization's own packs (one per pack name) ahead of the built-in ones.
  StickerCatalog withOrg(List<OrgSticker> mine) {
    final byPack = <String, List<Sticker>>{};
    for (final s in mine) {
      (byPack[s.pack] ??= []).add(Sticker('org', s.id, s.label, null));
    }
    return StickerCatalog([
      for (final e in byPack.entries) StickerPack('org', e.key, true, 'สติกเกอร์ของโรงพยาบาล', e.value),
      ...packs,
    ]);
  }

  Sticker? find(String ref) {
    for (final p in packs) {
      for (final s in p.stickers) {
        if (s.ref == ref) return s;
      }
    }
    return null;
  }
}

class DingRecipient {
  final String userId;
  final String displayName;
  final DateTime? ackedAt;
  DingRecipient({required this.userId, required this.displayName, this.ackedAt});
  factory DingRecipient.fromJson(Map<String, dynamic> j) => DingRecipient(
    userId: _str(j['userId']), displayName: _str(j['displayName']),
    ackedAt: j['ackedAt'] == null ? null : _ms(j['ackedAt']),
  );
}

class ConvMember {
  final String userId;
  final String displayName;
  final String role;
  int lastReadSeq;
  bool online;
  final String? avatarFileId;
  ConvMember({required this.userId, required this.displayName, required this.role, this.lastReadSeq = 0, this.online = false, this.avatarFileId});
  factory ConvMember.fromJson(Map<String, dynamic> j) => ConvMember(
        userId: _str(j['userId']),
        displayName: _str(j['displayName']),
        role: _str(j['role']),
        lastReadSeq: _int(j['lastReadSeq']),
        online: j['online'] == true,
        avatarFileId: _optStr(j['avatarFileId']),
      );
}

class Conversation {
  final bool secret;
  final int retentionSeconds;
  final String id;
  final String type; // direct | group
  final String? orgId;
  String name;
  final String? peerId;
  /// The other person's profile picture in a direct chat.
  final String? peerAvatarFileId;
  int lastSeq;
  int lastReadSeq;
  int unread;
  bool muted;
  String myRole;
  int memberCount;
  DateTime updatedAt;
  Message? lastMessage;
  List<ConvMember>? members;

  Conversation({
    this.secret = false,
    this.retentionSeconds = 0,
    required this.id,
    required this.type,
    this.orgId,
    required this.name,
    this.peerId,
    this.peerAvatarFileId,
    required this.lastSeq,
    required this.lastReadSeq,
    required this.unread,
    required this.muted,
    required this.myRole,
    required this.memberCount,
    required this.updatedAt,
    this.lastMessage,
    this.members,
  });

  bool get isGroup => type == 'group';
  bool get isAdmin => myRole == 'owner' || myRole == 'admin';

  factory Conversation.fromJson(Map<String, dynamic> j) => Conversation(
        secret: j['secret'] == true,
        retentionSeconds: _int(j['retentionSeconds']),
        id: _str(j['id']),
        type: _str(j['type']),
        orgId: j['orgId'] as String?,
        name: _str(j['name']),
        peerId: j['peerId'] as String?,
        peerAvatarFileId: _optStr(j['peerAvatarFileId']),
        lastSeq: _int(j['lastSeq']),
        lastReadSeq: _int(j['lastReadSeq']),
        unread: _int(j['unread']),
        muted: j['muted'] == true,
        myRole: _str(j['myRole']),
        memberCount: _int(j['memberCount']),
        updatedAt: _ms(j['updatedAt']),
        lastMessage: j['lastMessage'] is Map ? Message.fromJson((j['lastMessage'] as Map).cast<String, dynamic>()) : null,
        members: j['members'] is List ? (j['members'] as List).map((e) => ConvMember.fromJson((e as Map).cast<String, dynamic>())).toList() : null,
      );
}

class AppNotification {
  final String id;
  final String type;
  final String title;
  final String body;
  final Map<String, dynamic> data;
  final DateTime createdAt;
  bool read;
  AppNotification({required this.id, required this.type, required this.title, required this.body, required this.data, required this.createdAt, required this.read});
  factory AppNotification.fromJson(Map<String, dynamic> j) => AppNotification(
        id: _str(j['id']),
        type: _str(j['type']),
        title: _str(j['title']),
        body: _str(j['body']),
        data: j['data'] is Map ? (j['data'] as Map).cast<String, dynamic>() : <String, dynamic>{},
        createdAt: _ms(j['createdAt']),
        read: j['read'] == true,
      );
}

class Participant {
  final String userId;
  final String displayName;
  final String response;
  final String? avatarFileId;
  Participant({required this.userId, required this.displayName, required this.response, this.avatarFileId});
  factory Participant.fromJson(Map<String, dynamic> j) =>
      Participant(userId: _str(j['userId']), displayName: _str(j['displayName']), response: _str(j['response']), avatarFileId: _optStr(j['avatarFileId']));
}

class CalendarEvent {
  final String id, title, description, location;
  final DateTime start, end;
  CalendarEvent({this.id = '', required this.title, this.description = '', this.location = '', required this.start, required this.end});
  factory CalendarEvent.fromJson(Map<String, dynamic> j) => CalendarEvent(id: _str(j['id']), title: _str(j['title']), description: _str(j['description']), location: _str(j['location']), start: _ms(j['startAt']), end: _ms(j['endAt']));
  Map<String, dynamic> toJson() => {'id': id, 'title': title, 'description': description, 'location': location, 'startAt': start.millisecondsSinceEpoch, 'endAt': end.millisecondsSinceEpoch};
}

class Meeting {
  final String id;
  final String orgId;
  final String organizerId;
  final String organizerName;
  final String title;
  final String description;
  final String location;
  final String onlineUrl;
  final DateTime startAt;
  final DateTime endAt;
  final String status;
  final String myResponse;
  final List<Participant> participants;
  Meeting({
    required this.id,
    required this.orgId,
    required this.organizerId,
    required this.organizerName,
    required this.title,
    required this.description,
    required this.location,
    required this.onlineUrl,
    required this.startAt,
    required this.endAt,
    required this.status,
    required this.myResponse,
    required this.participants,
  });
  bool get cancelled => status == 'cancelled';
  factory Meeting.fromJson(Map<String, dynamic> j) => Meeting(
        id: _str(j['id']),
        orgId: _str(j['orgId']),
        organizerId: _str(j['organizerId']),
        organizerName: _str(j['organizerName']),
        title: _str(j['title']),
        description: _str(j['description']),
        location: _str(j['location']),
        onlineUrl: _str(j['onlineUrl']),
        startAt: _ms(j['startAt']),
        endAt: _ms(j['endAt']),
        status: _str(j['status']),
        myResponse: _str(j['myResponse']),
        participants: (j['participants'] as List? ?? []).map((e) => Participant.fromJson((e as Map).cast<String, dynamic>())).toList(),
      );
}

class DeviceSession {
  final String id;
  final String deviceName;
  final String platform;
  final String ip;
  final DateTime createdAt;
  final DateTime lastUsedAt;
  final bool current;
  DeviceSession({required this.id, required this.deviceName, required this.platform, required this.ip, required this.createdAt, required this.lastUsedAt, required this.current});
  factory DeviceSession.fromJson(Map<String, dynamic> j) => DeviceSession(
        id: _str(j['id']),
        deviceName: _str(j['deviceName']),
        platform: _str(j['platform']),
        ip: _str(j['ip']),
        createdAt: _ms(j['createdAt']),
        lastUsedAt: _ms(j['lastUsedAt']),
        current: j['current'] == true,
      );
}

class AuditEntry {
  final String action;
  final String actorName;
  final String target;
  final String detail;
  final String ip;
  final DateTime createdAt;
  AuditEntry({required this.action, required this.actorName, required this.target, required this.detail, required this.ip, required this.createdAt});
  factory AuditEntry.fromJson(Map<String, dynamic> j) => AuditEntry(
        action: _str(j['action']),
        actorName: _str(j['actorName']),
        target: _str(j['target']),
        detail: _str(j['detail']),
        ip: _str(j['ip']),
        createdAt: _ms(j['createdAt']),
      );
}

/// A voice or video call started from a chat.
class ChatCall {
  final String id;
  final String conversationId;
  /// Group name; empty for a direct chat.
  final String conversationName;
  final bool isGroup;
  final String kind; // audio | video
  final String status; // ringing | active | ended
  final String outcome;
  final String callerId;
  final String callerName;
  final DateTime createdAt;
  /// userId -> state (ringing, joined, declined, missed, left)
  final Map<String, String> states;
  final Map<String, String> names;
  ChatCall({
    required this.id,
    required this.conversationId,
    required this.conversationName,
    required this.isGroup,
    required this.kind,
    required this.status,
    required this.outcome,
    required this.callerId,
    required this.callerName,
    required this.createdAt,
    required this.states,
    required this.names,
  });

  bool get isVideo => kind == 'video';
  String stateOf(String uid) => states[uid] ?? '';

  /// Still waiting for [uid] to answer.
  bool ringingFor(String uid) => status != 'ended' && stateOf(uid) == 'ringing';

  factory ChatCall.fromJson(Map<String, dynamic> j) {
    final states = <String, String>{};
    final names = <String, String>{};
    for (final m in (j['members'] as List? ?? const [])) {
      final mm = (m as Map).cast<String, dynamic>();
      states[mm['userId'] as String] = mm['state'] as String? ?? '';
      names[mm['userId'] as String] = mm['displayName'] as String? ?? '';
    }
    return ChatCall(
      id: j['id'] as String,
      conversationId: j['conversationId'] as String,
      conversationName: j['conversationName'] as String? ?? '',
      isGroup: j['isGroup'] as bool? ?? false,
      kind: j['kind'] as String? ?? 'audio',
      status: j['status'] as String? ?? 'ringing',
      outcome: j['outcome'] as String? ?? '',
      callerId: j['callerId'] as String? ?? '',
      callerName: j['callerName'] as String? ?? '',
      createdAt: DateTime.fromMillisecondsSinceEpoch((j['createdAt'] as num?)?.toInt() ?? 0),
      states: states,
      names: names,
    );
  }
}

/// An announcement (ประกาศ) from the organization.
class Announcement {
  final String id;
  final String orgId;
  final String title;
  final String body;
  final String authorName;
  final bool requireAck;
  final bool pinned;
  /// Department names; empty = the whole organization.
  final List<String> audience;
  final DateTime createdAt;
  final bool recipient;
  final DateTime? readAt;
  final DateTime? ackedAt;
  Announcement({
    required this.id,
    required this.orgId,
    required this.title,
    required this.body,
    required this.authorName,
    required this.requireAck,
    required this.pinned,
    required this.audience,
    required this.createdAt,
    required this.recipient,
    this.readAt,
    this.ackedAt,
  });

  /// Still waiting for this person: unread, or unacknowledged when asked.
  bool get pending => recipient && (requireAck ? ackedAt == null : readAt == null);

  static DateTime? _time(Object? v) => v is num ? DateTime.fromMillisecondsSinceEpoch(v.toInt()) : null;

  factory Announcement.fromJson(Map<String, dynamic> j) => Announcement(
        id: _str(j['id']),
        orgId: _str(j['orgId']),
        title: _str(j['title']),
        body: _str(j['body']),
        authorName: _str(j['authorName']),
        requireAck: j['requireAck'] == true,
        pinned: j['pinned'] == true,
        audience: [for (final a in (j['audience'] as List? ?? const [])) '$a'],
        createdAt: _time(j['createdAt']) ?? DateTime.fromMillisecondsSinceEpoch(0),
        recipient: j['recipient'] == true,
        readAt: _time(j['readAt']),
        ackedAt: _time(j['ackedAt']),
      );
}
