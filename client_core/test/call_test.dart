import 'package:client_core/client_core.dart';
import 'package:test/test.dart';

Map<String, dynamic> j({String status = 'ringing', String bobState = 'ringing'}) => {
      'id': 'k1', 'conversationId': 'c1', 'conversationName': '', 'isGroup': false, 'orgId': 'o1',
      'kind': 'video', 'status': status, 'outcome': '', 'callerId': 'a', 'callerName': 'Ann', 'createdAt': 1700000000000,
      'answeredAt': null, 'endedAt': null,
      'members': [
        {'userId': 'a', 'displayName': 'Ann', 'state': 'joined'},
        {'userId': 'b', 'displayName': 'Bob', 'state': bobState},
      ],
    };

void main() {
  test('a call rings a member until they answer, decline or it ends', () {
    final c = ChatCall.fromJson(j());
    expect([c.id, c.conversationId, c.callerName, c.isVideo, c.isGroup], ['k1', 'c1', 'Ann', true, false]);
    expect(c.createdAt, DateTime.fromMillisecondsSinceEpoch(1700000000000));
    expect(c.stateOf('b'), 'ringing');
    expect(c.ringingFor('b'), isTrue);
    expect(c.ringingFor('a'), isFalse);
    expect(ChatCall.fromJson(j(bobState: 'joined')).ringingFor('b'), isFalse);
    expect(ChatCall.fromJson(j(status: 'ended')).ringingFor('b'), isFalse);
    expect(c.stateOf('nobody'), '');
  });
}
