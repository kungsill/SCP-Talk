// "Do not disturb" and "in a meeting" (server: api/quiet.go). While quiet,
// messages still arrive but nothing notifies the person: the server sends no
// push and calls do not ring; the app shows no notification of its own.

int? _msOrNull(dynamic v) => v is num ? v.toInt() : null;

String _hhmm(DateTime t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

const quietLabels = {'dnd': 'ห้ามรบกวน', 'meeting': 'ประชุมอยู่'};
const quietIcons = {'dnd': '⛔', 'meeting': '📅'};

/// My own status: mode '' (available), 'dnd' or 'meeting'.
class MyStatus {
  final String mode;
  final DateTime? until;

  /// Set by being in an SCP Talk meeting room, not by hand.
  final bool auto;
  const MyStatus({this.mode = '', this.until, this.auto = false});

  static const available = MyStatus();

  factory MyStatus.fromJson(Map<String, dynamic> j) {
    final u = _msOrNull(j['until']);
    return MyStatus(mode: '${j['mode'] ?? ''}', until: u == null ? null : DateTime.fromMillisecondsSinceEpoch(u), auto: j['auto'] == true);
  }

  /// Quiet at [now]: a mode set, with no end or an end still ahead.
  bool quietAt(DateTime now) => mode.isNotEmpty && (until == null || until!.isAfter(now));

  /// "ห้ามรบกวน ถึง 15:30", "ประชุมอยู่" or "ว่าง".
  String textAt(DateTime now) {
    if (!quietAt(now)) return 'ว่าง';
    return (quietLabels[mode] ?? mode) + (until != null ? ' ถึง ${_hhmm(until!)}' : '');
  }
}

/// How long to stay quiet: a few lengths, until 08:00, or until turned off (until null).
List<({String label, DateTime? until})> quietChoices(DateTime now) {
  var at8 = DateTime(now.year, now.month, now.day, 8);
  final tomorrow = !at8.isAfter(now);
  if (tomorrow) at8 = DateTime(now.year, now.month, now.day + 1, 8);
  return [
    (label: '30 นาที', until: now.add(const Duration(minutes: 30))),
    (label: '1 ชั่วโมง', until: now.add(const Duration(hours: 1))),
    (label: '2 ชั่วโมง', until: now.add(const Duration(hours: 2))),
    (label: tomorrow ? 'ถึงพรุ่งนี้ 08:00' : 'ถึง 08:00', until: at8),
    (label: 'จนกว่าจะปิดเอง', until: null),
  ];
}

/// Someone else as others see them: online, duty from clocking in, and a quiet status.
class Presence {
  final String status; // on_duty | off_duty | online | offline
  final DateTime? since;
  final bool online;
  final String quiet; // '' | dnd | meeting
  final DateTime? quietUntil;
  const Presence({required this.status, this.since, this.online = false, this.quiet = '', this.quietUntil});

  factory Presence.fromJson(Map<String, dynamic> j) {
    final st = '${j['status'] ?? 'offline'}';
    final since = _msOrNull(j['since']);
    final qu = _msOrNull(j['quietUntil']);
    return Presence(
      status: st,
      since: since == null ? null : DateTime.fromMillisecondsSinceEpoch(since),
      // An older server without "online": on duty counted as online, as before.
      online: j['online'] is bool ? j['online'] as bool : (st == 'online' || st == 'on_duty'),
      quiet: '${j['quiet'] ?? ''}',
      quietUntil: qu == null ? null : DateTime.fromMillisecondsSinceEpoch(qu),
    );
  }

  /// "ออนไลน์ · กำลังปฏิบัติงาน (เข้างาน 08:05)".
  String get text {
    final parts = [online ? 'ออนไลน์' : 'ออฟไลน์'];
    if (status == 'on_duty') parts.add('กำลังปฏิบัติงาน${since != null ? ' (เข้างาน ${_hhmm(since!)})' : ''}');
    if (status == 'off_duty') parts.add('นอกเวลางาน${since != null ? ' (ออกงาน ${_hhmm(since!)})' : ''}');
    return parts.join(' · ');
  }

  /// "⛔ ห้ามรบกวน ถึง 16:00", or null when available.
  String? get quietText {
    if (quiet.isEmpty) return null;
    return '${quietIcons[quiet] ?? ''} ${quietLabels[quiet] ?? quiet}${quietUntil != null ? ' ถึง ${_hhmm(quietUntil!)}' : ''}';
  }
}
