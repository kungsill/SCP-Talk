import 'dart:async';

import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:scp_talk/services/notifier.dart';
import 'package:scp_talk/state/app_state.dart';
import 'package:scp_talk/ui/chat_page.dart';
import 'package:scp_talk/ui/home_page.dart';
import 'package:scp_talk/ui/status_sheet.dart';

final _time = DateTime(2026, 12, 9, 10);

class StatusApi extends ScpApi {
  StatusApi() : super(baseUrl: 'http://localhost', store: MemorySessionStore(), platform: 'android', deviceName: 'test');
  final sets = <(String, DateTime?)>[];
  Presence peer = const Presence(status: 'online', online: true, quiet: 'dnd');

  @override
  Future<MyStatus> setMyStatus(String mode, {DateTime? until}) async {
    sets.add((mode, until));
    return MyStatus(mode: mode, until: until);
  }

  @override
  Future<MyStatus> myStatus() async => MyStatus.available;

  @override
  Future<Map<String, Presence>> presence(List<String> ids) async => {for (final id in ids) id: peer};

  @override
  Future<List<Message>> messages(String conversationId, {int? before, int? after, int limit = 50}) async => [];

  @override
  Future<List<Message>> pendingDings(String conversationId) async => [];

  @override
  Future<void> markRead(String id, int seq) async {}
}

Conversation direct(String id) => Conversation(
      id: id,
      type: 'direct',
      name: 'สมศรี',
      peerId: 'peer',
      lastSeq: 1,
      lastReadSeq: 0,
      unread: 0,
      muted: false,
      myRole: 'member',
      memberCount: 2,
      updatedAt: _time,
    );

Message msg(String conv, {bool ding = false}) =>
    Message(id: 'm-$conv-$ding', conversationId: conv, seq: 2, type: 'text', body: 'สวัสดี', ding: ding, senderId: 'peer', senderName: 'สมศรี', createdAt: _time);

void main() {
  late AppState state;
  late StatusApi api;
  late StreamSubscription<void> changes;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await initializeDateFormatting('th');
    api = StatusApi();
    state = AppState(prefs: await SharedPreferences.getInstance(), notifier: Notifier(), sessionStore: MemorySessionStore())..api = api;
    state.engine = ChatEngine(api, RealtimeClient(api), MemoryKeyValueStore());
    changes = state.engine!.changes.listen((_) => state.notifyListeners());
  });
  tearDown(() async {
    await changes.cancel();
    state.dispose();
    api.close();
  });
  Future<void> show(WidgetTester tester, Widget page) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: state, child: MaterialApp(home: page)));
    await tester.pumpAndSettle();
  }

  testWidgets('set "do not disturb" for an hour from the Me page, then back to available', (tester) async {
    await show(tester, const Scaffold(body: MyStatusTile()));
    expect(find.text('ว่าง · แจ้งเตือนตามปกติ'), findsOneWidget);
    await tester.tap(find.byKey(const Key('my-status')));
    await tester.pumpAndSettle();
    final before = DateTime.now();
    await tester.tap(find.byKey(const Key('status-dnd-1 ชั่วโมง')));
    await tester.pumpAndSettle();
    expect(api.sets.single.$1, 'dnd');
    expect(api.sets.single.$2!.difference(before).inMinutes, inInclusiveRange(59, 60));
    expect(find.textContaining('ห้ามรบกวน ถึง'), findsOneWidget);
    expect(find.textContaining('ไม่มีการแจ้งเตือน'), findsOneWidget);

    await tester.tap(find.byKey(const Key('my-status')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('status-free')));
    await tester.pumpAndSettle();
    expect(api.sets.last.$1, '');
    expect(find.text('ว่าง · แจ้งเตือนตามปกติ'), findsOneWidget);
  });

  testWidgets('the Me tab shows a coloured dot while quiet', (tester) async {
    await show(tester, const HomePage());
    expect(find.byKey(const Key('quiet-dot')), findsNothing);
    await state.engine!.setMyStatus('meeting');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('quiet-dot')), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test('while quiet the app shows no notification of its own, DING included', () async {
    state.engine!.adopt(direct('d1'));
    state.appInForeground = false;
    expect(state.notifiesFor(msg('d1')), isTrue);
    await state.engine!.setMyStatus('dnd');
    expect(state.notifiesFor(msg('d1')), isFalse);
    expect(state.notifiesFor(msg('d1', ding: true)), isFalse);
    // An end in the past is over.
    state.engine!.myStatus = MyStatus(mode: 'dnd', until: DateTime.now().subtract(const Duration(minutes: 1)));
    expect(state.notifiesFor(msg('d1', ding: true)), isTrue);
  });

  testWidgets('a direct chat shows the other person\'s status and a note above the composer', (tester) async {
    state.engine!.adopt(direct('d1'));
    await show(tester, const ChatPage(conversationId: 'd1'));
    expect(find.textContaining('ออนไลน์ · ⛔ ห้ามรบกวน'), findsOneWidget);
    expect(find.byKey(const Key('peer-quiet')), findsOneWidget);
    expect(find.textContaining('สมศรีจะไม่ได้รับการแจ้งเตือน'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1)); // the read receipt goes out
    await tester.pumpWidget(const SizedBox.shrink());

    // Available: no note.
    api.peer = const Presence(status: 'on_duty', online: true);
    await show(tester, const ChatPage(conversationId: 'd1'));
    expect(find.textContaining('กำลังปฏิบัติงาน'), findsOneWidget);
    expect(find.byKey(const Key('peer-quiet')), findsNothing);
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
