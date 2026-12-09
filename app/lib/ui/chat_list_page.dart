import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'member_picker.dart';
import 'message_search_page.dart';
import 'secret_keys_page.dart';
import 'theme.dart';
import 'notifications_page.dart';

/// One line for a message, without who sent it (forward sheets, quotes).
String previewText(Message m) => previewOf(m, null);

String previewOf(Message? m, String? meId) {
  if (m == null) return '';
  if (m.isExpired) return 'ข้อความหมดอายุ';
  if (m.recalled) return 'ข้อความถูกดึงกลับ';
  if (m.body.startsWith('enc:v1:')) return '🔒 ข้อความเข้ารหัส';
  final who = m.senderId == meId ? 'คุณ: ' : '';
  return switch (m.type) {
    'file' => '$who📎 ${m.file?.name ?? 'ไฟล์'}',
    'image' => '$who🖼️ รูปภาพ',
    'sticker' => '$whoส่งสติกเกอร์',
    'system' => m.senderId != null && RegExp(r'^(โทรเสียง|วิดีโอคอล) · ').hasMatch(m.body) ? '📞 ${m.body}' : m.body,
    _ => '${m.ding ? '🔔 ด่วน · ' : ''}$who${m.body}',
  };
}

String shortTime(DateTime t) {
  final now = DateTime.now();
  if (t.year == now.year && t.month == now.month && t.day == now.day) return DateFormat.Hm('th').format(t);
  if (now.difference(t).inDays < 7) return DateFormat.E('th').format(t);
  return DateFormat('d/M/yy', 'th').format(t);
}

class ChatListPage extends StatefulWidget {
  final String? selectedId;
  final void Function(String id) onOpen;
  const ChatListPage({super.key, this.selectedId, required this.onOpen});
  @override
  State<ChatListPage> createState() => _ChatListPageState();
}

class _ChatListPageState extends State<ChatListPage> {
  String _q = '';

  Future<void> _newDirect() async {
    final st = context.read<AppState>();
    final picked = await MemberPickerPage.pick(context, title: 'แชตใหม่', multi: false);
    if (picked == null || picked.isEmpty || !mounted) return;
    try {
      final c = await st.openDirect(picked.first);
      widget.onOpen(c.id);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _newGroup({bool secret = false}) async {
    final st = context.read<AppState>();
    final org = st.org;
    if (org == null) return;
    final picked = await MemberPickerPage.pick(context, title: 'เลือกสมาชิกกลุ่ม');
    if (picked == null || picked.isEmpty || !mounted) return;
    final nameCtl = TextEditingController();
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('ตั้งชื่อกลุ่ม'),
        content: TextField(key: const Key('group-name'), controller: nameCtl, autofocus: true, decoration: const InputDecoration(hintText: 'เช่น ทีมพยาบาลเวรดึก')),
        actions: [
          IconButton(key: const Key('search-messages'), tooltip: 'ค้นหาข้อความ', icon: const Icon(Icons.manage_search),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => MessageSearchPage(initialQuery: _q)))),
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('ยกเลิก')),
          FilledButton(onPressed: () => Navigator.pop(ctx, nameCtl.text), child: const Text('สร้าง')),
        ],
      ),
    );
    if (name == null || !mounted) return;
    try {
      final c = await st.api.createGroup(org.id, name.trim(), picked.toList(),secret:secret);
      st.engine?.adopt(c);
      if(secret){
        await st.secrets?.createKey(c.id);
        if(!mounted)return;
        await Navigator.of(context).push(MaterialPageRoute(builder:(_)=>SecretKeysPage(conversationId:c.id)));
        if(!mounted)return;
      }
      widget.onOpen(c.id);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final engine = st.engine;
    final meId = st.me?.id;
    final q = _q.toLowerCase();
    final convs = (engine?.sortedConversations ?? []).where((c) => q.isEmpty || c.name.toLowerCase().contains(q)).toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('แชต'),
        actions: [
          IconButton(
            tooltip: 'แจ้งเตือน',
            icon: Badge(
              isLabelVisible: (engine?.unreadNotifications ?? 0) > 0,
              label: Text('${engine?.unreadNotifications ?? 0}'),
              child: const Icon(Icons.notifications_none),
            ),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => NotificationsPage(onOpenConversation: widget.onOpen))),
          ),
          IconButton(tooltip:'สร้างแชตเข้ารหัส',icon:const Icon(Icons.enhanced_encryption_outlined),onPressed:()=>_newGroup(secret:true)),
          IconButton(key: const Key('new-direct'), tooltip: 'แชตใหม่', icon: const Icon(Icons.edit_square), onPressed: _newDirect),
          IconButton(key: const Key('new-group'), tooltip: 'สร้างกลุ่ม', icon: const Icon(Icons.group_add_outlined), onPressed: _newGroup),
        ],
      ),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
          child: TextField(decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'ค้นหาแชต · กด Enter เพื่อค้นหาข้อความ'), onChanged: (v) => setState(() => _q = v),
            onSubmitted: (v) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => MessageSearchPage(initialQuery: v)))),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () async => engine?.resync(),
            child: convs.isEmpty
                ? ListView(children: const [SizedBox(height: 120), Center(child: Text('ยังไม่มีแชต\nเริ่มแชตจากแท็บรายชื่อ หรือปุ่มด้านบน', textAlign: TextAlign.center))])
                : ListView.builder(
                    itemCount: convs.length,
                    itemBuilder: (_, i) {
                      final c = convs[i];
                      final pending = engine?.messagesOf(c.id).where((m) => m.isPending).lastOrNull;
                      final last = pending ?? c.lastMessage;
                      final typing = engine?.typingIn(c.id) ?? const [];
                      return ListTile(
                        key: Key('conv-${c.id}'),
                        selected: c.id == widget.selectedId,
                        leading: Avatar(name: c.name, seed: c.peerId ?? c.id, group: c.isGroup, online: c.peerId != null && st.isOnline(c.peerId!), photo: c.peerAvatarFileId),
                        title: Row(children: [
                          Expanded(child: Text(c.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: c.unread > 0 ? FontWeight.bold : null))),
                          if (c.muted) const Icon(Icons.notifications_off_outlined, size: 14),
                        ]),
                        subtitle: Text(
                          typing.isNotEmpty ? 'กำลังพิมพ์...' : (pending?.state == SendState.failed ? '⚠ ส่งไม่สำเร็จ' : previewOf(last, meId)),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: typing.isNotEmpty ? const TextStyle(color: Brand.pink) : null,
                        ),
                        trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                          Text(last == null ? '' : shortTime(last.createdAt), style: const TextStyle(fontSize: 11)),
                          const SizedBox(height: 4),
                          if (c.unread > 0) Badge(backgroundColor: c.muted ? Colors.grey : null, label: Text(c.unread > 99 ? '99+' : '${c.unread}')),
                        ]),
                        onTap: () => widget.onOpen(c.id),
                      );
                    },
                  ),
          ),
        ),
      ]),
    );
  }
}
