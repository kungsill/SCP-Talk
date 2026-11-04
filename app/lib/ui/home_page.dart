import 'dart:async';

import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'chat_list_page.dart';
import 'chat_page.dart';
import 'contacts_page.dart';
import 'me_page.dart';
import 'meetings_page.dart';
import 'notifications_page.dart';
import 'theme.dart';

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

  static const wideBreakpoint = 840.0;

  @override
  void initState() {
    super.initState();
    _nav = context.read<AppState>().navRequests.stream.listen(_handleNav);
    final st = context.read<AppState>();
    final target = st.pendingPushTarget;
    st.pendingPushTarget = null;
    if (target != null) WidgetsBinding.instance.addPostFrameCallback((_) => _handleNav(target));
  }

  @override
  void dispose() {
    _nav?.cancel();
    super.dispose();
  }

  void _handleNav(String target) {
    if (!mounted) return;
    if (target.startsWith('conv:')) {
      openConversation(target.substring(5));
    } else if (target.startsWith('meeting:')) {
      setState(() => tab = 2);
      Navigator.of(context).popUntil((r) => r.isFirst);
      MeetingDetailPage.open(context, target.substring(8));
    } else if (target == 'notifications') {
      setState(() => tab = 3);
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
    final unreadNotif = engine?.unreadNotifications ?? 0;
    final destinations = [
      (Icons.chat_bubble_outline, Icons.chat_bubble, 'แชต', unreadChats),
      (Icons.people_outline, Icons.people, 'รายชื่อ', 0),
      (Icons.event_outlined, Icons.event, 'ประชุม', 0),
      (Icons.notifications_none, Icons.notifications, 'แจ้งเตือน', unreadNotif),
      (Icons.person_outline, Icons.person, 'ฉัน', 0),
    ];
    Widget badge(IconData i, int n) => Badge(isLabelVisible: n > 0, label: Text(n > 99 ? '99+' : '$n'), child: Icon(i));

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
      1 => ContactsPage(onMessage: (uid) async {
          try {
            final c = await st.openDirect(uid);
            openConversation(c.id);
          } catch (e) {
            if (context.mounted) showError(context, e);
          }
        }),
      2 => const MeetingsPage(),
      3 => NotificationsPage(onOpenConversation: openConversation),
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
              for (final d in destinations) NavigationRailDestination(icon: badge(d.$1, d.$4), selectedIcon: badge(d.$2, d.$4), label: Text(d.$3)),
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
        destinations: [for (final d in destinations) NavigationDestination(icon: badge(d.$1, d.$4), selectedIcon: badge(d.$2, d.$4), label: d.$3)],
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
