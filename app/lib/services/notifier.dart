import 'dart:async';
import 'dart:io';

import 'package:flutter_local_notifications/flutter_local_notifications.dart';

/// OS notifications (Android notification shade / Windows toast) while the app runs.
class Notifier {
  final _plugin = FlutterLocalNotificationsPlugin();
  final _taps = StreamController<String>.broadcast();
  bool _ready = false;
  int _id = 0;

  /// Payload of a tapped notification (`conv:<id>`, `meeting:<id>`, ...).
  Stream<String> get taps => _taps.stream;

  Future<void> init() async {
    try {
      const android = AndroidInitializationSettings('@mipmap/ic_launcher');
      const darwin = DarwinInitializationSettings(requestAlertPermission: false, requestBadgePermission: false, requestSoundPermission: false); // the push setup asks
      const windows = WindowsInitializationSettings(appName: 'SCP Talk', appUserModelId: 'TH.SCP.Talk', guid: '6f1c8a52-3c1e-4b8e-9a51-5c0c2b7e8d31');
      await _plugin.initialize(
        const InitializationSettings(android: android, iOS: darwin, windows: windows),
        onDidReceiveNotificationResponse: (r) {
          if (r.payload != null) _taps.add(r.payload!);
        },
      );
      if (Platform.isAndroid) {
        final impl = _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
        await impl?.createNotificationChannel(const AndroidNotificationChannel('messages', 'ข้อความ', description: 'ข้อความแชตใหม่', importance: Importance.high));
        await impl?.createNotificationChannel(const AndroidNotificationChannel('alerts', 'การแจ้งเตือน', description: 'การประชุมและการแจ้งเตือนระบบ', importance: Importance.high));
        await impl?.createNotificationChannel(const AndroidNotificationChannel('ding', 'DING ข้อความด่วน', description: 'ข้อความที่ต้องยืนยันการอ่าน', importance: Importance.max));
        await impl?.requestNotificationsPermission();
      }
      _ready = true;
    } catch (_) {
      _ready = false;
    }
  }

  Future<void> show(String title, String body, {String channel = 'messages', String? payload}) async {
    if (!_ready) return;
    try {
      await _plugin.show(
        (_id++) & 0x7fffffff,
        title,
        body,
        NotificationDetails(
          android: AndroidNotificationDetails(channel, channel == 'messages' ? 'ข้อความ' : (channel == 'ding' ? 'DING ข้อความด่วน' : 'การแจ้งเตือน'), importance: channel == 'ding' ? Importance.max : Importance.high, priority: channel == 'ding' ? Priority.max : Priority.high),
          iOS: const DarwinNotificationDetails(presentAlert: true, presentSound: true),
          windows: const WindowsNotificationDetails(),
        ),
        payload: payload,
      );
    } catch (_) {}
  }
}
