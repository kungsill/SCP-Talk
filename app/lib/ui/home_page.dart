import 'dart:async';
import 'dart:io';

import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'announcement_dialog.dart';
import 'call_screen.dart';
import 'chat_list_page.dart';
import 'chat_page.dart';
import 'contacts_page.dart';
import 'docs_tab_page.dart';
import 'me_page.dart';
import 'meetings_page.dart';
import 'notifications_page.dart';
import 'status_sheet.dart';
import 'theme.dart';
import 'update_prompt.dart';
import 'workbench_page.dart';

/// Main shell. Wide windows (Windows desktop, tablets) get a navigation rail and
/// a two-pane chat layout; phones get a bottom navigation bar.
class HomePage extends StatefulWidget {
  const HomePage({super.key});
  @override
  State<HomePage> createState() => HomePageState();
}

class HomePageState extends State<HomePage> {
  int tab = 0;
  String? selectedConversation;
  StreamSubscription? _nav;
  StreamSubscription? _announce;
  StreamSubscription? _calls;
  StreamSubscription? _callKit;
  String? _ringing; // the call whose incoming screen is showing
  Route? _ringRoute;
  final _onCallKit = <String>{}; // calls the iPhone's own call screen is ringing

  static const wideBreakpoint = 840.0;
  static bool _updateChecked = false; // once per app launch

  @override
  void initState() {
    super.initState();
    _nav = context.read<AppState>().navRequests.stream.listen(_handleNav);
    final st = context.read<AppState>();
    final target = st.pendingPushTarget;
    st.pendingPushTarget = null;
    if (target != null) WidgetsBinding.instance.addPostFrameCallback((_) => _handleNav(target));
    // Announcements pop up at start and whenever a new one arrives.
    WidgetsBinding.instance.addPostFrameCallback((_) => _checkAnnouncements());
    _announce = st.engine?.notifications.where((n) => n.type == 'announcement.new').listen((_) => _checkAnnouncements());
    // Calls ring over whatever is on screen; one may already be ringing at start.
    _calls = st.engine?.calls.listen((c) {
      final me = st.me?.id;
      if (me != null && c.ringingFor(me)) _ring(c);
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => _checkCalls());
    // iPhone: a call ringing on the phone's own call screen (CallKit) does not
    // ring here as well.
    _callKit = st.push.callKit.stream.where((e) => e.event == 'ringing').listen((e) {
      _onCallKit.add(e.callId);
      final route = _ringRoute;
      if (mounted && _ringing == e.callId && route != null && route.isActive) Navigator.of(context).removeRoute(route);
    });
    if (Platform.isAndroid && !_updateChecked) {
      _updateChecked = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) checkForUpdate(context, Updater.forApi(st.api));
      });
    }
  }

  void _checkAnnouncements() {
    final st = context.read<AppState>();
    final orgId = st.org?.id;
    if (mounted && orgId != null) showPendingAnnouncements(context, st.api, orgId);
  }

  Future<void> _checkCalls([String? id]) async {
    final st = context.read<AppState>();
    final me = st.me?.id;
    if (me == null) return;
    try {
      final list = id != null ? [await st.api.call(id)] : await st.api.activeCalls();
      final c = list.where((c) => c.ringingFor(me)).firstOrNull;
      if (c != null) _ring(c);
    } catch (_) {}
  }

  void _ring(ChatCall c) {
    if (!mounted || _ringing != null || _onCallKit.contains(c.id)) return;
    final st = context.read<AppState>();
    _ringing = c.id;
    final route = MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => IncomingCallPage(
        call: c,
        api: st.api,
        me: st.me!.id,
        updates: st.engine?.calls,
        onAnswer: (call) => openCallScreen(context, call.id, answer: true, video: call.isVideo),
      ),
    );
    _ringRoute = route;
    Navigator.of(context).push(route).whenComplete(() {
      _ringing = _ringRoute = null;
      // Answered or declined here: the phone's call screen, if it caught up, stops too.
      if (!_onCallKit.contains(c.id)) unawaited(st.push.endCallKit(c.id));
    });
  }

  /// "รับสาย" on the iPhone's own call screen: straight into the call.
  Future<void> _answer(String id) async {
    final st = context.read<AppState>();
    final me = st.me?.id;
    if (me == null) return;
    try {
      final c = await st.api.call(id);
      if (!mounted) return;
      if (!c.ringingFor(me)) {
        unawaited(st.push.endCallKit(id)); // too late: the call ended or was answered elsewhere
        return;
      }
      final route = _ringRoute;
      if (_ringing == id && route != null && route.isActive) Navigator.of(context).removeRoute(route);
      await openCallScreen(context, id, answer: true, video: c.isVideo);
    } catch (_) {
      unawaited(st.push.endCallKit(id));
    }
  }

  @override
  void dispose() {
    _calls?.cancel();
    _callKit?.cancel();
    _announce?.cancel();
    _nav?.cancel();
    super.dispose();
  }

  void _handleNav(String target) {
    if (!mounted) return;
    if (target.startsWith('answer:')) {
      _answer(target.substring(7));
    } else if (target.startsWith('call:')) {
      _checkCalls(target.substring(5));
    } else if (target.startsWith('conv:')) {
      openConversation(target.substring(5));
    } else if (target.startsWith('meeting:')) {
      setState(() => tab = 2);
      Navigator.of(context).popUntil((r) => r.isFirst);
      MeetingDetailPage.open(context, target.substring(8));
    } else if (target == 'notifications') {
      setState(() => tab = 0);
      Navigator.of(context).popUntil((r) => r.isFirst);
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => NotificationsPage(onOpenConversation: openConversation)));
    }
  }

  bool get _wide => MediaQuery.sizeOf(context).width >= wideBreakpoint;

  void openConversation(String id) {
    Navigator.of(context).popUntil((r) => r.isFirst);
    setState(() {
      tab = 0;
      selectedConversation = id;
    });
    if (!_wide) {
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChatPage(conversationId: id))).then((_) {
        if (mounted) setState(() => selectedConversation = null);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final engine = st.engine;
    final unreadChats = engine?.totalUnread ?? 0;
    // DingTalk-style tabs; meetings live in the workbench, notifications on the chat list.
    final destinations = [
      (Icons.chat_bubble_outline, Icons.chat_bubble, 'แชต', unreadChats),
      (Icons.description_outlined, Icons.description, 'เอกสาร', 0),
      (Icons.apps_outlined, Icons.apps, 'พื้นที่ทำงาน', 0),
      (Icons.people_outline, Icons.people, 'รายชื่อ', 0),
      (Icons.person_outline, Icons.person, 'ฉัน', 0),
    ];
    // A coloured dot on "ฉัน" while "do not disturb" or "in a meeting" is on.
    final quiet = engine != null && engine.quietNow ? engine.myStatus.mode : '';
    Widget badge(IconData i, int n, [String label = '']) => label == 'ฉัน' && quiet.isNotEmpty
        ? Badge(key: const Key('quiet-dot'), smallSize: 10, backgroundColor: quietColor(quiet), child: Icon(i))
        : Badge(isLabelVisible: n > 0, label: Text(n > 99 ? '99+' : '$n'), child: Icon(i));

    final body = switch (tab) {
      0 => _wide
          ? Row(children: [
              SizedBox(width: 340, child: ChatListPage(selectedId: selectedConversation, onOpen: openConversation)),
              const VerticalDivider(width: 1),
              Expanded(
                child: selectedConversation == null || engine?.conversations.containsKey(selectedConversation) != true
                    ? const _EmptyChat()
                    : ChatPage(key: ValueKey(selectedConversation), conversationId: selectedConversation!, embedded: true),
              ),
            ])
          : ChatListPage(onOpen: openConversation),
      1 => const DocsTabPage(),
      2 => WorkbenchPage(isAdmin: st.org?.isAdmin ?? false),
      3 => ContactsPage(onMessage: (uid) async {
          try {
            final c = await st.openDirect(uid);
            openConversation(c.id);
          } catch (e) {
            if (context.mounted) showError(context, e);
          }
        }),
      _ => const MePage(),
    };

    final content = Column(children: [
      _ConnectionBanner(state: st.connection, pending: engine?.hasPendingOutbox ?? false),
      Expanded(child: body),
    ]);

    if (_wide) {
      return Scaffold(
        body: Row(children: [
          NavigationRail(
            selectedIndex: tab,
            labelType: NavigationRailLabelType.all,
            onDestinationSelected: (i) => setState(() => tab = i),
            leading: Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Column(children: [
                Image.asset('assets/icon.png', width: 40, height: 40),
                const SizedBox(height: 4),
                Text(st.org?.name ?? '', style: const TextStyle(fontSize: 10), maxLines: 2, textAlign: TextAlign.center),
              ]),
            ),
            destinations: [
              for (final d in destinations) NavigationRailDestination(icon: badge(d.$1, d.$4, d.$3), selectedIcon: badge(d.$2, d.$4, d.$3), label: Text(d.$3)),
            ],
          ),
          const VerticalDivider(width: 1),
          Expanded(child: content),
        ]),
      );
    }
    return Scaffold(
      body: SafeArea(bottom: false, child: content),
      bottomNavigationBar: NavigationBar(
        selectedIndex: tab,
        onDestinationSelected: (i) => setState(() => tab = i),
        destinations: [for (final d in destinations) NavigationDestination(icon: badge(d.$1, d.$4, d.$3), selectedIcon: badge(d.$2, d.$4, d.$3), label: d.$3)],
      ),
    );
  }
}

