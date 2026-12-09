import 'dart:async';

import 'package:client_core/client_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:provider/provider.dart';

import '../services/push_service.dart';
import '../state/app_state.dart';
import 'theme.dart';
import 'web_module_page.dart';
import 'workbench_items.dart';

/// The phone's own ringtone and vibration while a call rings (Android).
class CallRinger {
  static const _channel = MethodChannel('th.scp.talk/ring');
  static Future<void> start() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    try {
      await _channel.invokeMethod('start');
    } catch (_) {}
  }

  static Future<void> stop() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    try {
      await _channel.invokeMethod('stop');
    } catch (_) {}
  }

  /// While a call is on: keeps the microphone (and camera) working with the
  /// screen off, Wi-Fi out of power saving, and the screen on for video.
  static Future<void> inCall({required bool video}) async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    try {
      await _channel.invokeMethod('inCall', video);
    } catch (_) {}
  }

  static Future<void> callEnded() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    try {
      await _channel.invokeMethod('callEnded');
    } catch (_) {}
  }

  /// Removes the "incoming call" notification shown while the app was closed.
  static Future<void> clearNotification(String callId) async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    try {
      await _channel.invokeMethod('clear', callId);
    } catch (_) {}
  }
}

/// Icon for a call record the server writes into a chat, or null.
IconData? callRecordIcon(String type, String? senderId, String body) {
  if (type != 'system' || senderId == null) return null;
  final m = RegExp(r'^(โทรเสียง|วิดีโอคอล) · (.+)$').firstMatch(body);
  if (m == null) return null;
  if (!RegExp(r'^\d+:\d\d(:\d\d)?$').hasMatch(m.group(2)!)) return Icons.phone_missed;
  return m.group(1) == 'วิดีโอคอล' ? Icons.videocam : Icons.call;
}

/// Opens the call screen (the website page `/call/<id>`): inside the app on
/// Android, in the browser elsewhere.
Future<void> openCallScreen(BuildContext context, String callId, {bool answer = false, bool video = false}) async {
  final path = '/call/$callId${answer ? '?answer=1' : ''}';
  if (!embedsWeb) return openInBrowser(context, path);
  final orgId = context.read<AppState>().org?.id;
  await Navigator.of(context).push(MaterialPageRoute(fullscreenDialog: true, builder: (_) => CallWebPage(path: embedPath(path, orgId), video: video, callId: callId)));
}

/// Starts a call from a chat and opens the call screen.
Future<void> startCall(BuildContext context, String conversationId, {required bool video}) async {
  try {
    final c = await context.read<AppState>().api.startCall(conversationId, video ? 'video' : 'audio');
    if (context.mounted) await openCallScreen(context, c.id, video: video);
  } catch (e) {
    if (context.mounted) showError(context, e);
  }
}

/// Full-screen web view of the call page; closes when the call page sends
/// the person back to the chat (hung up, or the call ended).
class CallWebPage extends StatefulWidget {
  final String path;
  final bool video;
  final String? callId;
  const CallWebPage({super.key, required this.path, this.video = false, this.callId});

  @override
  State<CallWebPage> createState() => _CallWebPageState();
}

class _CallWebPageState extends State<CallWebPage> {
  bool _ready = false;
  StreamSubscription? _hangup;
  PushService? _push;

  @override
  void initState() {
    super.initState();
    unawaited(_prepare());
    // iPhone: the phone's own call screen shows this call until it closes,
    // and hanging up there ends it here.
    final id = widget.callId;
    if (id != null) {
      final st = context.read<AppState>();
      _push = st.push;
      unawaited(st.push.callShown(id));
      _hangup = st.push.callKit.stream.where((e) => e.event == 'hangup' && e.callId == id).listen((_) {
        unawaited(st.api.leaveCall(id).catchError((_) {}));
        if (mounted) Navigator.of(context).maybePop();
      });
    }
  }

