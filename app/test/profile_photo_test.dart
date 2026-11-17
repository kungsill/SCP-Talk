import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:scp_talk/services/notifier.dart';
import 'package:scp_talk/state/app_state.dart';
import 'package:scp_talk/ui/avatar_photos.dart';
import 'package:scp_talk/ui/contacts_page.dart';
import 'package:scp_talk/ui/me_page.dart';
import 'package:scp_talk/ui/theme.dart';

/// A solid-colour PNG of the given size.
Future<Uint8List> pngOf(int w, int h) async {
  final rec = ui.PictureRecorder();
  ui.Canvas(rec).drawRect(Rect.fromLTWH(0, 0, w.toDouble(), h.toDouble()), Paint()..color = const Color(0xFFE5489B));
  final img = await rec.endRecording().toImage(w, h);
  return (await img.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List();
}

Future<(int, int)> sizeOf(Uint8List bytes) async {
  final codec = await ui.instantiateImageCodec(bytes);
  final img = (await codec.getNextFrame()).image;
  return (img.width, img.height);
}

class PhotoApi extends ScpApi {
  PhotoApi() : super(baseUrl: 'http://localhost', store: MemorySessionStore(), platform: 'android', deviceName: 'test');
  User user = User(id: 'u', email: 'ann@scp.local', displayName: 'แอน ใจดี', title: 'พยาบาล', avatarFileId: 'f1');
  int removed = 0;
  @override
  User? get me => user;
  @override
  Future<User> removeAvatar() async {
    removed++;
    return user = User(id: user.id, email: user.email, displayName: user.displayName, title: user.title);
  }
}

void main() {
  late AppState state;
  late PhotoApi api;
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    api = PhotoApi();
    state = AppState(prefs: await SharedPreferences.getInstance(), notifier: Notifier(), sessionStore: MemorySessionStore())..api = api;
    AvatarPhotos.reset();
  });
  tearDown(() {
    state.dispose();
    api.close();
    AvatarPhotos.reset();
  });

  Future<void> show(WidgetTester tester, Widget page) async {
    tester.view.physicalSize = const Size(1080, 2400);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: state, child: MaterialApp(home: page)));
    await tester.pumpAndSettle();
  }

  test('avatar letters skip titles such as นพ. and นางสาว', () {
    expect(avatarInitials('นพ.วิทยา ใจดี'), 'วิ');
    expect(avatarInitials('นางสาวกมล แก้วใส'), 'กม');
    expect(avatarInitials('นางสมศรี ใจดี'), 'สม');
    expect(avatarInitials('ภก. ธนพล'), 'ธน');
    expect(avatarInitials('นาง'), 'นา');
    expect(avatarInitials('  '), '?');
  });

  testWidgets('any photo becomes a centred square, at most 320 px', (tester) async {
    await tester.runAsync(() async {
      expect(await sizeOf(await squarePhoto(await pngOf(600, 300))), (300, 300));
      expect(await sizeOf(await squarePhoto(await pngOf(900, 1200))), (320, 320));
    });
  });

  testWidgets('an avatar shows the photo when the person has one, else the initials', (tester) async {
    final png = await tester.runAsync(() => pngOf(8, 8));
    AvatarPhotos.fetch = (uid) async => uid == 'u' ? png! : throw ApiException(404, 'not_found', 'ไม่พบ');
    await tester.pumpWidget(const MaterialApp(
      home: Column(children: [
        Avatar(name: 'แอน', seed: 'u', photo: 'f1', key: Key('with')),
        Avatar(name: 'บี', seed: 'b', key: Key('without')),
      ]),
    ));
    await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 50)));
    await tester.pump();
    expect(find.descendant(of: find.byKey(const Key('with')), matching: find.byType(Image)), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('without')), matching: find.text('บี')), findsOneWidget);
  });

  testWidgets('me page: change-photo button, and remove photo when there is one', (tester) async {
    AvatarPhotos.fetch = (_) async => throw ApiException(404, 'not_found', 'ไม่พบ');
    await show(tester, const MePage());
    expect(find.byTooltip('เปลี่ยนรูปโปรไฟล์'), findsOneWidget);
    expect(find.text('แอน ใจดี'), findsOneWidget);
    await tester.tap(find.text('ลบรูป'));
    await tester.pumpAndSettle();
    expect(api.removed, 1);
    expect(find.text('ลบรูป'), findsNothing);
  });

  testWidgets('contact card offers chat, voice, video, and the phone number when known', (tester) async {
    AvatarPhotos.fetch = (_) async => throw ApiException(404, 'not_found', 'ไม่พบ');
    state.org = Org(id: 'o', name: 'รพ.', myRole: 'member', memberCount: 3);
    state.members = [
      Member(userId: 'u', displayName: 'แอน ใจดี', email: 'ann@scp.local', role: 'member'),
      Member(userId: 'b', displayName: 'บี มีเบอร์', email: 'b@scp.local', role: 'member', phone: '0812345678', avatarFileId: 'fb'),
      Member(userId: 'c', displayName: 'ซี ไม่มีเบอร์', email: 'c@scp.local', role: 'member'),
    ];
    await show(tester, ContactsPage(onMessage: (_) {}));
    await tester.tap(find.text('บี มีเบอร์'));
    await tester.pumpAndSettle();
    for (final label in ['ส่งข้อความ', 'โทร', 'วิดีโอ', 'โทรศัพท์']) {
      expect(find.widgetWithText(FilledButton, label), findsOneWidget, reason: label);
    }
    await tester.tapAt(const Offset(10, 10));
    await tester.pumpAndSettle();
    await tester.tap(find.text('ซี ไม่มีเบอร์'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(FilledButton, 'โทร'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, 'โทรศัพท์'), findsNothing);
  });

  testWidgets('change password shows the rules ticking as you type', (tester) async {
    await show(tester, const MePage());
    await tester.tap(find.text('เปลี่ยนรหัสผ่าน'));
    await tester.pumpAndSettle();
    Icon rule(String key) => tester.widget<Icon>(find.descendant(of: find.byKey(Key(key)), matching: find.byType(Icon)));
    expect(rule('pw-rule-length').icon, Icons.radio_button_unchecked);
    await tester.enterText(find.widgetWithText(TextField, 'รหัสผ่านใหม่'), 'abcdefg1');
    await tester.pump();
    for (final k in ['pw-rule-length', 'pw-rule-letter', 'pw-rule-digit']) {
      expect(rule(k).icon, Icons.check_circle, reason: k);
    }
  });
}
