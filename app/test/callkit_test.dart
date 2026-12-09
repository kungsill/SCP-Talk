import 'dart:async';

import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:scp_talk/services/notifier.dart';
import 'package:scp_talk/state/app_state.dart';
import 'package:scp_talk/ui/home_page.dart';

class CallApi extends ScpApi {
  CallApi() : super(baseUrl: 'http://localhost', store: MemorySessionStore(), platform: 'ios', deviceName: 'test');
  List<ChatCall> ringing = [];

  @override
  User get me => User(id: 'me', email: 'me@scp.local', displayName: 'ฉัน');

  @override
  Future<List<ChatCall>> activeCalls() async => ringing;

  @override
  Future<ChatCall> call(String id) async => ringing.firstWhere((c) => c.id == id);

  @override
  Future<MyStatus> myStatus() async => MyStatus.available;
}

ChatCall ringingCall(String id) => ChatCall(
      id: id,
      conversationId: 'd1',
      conversationName: '',
      isGroup: false,
      kind: 'audio',
      status: 'ringing',
      outcome: '',
      callerId: 'peer',
      callerName: 'สมศรี',
      createdAt: DateTime.now(),
      states: const {'me': 'ringing', 'peer': 'joined'},
      names: const {},
    );

// iPhone: a call the phone's own call screen (CallKit) rings for does not
// ring in the app as well; if the app's screen came up first, it gives way.
void main() {
  late AppState state;
  late CallApi api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await initializeDateFormatting('th');
    api = CallApi();
    state = AppState(prefs: await SharedPreferences.getInstance(), notifier: Notifier(), sessionStore: MemorySessionStore())..api = api;
  });
  tearDown(() {
    state.dispose();
    api.close();
  });
  Future<void> show(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: state, child: const MaterialApp(home: HomePage())));
    await tester.pumpAndSettle();
  }

  testWidgets('the app\'s incoming call screen gives way to the phone\'s', (tester) async {
    api.ringing = [ringingCall('k1')];
    await show(tester);
    expect(find.text('สายเรียกเข้า'), findsOneWidget);
    state.push.callKit.add((event: 'ringing', callId: 'k1'));
    await tester.pumpAndSettle();
    expect(find.text('สายเรียกเข้า'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a call already ringing on the phone\'s screen does not ring in the app', (tester) async {
    await show(tester);
    api.ringing = [ringingCall('k2')];
    state.push.callKit.add((event: 'ringing', callId: 'k2'));
    await tester.pump();
    state.navRequests.add('call:k2');
    await tester.pumpAndSettle();
    expect(find.text('สายเรียกเข้า'), findsNothing);
    // Another call, not on the phone's screen, still rings here.
    api.ringing = [ringingCall('k3')];
    state.navRequests.add('call:k3');
    await tester.pumpAndSettle();
    expect(find.text('สายเรียกเข้า'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
