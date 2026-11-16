import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'chat_list_page.dart';
import 'meetings_page.dart';
import 'web_module_page.dart';
import 'workbench_items.dart';

class NotificationsPage extends StatefulWidget {
  final void Function(String conversationId) onOpenConversation;
  const NotificationsPage({super.key, required this.onOpenConversation});
  @override
  State<NotificationsPage> createState() => _NotificationsPageState();
}

class _NotificationsPageState extends State<NotificationsPage> {
  List<AppNotification>? _items;
  int _seenUnread = -1;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final st = context.read<AppState>();
    try {
      final (items, unread) = await st.api.notifications();
      st.engine?.unreadNotifications = unread;
      if (mounted) setState(() => _items = items);
    } catch (e) {
      if (mounted) setState(() => _items = []);
    }
  }

  IconData _icon(String type) => switch (type) {
        'meeting.invited' || 'meeting.updated' => Icons.event,
        'meeting.reminder' => Icons.alarm,
        'meeting.cancelled' => Icons.event_busy,
        'meeting.response' => Icons.how_to_reg,
        'group.added' => Icons.group_add,
        'org.member_joined' => Icons.person_add,
        _ => Icons.notifications,
      };

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    // Reload when a new notification arrives while this page is open.
    final unread = st.engine?.unreadNotifications ?? 0;
    if (_seenUnread != -1 && unread > _seenUnread) WidgetsBinding.instance.addPostFrameCallback((_) => _load());
    _seenUnread = unread;
    final items = _items;
    return Scaffold(
      appBar: AppBar(title: const Text('การแจ้งเตือน'), actions: [
        TextButton(
          onPressed: () async {
            await st.api.readAllNotifications();
            await st.engine?.markNotificationsSeen();
            _load();
          },
          child: const Text('อ่านทั้งหมด'),
        ),
      ]),
      body: items == null
          ? const Center(child: CircularProgressIndicator())
          : RefreshIndicator(
              onRefresh: _load,
              child: items.isEmpty
                  ? ListView(children: const [SizedBox(height: 120), Center(child: Text('ไม่มีการแจ้งเตือน'))])
                  : ListView.separated(
                      itemCount: items.length,
                      separatorBuilder: (_, __) => const Divider(height: 1),
                      itemBuilder: (_, i) {
                        final n = items[i];
                        return ListTile(
                          tileColor: n.read ? null : Theme.of(context).colorScheme.primaryContainer.withValues(alpha: 0.25),
                          leading: Icon(_icon(n.type)),
                          title: Text(n.title, style: TextStyle(fontWeight: n.read ? null : FontWeight.bold)),
                          subtitle: Text('${n.body}\n${shortTime(n.createdAt)}'),
                          isThreeLine: true,
                          onTap: () async {
                            if (!n.read) {
                              st.api.readNotification(n.id).ignore();
                              setState(() => n.read = true);
                              final e = st.engine;
                              if (e != null && e.unreadNotifications > 0) e.unreadNotifications--;
                            }
                            final conv = n.data['conversationId'] as String?;
                            final meeting = n.data['meetingId'] as String?;
                            final announcement = n.data['announcementId'] as String?;
                            if (announcement != null) {
                              await openWebModule(context, title: 'ประกาศ', path: embedPath('/announcements?open=$announcement', st.org?.id));
                            } else if (conv != null) {
                              widget.onOpenConversation(conv);
                            } else if (meeting != null) {
                              await MeetingDetailPage.open(context, meeting);
                            }
                          },
                        );
                      },
                    ),
            ),
    );
  }
}
