import 'dart:async';

import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scp_talk/ui/call_screen.dart';

ChatCall ringing({String me = 'me', String state = 'ringing', String status = 'ringing'}) => ChatCall(
      id: 'k1', conversationId: 'c1', conversationName: '', isGroup: false, kind: 'video', status: status, outcome: '',
      callerId: 'ann', callerName: 'Ann', createdAt: DateTime.now(), states: {'ann': 'joined', me: state}, names: {'ann': 'Ann', me: 'ฉัน'});

class CallApi extends ScpApi {
  CallApi() : super(baseUrl: 'http://localhost', store: MemorySessionStore(), platform: 'android', deviceName: 'test');
  final declined = <String>[];
  @override
  Future<void> declineCall(String id) async => declined.add(id);
}

Future<void> host(WidgetTester tester, Widget page) async {
  await tester.pumpWidget(MaterialApp(
    home: Builder(builder: (ctx) => TextButton(onPressed: () => Navigator.of(ctx).push(MaterialPageRoute(builder: (_) => page)), child: const Text('go'))),
  ));
  await tester.tap(find.text('go'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('incoming call: shows who is calling; decline tells the server and closes', (tester) async {
    final api = CallApi();
    await host(tester, IncomingCallPage(call: ringing(), api: api, me: 'me', onAnswer: (_) {}));
    expect(find.text('Ann'), findsOneWidget);
    expect(find.text('วิดีโอคอลเข้า'), findsOneWidget);
    await tester.tap(find.byTooltip('ปฏิเสธ'));
    await tester.pumpAndSettle();
    expect(api.declined, ['k1']);
    expect(find.byType(IncomingCallPage), findsNothing);
  });

  testWidgets('incoming call: answering hands over to the call screen', (tester) async {
    String? answered;
    await host(tester, IncomingCallPage(call: ringing(), api: CallApi(), me: 'me', onAnswer: (c) => answered = c.id));
    await tester.tap(find.byTooltip('รับสาย'));
    await tester.pumpAndSettle();
    expect(answered, 'k1');
    expect(find.byType(IncomingCallPage), findsNothing);
  });

  testWidgets('incoming call closes by itself when answered elsewhere or ended', (tester) async {
    final updates = StreamController<ChatCall>.broadcast();
    await host(tester, IncomingCallPage(call: ringing(), api: CallApi(), me: 'me', onAnswer: (_) {}, updates: updates.stream));
    updates.add(ringing(status: 'ended'));
    await tester.pumpAndSettle();
    expect(find.byType(IncomingCallPage), findsNothing);
    await updates.close();
  });

  test('call records in chat are recognised', () {
    expect(callRecordIcon('system', 'ann', 'โทรเสียง · 5:32'), Icons.call);
    expect(callRecordIcon('system', 'ann', 'วิดีโอคอล · 0:12'), Icons.videocam);
    expect(callRecordIcon('system', 'ann', 'โทรเสียง · ไม่มีผู้รับสาย'), Icons.phone_missed);
    expect(callRecordIcon('system', null, 'สมศรี สร้างกลุ่ม'), isNull);
    expect(callRecordIcon('text', 'ann', 'โทรเสียง · 5:32'), isNull);
  });
}
