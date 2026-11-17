import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:scp_talk/ui/chat_fun.dart';
import 'package:scp_talk/ui/chat_list_page.dart';

Message msg(Map<String, dynamic> extra) => Message.fromJson({'id': 'm1', 'conversationId': 'c', 'seq': 1, 'type': 'text', 'body': 'ส่งเวรแล้ว', 'createdAt': 0, ...extra});

Conversation conv(Map<String, dynamic> j) => Conversation.fromJson({'type': 'group', 'name': '', 'lastSeq': 0, 'lastReadSeq': 0, 'unread': 0, 'memberCount': 3, 'updatedAt': 0, ...j});

Member person(String id, String name, String dept) => Member.fromJson({'userId': id, 'displayName': name, 'email': '', 'title': '', 'role': 'member', 'departmentName': dept});

void main() {
  testWidgets('reaction chips show counts and toggle my reaction', (tester) async {
    final picked = <String?>[];
    final m = msg({
      'reactions': [
        {'emoji': '👍', 'userIds': ['a', 'me']},
        {'emoji': '❤️', 'userIds': ['b']},
      ],
    });
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ReactionChips(message: m, me: 'me', nameOf: (u) => 'คน $u', onReact: picked.add))));
    expect(find.text('👍 2'), findsOneWidget);
    expect(find.text('❤️'), findsOneWidget);
    await tester.tap(find.text('👍 2')); // mine: take it back
    await tester.tap(find.text('❤️')); // not mine: switch to it
    expect(picked, [null, '❤️']);
    expect(find.byTooltip('คน a, คุณ'), findsOneWidget);
  });

  testWidgets('a recalled message shows no reactions', (tester) async {
    final m = msg({'recalled': true, 'reactions': [{'emoji': '👍', 'userIds': ['a']}]});
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ReactionChips(message: m, me: 'me', nameOf: (u) => u, onReact: (_) {}))));
    expect(find.text('👍'), findsNothing);
  });

  testWidgets('the message menu reaction row returns the emoji, or clears mine', (tester) async {
    String? got;
    await tester.pumpWidget(MaterialApp(home: Builder(builder: (ctx) => TextButton(onPressed: () async => got = await showMenu<String>(context: ctx, position: const RelativeRect.fromLTRB(0, 0, 0, 0), items: const [ReactionPickerItem(current: '😂')]), child: const Text('open')))));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('react-🙏')));
    await tester.pumpAndSettle();
    expect(got, 'react:🙏');
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('react-😂')));
    await tester.pumpAndSettle();
    expect(got, 'react:');
  });

  testWidgets('forward sheet: recent chats, then people without a chat, searchable, never secret rooms', (tester) async {
    SendTargets? got;
    final conversations = [
      conv({'id': 'g1', 'name': 'เวรดึก ER', 'updatedAt': 5}),
      conv({'id': 'd1', 'type': 'direct', 'name': 'สมชาย ใจดี', 'peerId': 'u1', 'updatedAt': 9, 'memberCount': 2}),
      conv({'id': 's1', 'name': 'ห้องลับ', 'secret': true}),
    ];
    final people = [person('u1', 'สมชาย ใจดี', 'ER'), person('u2', 'สมหญิง รักงาน', 'เภสัชกรรม'), person('me', 'ฉันเอง', '')];
    tester.view.physicalSize = const Size(900, 1600);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(home: Builder(builder: (ctx) => TextButton(onPressed: () async => got = await pickSendTargets(ctx, title: 'ส่งต่อไปยัง', what: 'ส่งเวรแล้ว', conversations: conversations, people: people, me: 'me'), child: const Text('open')))));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('ห้องลับ'), findsNothing);
    expect(find.text('ฉันเอง'), findsNothing);
    final order = tester.widgetList<CheckboxListTile>(find.byType(CheckboxListTile)).map((t) => (t.key as ValueKey).value).toList();
    expect(order, ['target-conv-d1', 'target-conv-g1', 'target-person-u2']);
    await tester.enterText(find.byKey(const Key('target-search')), 'เภสัช');
    await tester.pumpAndSettle();
    expect(find.byType(CheckboxListTile), findsOneWidget);
    await tester.tap(find.byKey(const Key('target-person-u2')));
    await tester.enterText(find.byKey(const Key('target-search')), '');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('target-conv-g1')));
    await tester.pumpAndSettle();
    expect(find.text('ส่ง (2)'), findsOneWidget);
    await tester.tap(find.byKey(const Key('target-send')));
    await tester.pumpAndSettle();
    expect(got?.conversations, ['g1']);
    expect(got?.people, ['u2']);
  });

  test('sticker messages read as a sticker in the chat list', () {
    expect(previewOf(msg({'type': 'sticker', 'body': 'noto/1f602', 'senderId': 'me'}), 'me'), 'คุณ: ส่งสติกเกอร์');
  });
}