  // Ask for the microphone (and camera) before the page does, so the call can
  // run as a foreground service; the page's own request then passes at once.
  Future<void> _prepare() async {
    if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
      try {
        await Permission.microphone.request();
        if (widget.video) await Permission.camera.request();
      } catch (_) {}
      await CallRinger.inCall(video: widget.video);
    }
    if (mounted) setState(() => _ready = true);
  }

  @override
  void dispose() {
    unawaited(CallRinger.callEnded());
    _hangup?.cancel();
    final id = widget.callId;
    if (id != null) unawaited(_push?.endCallKit(id));
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: const Color(0xFF121016),
        body: _ready
            ? ScpWebView(path: widget.path, closeOnBack: true, media: true, onLeavePage: () => Navigator.of(context).maybePop())
            : const SizedBox.expand(),
      );
}

/// "สายเรียกเข้า": who is calling, with รับสาย / ปฏิเสธ. Rings until answered,
/// declined, answered on another device, or the caller gives up.
class IncomingCallPage extends StatefulWidget {
  final ChatCall call;
  final ScpApi api;
  final String me;
  final void Function(ChatCall call) onAnswer;
  final Stream<ChatCall>? updates;
  const IncomingCallPage({super.key, required this.call, required this.api, required this.me, required this.onAnswer, this.updates});

  @override
  State<IncomingCallPage> createState() => _IncomingCallPageState();
}

class _IncomingCallPageState extends State<IncomingCallPage> {
  StreamSubscription? _sub;
  Timer? _giveUp;
  bool _done = false;

  @override
  void initState() {
    super.initState();
    unawaited(CallRinger.start());
    unawaited(CallRinger.clearNotification(widget.call.id));
    _sub = widget.updates?.where((c) => c.id == widget.call.id).listen((c) {
      if (!c.ringingFor(widget.me)) _close();
    });
    final left = widget.call.createdAt.add(const Duration(seconds: 45)).difference(DateTime.now());
    _giveUp = Timer(left.isNegative ? Duration.zero : left, _close);
  }

  void _close() {
    if (_done || !mounted) return;
    _done = true;
    unawaited(CallRinger.stop());
    Navigator.of(context).pop();
  }

  @override
  void dispose() {
    _sub?.cancel();
    _giveUp?.cancel();
    unawaited(CallRinger.stop());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.call;
    final kind = c.isVideo ? 'วิดีโอคอลเข้า' : 'สายเรียกเข้า';
    Widget action(String label, IconData icon, Color color, VoidCallback onTap) => Column(mainAxisSize: MainAxisSize.min, children: [
          SizedBox(
            width: 72,
            height: 72,
            child: IconButton.filled(
              tooltip: label,
              style: IconButton.styleFrom(backgroundColor: color, foregroundColor: Colors.white),
              iconSize: 32,
              onPressed: onTap,
              icon: Icon(icon),
            ),
          ),
          const SizedBox(height: 8),
          Text(label, style: const TextStyle(color: Colors.white70)),
        ]);
    return PopScope(
      canPop: _done,
      child: Scaffold(
        backgroundColor: const Color(0xFF1D1426),
        body: SafeArea(
          child: Column(children: [
            const Spacer(flex: 2),
            Avatar(name: c.callerName, seed: c.callerId, size: 112),
            const SizedBox(height: 20),
            Text(c.callerName, style: const TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.bold)),
            const SizedBox(height: 6),
            Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(c.isVideo ? Icons.videocam : Icons.call, color: Colors.white70, size: 18),
              const SizedBox(width: 6),
              Text(kind, style: const TextStyle(color: Colors.white70, fontSize: 16)),
            ]),
            if (c.isGroup && c.conversationName.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(c.conversationName, style: const TextStyle(color: Colors.white54))),
            const Spacer(flex: 3),
            Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
              action('ปฏิเสธ', Icons.call_end, const Color(0xFFEF4444), () {
                unawaited(widget.api.declineCall(c.id).catchError((_) {}));
                _close();
              }),
              action('รับสาย', c.isVideo ? Icons.videocam : Icons.call, const Color(0xFF22C55E), () {
                _close();
                widget.onAnswer(c);
              }),
            ]),
            const SizedBox(height: 56),
          ]),
        ),
      ),
    );
  }
}
