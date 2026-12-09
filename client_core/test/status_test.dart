import 'package:client_core/client_core.dart';
import 'package:test/test.dart';

void main() {
  final now = DateTime(2026, 12, 9, 14);

  test('my status is quiet until its end, or until turned off', () {
    expect(MyStatus.available.quietAt(now), isFalse);
    expect(const MyStatus(mode: 'dnd').quietAt(now), isTrue);
    expect(MyStatus(mode: 'meeting', until: now).quietAt(now), isFalse);
    final s = MyStatus.fromJson({'mode': 'meeting', 'until': DateTime(2026, 12, 9, 15, 30).millisecondsSinceEpoch, 'auto': true});
    expect(s.auto, isTrue);
    expect(s.textAt(now), 'ประชุมอยู่ ถึง 15:30');
    expect(MyStatus.fromJson({'mode': ''}).textAt(now), 'ว่าง');
    expect(MyStatus.fromJson({'mode': 'dnd'}).textAt(now), 'ห้ามรบกวน');
  });

  test('quiet choices: lengths, 08:00 next and until turned off', () {
    final c = quietChoices(now);
    expect(c.map((x) => x.label), ['30 นาที', '1 ชั่วโมง', '2 ชั่วโมง', 'ถึงพรุ่งนี้ 08:00', 'จนกว่าจะปิดเอง']);
    expect(c[1].until, now.add(const Duration(hours: 1)));
    expect(c[3].until, DateTime(2026, 12, 10, 8));
    expect(c[4].until, isNull);
    final early = quietChoices(DateTime(2026, 12, 9, 6));
    expect(early[3].label, 'ถึง 08:00');
    expect(early[3].until, DateTime(2026, 12, 9, 8));
  });

  test('presence shows online, duty and quiet side by side', () {
    final p = Presence.fromJson({
      'status': 'on_duty',
      'since': DateTime(2026, 12, 9, 8, 5).millisecondsSinceEpoch,
      'online': false,
      'quiet': 'dnd',
      'quietUntil': DateTime(2026, 12, 9, 16).millisecondsSinceEpoch,
    });
    expect(p.text, 'ออฟไลน์ · กำลังปฏิบัติงาน (เข้างาน 08:05)');
    expect(p.quietText, '⛔ ห้ามรบกวน ถึง 16:00');
    final q = Presence.fromJson({'status': 'off_duty', 'online': true, 'quiet': 'meeting'});
    expect(q.text, 'ออนไลน์ · นอกเวลางาน');
    expect(q.quietText, '📅 ประชุมอยู่');
    // An older server without "online": on duty counted as online.
    expect(Presence.fromJson({'status': 'on_duty'}).online, isTrue);
    expect(Presence.fromJson({'status': 'online'}).quietText, isNull);
  });
}