class _EmptyChat extends StatelessWidget {
  const _EmptyChat();
  @override
  Widget build(BuildContext context) => Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Opacity(opacity: 0.25, child: Image.asset('assets/logo.png', width: 220)),
          const SizedBox(height: 12),
          Text('เลือกแชตเพื่อเริ่มสนทนา', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ]),
      );
}

class _ConnectionBanner extends StatelessWidget {
  final RtState state;
  final bool pending;
  const _ConnectionBanner({required this.state, required this.pending});

  @override
  Widget build(BuildContext context) {
    if (state == RtState.online) return const SizedBox.shrink();
    final connecting = state == RtState.connecting;
    return Material(
      key: const Key('connection-banner'),
      color: connecting ? Colors.amber.shade100 : Colors.red.shade100,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        child: Row(children: [
          Icon(connecting ? Icons.sync : Icons.cloud_off, size: 16, color: Colors.black87),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              connecting ? 'กำลังเชื่อมต่อ...' : 'ออฟไลน์ – จะเชื่อมต่อใหม่อัตโนมัติ${pending ? ' · ข้อความจะถูกส่งเมื่อกลับมาออนไลน์' : ''}',
              style: const TextStyle(fontSize: 12, color: Colors.black87),
            ),
          ),
          if (!connecting) TextButton(onPressed: () => context.read<AppState>().rt?.nudge(), child: const Text('ลองใหม่')),
        ]),
      ),
    );
  }
}
