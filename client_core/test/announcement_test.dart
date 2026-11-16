import 'package:client_core/client_core.dart';
import 'package:test/test.dart';

Map<String, dynamic> j({bool ack = false, bool recipient = true, int? readAt, int? ackedAt}) => {
      'id': 'a1', 'orgId': 'o1', 'title': 'ปิดลิฟต์', 'body': 'เสาร์นี้', 'authorId': 'u', 'authorName': 'HRD',
      'requireAck': ack, 'pinned': true, 'audience': ['งานผู้ป่วยนอก'], 'createdAt': 1700000000000,
      'recipient': recipient, 'readAt': readAt, 'ackedAt': ackedAt,
    };

void main() {
  test('an announcement is pending until read, or acknowledged when asked', () {
    final a = Announcement.fromJson(j());
    expect([a.title, a.body, a.authorName, a.pinned, a.audience], ['ปิดลิฟต์', 'เสาร์นี้', 'HRD', true, ['งานผู้ป่วยนอก']]);
    expect(a.createdAt, DateTime.fromMillisecondsSinceEpoch(1700000000000));
    expect(a.pending, isTrue);
    expect(Announcement.fromJson(j(readAt: 1)).pending, isFalse);
    expect(Announcement.fromJson(j(ack: true, readAt: 1)).pending, isTrue);
    expect(Announcement.fromJson(j(ack: true, readAt: 1, ackedAt: 2)).pending, isFalse);
    expect(Announcement.fromJson(j(recipient: false)).pending, isFalse);
  });
}
