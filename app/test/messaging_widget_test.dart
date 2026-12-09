import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:scp_talk/services/notifier.dart';
import 'package:scp_talk/state/app_state.dart';
import 'package:scp_talk/ui/chat_list_page.dart';
import 'package:scp_talk/ui/home_page.dart';
import 'package:scp_talk/ui/workbench_page.dart';
import 'package:scp_talk/ui/chat_page.dart';
import 'package:scp_talk/ui/login_page.dart';
import 'package:scp_talk/ui/forced_password_page.dart';
import 'package:scp_talk/ui/announcement_dialog.dart';
import 'package:scp_talk/ui/message_search_page.dart';
import 'package:scp_talk/ui/calendar_page.dart';
import 'package:scp_talk/ui/security_page.dart';
import 'package:scp_talk/ui/secret_keys_page.dart';

final _time = DateTime(2026, 11, 4, 10);
Conversation room(String id, String name) => Conversation(
  id: id,
  type: 'group',
  name: name,
  lastSeq: 1,
  lastReadSeq: 0,
  unread: 1,
  muted: false,
  myRole: 'member',
  memberCount: 2,
  updatedAt: _time,
);
Message message(String id, String conv, String body, {bool ding = false}) =>
    Message(
      id: id,
      conversationId: conv,
      seq: 1,
      type: 'text',
      body: body,
      ding: ding,
      senderId: 'sender',
      senderName: 'พยาบาล',
      createdAt: _time,
    );

class FakeApi extends ScpApi {
  FakeApi()
    : super(
        baseUrl: 'http://localhost',
        store: MemorySessionStore(),
        platform: 'windows',
        deviceName: 'test',
      );
  List<Message> searchResults = [];
  List<Message> pending = [];
  List<Message> history = [];
  List<String>? forwardedTo;
  String? query;
  int ackCount = 0;
  bool mfaEnabled = false;
  CalendarEvent? savedEvent;
  String? repliedTo;
  @override
  Future<Map<String, dynamic>> securityState() async => {
    'mfaEnabled': mfaEnabled,
    'smsConfigured': false,
    'verifiedPhone': '',
  };
  @override
  Future<Map<String, dynamic>> setupMfa(String password) async => {
    'secret': 'JBSWY3DPEHPK3PXP',
    'uri': 'otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP',
  };
  @override
  Future<List<String>> enableMfa(String code) async {
    mfaEnabled = true;
    return ['backup-code-one'];
  }

  @override
  Future<CalendarEvent> saveCalendar(CalendarEvent e) async {
    savedEvent = e;
    return e;
  }

  @override
  Future<Message> sendMessage(
    String convId, {
    required String clientMsgId,
    String type = 'text',
    String body = '',
    String? fileId,
    String? replyTo,
    bool ding = false,
  }) async {
    repliedTo = replyTo;
    return Message(
      id: 'sent',
      clientMsgId: clientMsgId,
      conversationId: convId,
      seq: 2,
      type: type,
      body: body,
      replyTo: replyTo,
      senderId: 'me',
      createdAt: _time,
      ding: ding,
    );
  }

  @override
  User get me => User(id: 'me', email: 'me@example.test', displayName: 'ฉัน');
  @override
  Future<List<Message>> searchMessages(String q, {int limit = 100}) async {
    query = q;
    return searchResults;
  }

  @override
  Future<Conversation> conversation(String id) async => room(id, 'ทีมเวร');
  @override
  Future<List<Message>> messages(
    String convId, {
    int? before,
    int? after,
    int limit = 50,
  }) async => history;
  @override
  Future<List<Conversation>> conversations() async => [
    room('one', 'ทีมเวร'),
    room('two', 'เภสัชกรรม'),
  ];
  @override
  Future<(List<AppNotification>, int)> notifications({
    bool unreadOnly = false,
  }) async => (<AppNotification>[], 0);
  @override
  Future<List<Message>> forwardMessage(String id, List<String> to) async {
    forwardedTo = to;
    return [];
  }

  @override
  Future<List<Message>> pendingDings(String convId) async => List.of(pending);
  @override
  Future<void> ackDing(String id) async {
    ackCount++;
    pending.removeWhere((m) => m.id == id);
  }

  @override
  Future<void> markRead(String id, int seq) async {}
}

/// A saved session the server no longer accepts (revoked or expired).
class RejectedSessionApi extends FakeApi {
  @override
  Future<bool> restore() async => true;
  @override
  Future<List<Org>> orgs() async => throw ApiException(401, 'unauthorized', 'กรุณาเข้าสู่ระบบ');
}

Announcement ann(String id, String title, {bool ack = false, bool pinned = false, int day = 1, bool read = false}) => Announcement(
      id: id, orgId: 'o1', title: title, body: 'รายละเอียด $title', authorName: 'HRD', requireAck: ack, pinned: pinned,
      audience: const [], createdAt: DateTime(2026, 11, day), recipient: true, readAt: read ? DateTime(2026, 11, day) : null);

class AnnouncementApi extends FakeApi {
  final read = <String>[];
  final acked = <String>[];
  @override
  Future<List<Announcement>> announcements(String orgId) async => [
        ann('old', 'ตรวจสุขภาพประจำปี', day: 1),
        ann('lift', 'ปิดลิฟต์ตึก 2', ack: true, pinned: true, day: 2),
        ann('seen', 'อ่านแล้ว', day: 3, read: true),
      ];
  @override
  Future<void> readAnnouncement(String id) async => read.add(id);
  @override
  Future<void> ackAnnouncement(String id) async => acked.add(id);
}

/// A restored session whose user still has the temporary staff password.
class TempPasswordApi extends FakeApi {
  @override
  Future<bool> restore() async => true;
  @override
  Future<List<Org>> orgs() async => changed.isEmpty
      ? throw ApiException(403, 'password_change_required', 'กรุณาเปลี่ยนรหัสผ่านก่อนใช้งาน')
      : [];
  final List<String> changed = [];
  @override
  Future<void> changePassword(String current, String next) async => changed.addAll([current, next]);
  @override
  Future<User> getMe() async => User(id: 'u', email: '', displayName: 'นางสมศรี ใจดี');
}

void main() {
  late AppState state;
  late FakeApi api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await initializeDateFormatting('th');
    api = FakeApi();
    state = AppState(
      prefs: await SharedPreferences.getInstance(),
      notifier: Notifier(),
      sessionStore: MemorySessionStore(),
    )..api = api;
    state.engine = ChatEngine(api, RealtimeClient(api), MemoryKeyValueStore());
  });
  tearDown(() {
    state.dispose();
    api.close();
  });
  Future<void> show(WidgetTester tester, Widget page) async {
    await tester.pumpWidget(
      ChangeNotifierProvider.value(
        value: state,
        child: MaterialApp(home: page),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('workbench lists office and knowledge apps; organization only for admins', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);
    await show(tester, const WorkbenchPage(isAdmin: false));
    for (final label in ['อนุมัติ', 'ลงเวลา', 'งาน', 'ฟอร์ม', 'ประชุม', 'ไฟล์', 'เอกสาร', 'คลังความรู้']) {
      expect(find.text(label), findsOneWidget, reason: label);
    }
    expect(find.text('งานสำนักงาน'), findsOneWidget);
    expect(find.text('องค์กร'), findsNothing);
    await show(tester, const WorkbenchPage(isAdmin: true));
    expect(find.text('องค์กร'), findsOneWidget);
  });

  testWidgets('phone home has DingTalk-style tabs in order', (tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);
    await show(tester, const HomePage());
    final bar = find.byType(NavigationBar);
    expect(bar, findsOneWidget);
    final labels = tester.widgetList<NavigationDestination>(find.descendant(of: bar, matching: find.byType(NavigationDestination))).map((d) => d.label).toList();
    expect(labels, ['แชต', 'เอกสาร', 'พื้นที่ทำงาน', 'รายชื่อ', 'ฉัน']);
  });

  test('a saved session the server rejects opens the login page instead of failing startup', () async {
    final rejected = RejectedSessionApi();
    state.api = rejected;
    await state.resumeSession();
    expect(state.status, AppStatus.loggedOut);
    rejected.close();
  });

  testWidgets('login accepts a national ID or an email', (tester) async {
    await show(tester, const LoginPage());
    expect(find.text('เลขบัตรประชาชนหรืออีเมล'), findsOneWidget);
    Future<String?> check(String v) async {
      await tester.enterText(find.byKey(const Key('email')), v);
      await tester.ensureVisible(find.byKey(const Key('submit')));
      await tester.tap(find.byKey(const Key('submit')));
      await tester.pumpAndSettle();
      return find.text('เลขบัตรประชาชนหรืออีเมลไม่ถูกต้อง').evaluate().isEmpty ? null : 'bad';
    }
    expect(await check('1-1017-00230-70-1'), isNull);
    expect(await check('nurse@hospital.go.th'), isNull);
    expect(await check('12345'), 'bad');
  });

  test('a restored session on the temporary password opens the new-password page', () async {
    final temp = TempPasswordApi();
    state.api = temp;
    await state.resumeSession();
    expect(state.status, AppStatus.mustChangePassword);
    temp.close();
  });

  testWidgets('the new-password page refuses the temporary password and then lets the user in', (tester) async {
    final temp = TempPasswordApi();
    state.api = temp;
    await state.resumeSession();
    await show(tester, const ForcedPasswordPage());
    expect(find.text('ตั้งรหัสผ่านใหม่'), findsWidgets);
    await tester.enterText(find.byKey(const Key('current-password')), 'Scp.temp@123');
    await tester.enterText(find.byKey(const Key('new-password')), 'Scp.temp@123');
    await tester.enterText(find.byKey(const Key('confirm-password')), 'Scp.temp@123');
    await tester.tap(find.byKey(const Key('save-password')));
    await tester.pumpAndSettle();
    expect(find.text('รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเริ่มต้น'), findsOneWidget);
    expect(temp.changed, isEmpty);
    await tester.enterText(find.byKey(const Key('new-password')), 'MyOwn2569x');
    await tester.enterText(find.byKey(const Key('confirm-password')), 'MyOwn2569x');
    await tester.tap(find.byKey(const Key('save-password')));
    await tester.pumpAndSettle();
    expect(temp.changed, ['Scp.temp@123', 'MyOwn2569x']);
    expect(state.status, AppStatus.noOrg);
    // The app opened for real: stop its chat engine so no timers outlive the test.
    await tester.runAsync(() async => state.engine?.stop());
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(minutes: 1));
    temp.close();
  });

  testWidgets('pending announcements pop up one at a time, pinned first; acknowledge or close', (tester) async {
    final a = AnnouncementApi();
    await show(tester, Builder(builder: (ctx) => TextButton(onPressed: () => showPendingAnnouncements(ctx, a, 'o1'), child: const Text('go'))));
    await tester.tap(find.text('go'));
    await tester.pumpAndSettle();
    expect(find.text('ปิดลิฟต์ตึก 2'), findsOneWidget);
    expect(find.text('รายละเอียด ปิดลิฟต์ตึก 2'), findsOneWidget);
    expect(find.text('ปิด'), findsNothing); // must be acknowledged
    await tester.tap(find.text('รับทราบ'));
    await tester.pumpAndSettle();
    expect(a.acked, ['lift']);
    expect(find.text('ตรวจสุขภาพประจำปี'), findsOneWidget);
    await tester.tap(find.text('ปิด'));
    await tester.pumpAndSettle();
    expect(a.read, ['old']);
    expect(find.byType(AlertDialog), findsNothing);
    expect(find.text('อ่านแล้ว'), findsNothing);
    a.close();
  });

  testWidgets('chat list has the notifications bell', (tester) async {
    await show(tester, ChatListPage(onOpen: (_) {}));
    expect(find.byTooltip('แจ้งเตือน'), findsOneWidget);
  });

  testWidgets('login validates required fields before submitting', (
    tester,
  ) async {
    await show(tester, const LoginPage());
    await tester.ensureVisible(find.byKey(const Key('submit')));
    await tester.tap(find.byKey(const Key('submit')));
    await tester.pumpAndSettle();
    expect(find.text('กรุณาระบุที่อยู่เซิร์ฟเวอร์'), findsOneWidget);
    expect(find.text('กรุณาระบุเลขบัตรประชาชนหรืออีเมล'), findsOneWidget);
    expect(find.text('กรุณาระบุรหัสผ่าน'), findsOneWidget);
  });

  testWidgets('chat list filters rooms and opens the selected room', (
    tester,
  ) async {
    state.engine!.adopt(room('one', 'ทีมพยาบาล'));
    state.engine!.adopt(room('two', 'เภสัชกรรม'));
    String? opened;
    await show(tester, ChatListPage(onOpen: (id) => opened = id));
    await tester.enterText(find.byType(TextField), 'เภสัช');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('conv-one')), findsNothing);
    await tester.tap(find.byKey(const Key('conv-two')));
    expect(opened, 'two');
  });

  testWidgets('search groups messages by room and handles no matches', (
    tester,
  ) async {
    state.engine!.adopt(room('one', 'ทีมพยาบาล'));
    state.engine!.adopt(room('two', 'เภสัชกรรม'));
    api.searchResults = [
      message('a', 'one', 'ผลตรวจ 100%'),
      message('b', 'two', 'ยา 100%'),
    ];
    await show(tester, const MessageSearchPage(initialQuery: '100%'));
    expect(api.query, '100%');
    expect(find.text('ทีมพยาบาล (1)'), findsOneWidget);
    expect(find.text('เภสัชกรรม (1)'), findsOneWidget);
    api.searchResults = [];
    await tester.enterText(
      find.byKey(const Key('message-search-query')),
      'missing',
    );
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle();
    expect(find.text('ไม่พบข้อความ'), findsOneWidget);
  });

  testWidgets(
    'pending DING outside loaded history stays visible until explicit acknowledgement',
    (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      api.pending = [message('old-ding', 'one', 'ยืนยันเวร', ding: true)];
      state.engine!.adopt(room('one', 'ทีมเวร'));
      state.engine!.changes.listen((_) => state.notifyListeners());
      await show(tester, const ChatPage(conversationId: 'one'));
      expect(find.textContaining('ข้อความด่วนรอรับทราบ 1'), findsOneWidget);
      expect(api.ackCount, 0);
      await tester.tap(find.byKey(const Key('ding-ack')));
      await tester.pumpAndSettle();
      expect(api.ackCount, 1);
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('ding-ack')), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets(
    'search result opens the matching message with a highlight and latest-message action',
    (tester) async {
      final found = message('found', 'one', 'ผลตรวจที่ค้นหา');
      api.searchResults = [found];
      api.history = [found];
      state.engine!.adopt(room('one', 'ทีมเวร'));
      await show(tester, const MessageSearchPage(initialQuery: 'ผลตรวจ'));
      await tester.tap(find.byKey(const Key('search-found')));
      await tester.pumpAndSettle();
      expect(find.text('ตำแหน่งข้อความจากผลการค้นหา'), findsOneWidget);
      expect(find.byKey(const Key('msg-found')), findsOneWidget);
      await tester.tap(find.text('กลับข้อความล่าสุด'));
      await tester.pumpAndSettle();
      expect(find.text('ตำแหน่งข้อความจากผลการค้นหา'), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets('message menu forwards to selected destination rooms', (
    tester,
  ) async {
    api.history = [message('forward-me', 'one', 'ส่งต่อข้อความนี้')];
    state.engine!.adopt(room('one', 'ทีมเวร'));
    state.engine!.adopt(room('two', 'เภสัชกรรม'));
    await show(tester, const ChatPage(conversationId: 'one'));
    await tester.tap(find.byKey(const Key('message-menu-forward-me')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ส่งต่อ...'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('เภสัชกรรม'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ส่งต่อ (1)'));
    await tester.pumpAndSettle();
    expect(api.forwardedTo, ['two']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('reply menu passes the source message to the composer and API', (
    tester,
  ) async {
    api.history = [message('source', 'one', 'ต้นฉบับ')];
    state.engine!.adopt(room('one', 'ทีมเวร'));
    await show(tester, const ChatPage(conversationId: 'one'));
    await tester.tap(find.byKey(const Key('message-menu-source')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ตอบกลับ'));
    await tester.pumpAndSettle();
    expect(find.text('ตอบกลับ พยาบาล'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('composer')), 'รับทราบ');
    await tester.tap(find.byKey(const Key('send')));
    await tester.pumpAndSettle();
    expect(api.repliedTo, 'source');
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('MFA setup shows one-time backup codes and configured status', (
    tester,
  ) async {
    await show(tester, const SecurityPage());
    expect(find.text('MFA ยังไม่เปิด'), findsOneWidget);
    await tester.enterText(
      find.byKey(const Key('security-password')),
      'Passw0rd!',
    );
    await tester.tap(find.text('เริ่มเปิด MFA'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('security-code')), '123456');
    tester.testTextInput.hide();
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('ยืนยันเปิด MFA'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.drag(find.byType(ListView), const Offset(0, -180));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ยืนยันเปิด MFA'));
    await tester.pumpAndSettle();
    expect(api.mfaEnabled, isTrue);
    await tester.scrollUntilVisible(
      find.text('backup-code-one'),
      150,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('backup-code-one'), findsOneWidget);
  });

  testWidgets('personal calendar validates title before saving event', (
    tester,
  ) async {
    await show(tester, CalendarEditPage(day: DateTime(2026, 11, 4)));
    await tester.ensureVisible(find.byKey(const Key('calendar-save')));
    await tester.tap(find.byKey(const Key('calendar-save')));
    await tester.pumpAndSettle();
    expect(api.savedEvent, isNull);
    expect(
      find.text('กรุณาระบุชื่อและเวลาสิ้นสุดหลังเวลาเริ่ม'),
      findsOneWidget,
    );
    await tester.enterText(
      find.byKey(const Key('calendar-title')),
      'นัดติดตาม',
    );
    await tester.ensureVisible(find.byKey(const Key('calendar-save')));
    await tester.tap(find.byKey(const Key('calendar-save')));
    await tester.pumpAndSettle();
    expect(api.savedEvent!.title, 'นัดติดตาม');
    expect(api.savedEvent!.end.isAfter(api.savedEvent!.start), isTrue);
  });

  testWidgets(
    'secret room generates a key locally and never displays it before opt-in',
    (tester) async {
      state.secrets = SecretChat(MemoryKeyValueStore(), 'test-user');
      await show(tester, const SecretKeysPage(conversationId: 'secret'));
      expect(await state.secrets!.exportKey('secret'), isNull);
      await tester.tap(find.text('สร้างกุญแจใหม่สำหรับห้องนี้'));
      await tester.pumpAndSettle();
      final key = await state.secrets!.exportKey('secret');
      expect(key, isNotNull);
      expect(find.text(key!), findsNothing);
      expect(find.text('อุปกรณ์นี้มีกุญแจแล้ว'), findsOneWidget);
    },
  );
}
