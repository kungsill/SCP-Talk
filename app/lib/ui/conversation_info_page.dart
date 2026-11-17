import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'member_picker.dart';
import 'theme.dart';
import 'secret_keys_page.dart';

class ConversationInfoPage extends StatefulWidget {
  final String conversationId;
  const ConversationInfoPage({super.key, required this.conversationId});
  @override
  State<ConversationInfoPage> createState() => _ConversationInfoPageState();
}

class _ConversationInfoPageState extends State<ConversationInfoPage> {
  Conversation? _c;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  Future<void> _reload() async {
    final st = context.read<AppState>();
    try {
      final c = await st.api.conversation(widget.conversationId);
      st.engine?.adopt(c);
      if (mounted) setState(() => _c = c);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _do(Future<void> Function() fn) async {
    setState(() => _busy = true);
    try {
      await fn();
      await _reload();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _rename() async {
    final ctl = TextEditingController(text: _c!.name);
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('เปลี่ยนชื่อกลุ่ม'),
        content: TextField(controller: ctl, autofocus: true),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('ยกเลิก')), FilledButton(onPressed: () => Navigator.pop(ctx, ctl.text), child: const Text('บันทึก'))],
      ),
    );
    if (name != null && name.trim().isNotEmpty) await _do(() async => context.read<AppState>().api.renameConversation(_c!.id, name.trim()));
  }

  Future<bool> _confirm(String text) async =>
      await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          content: Text(text),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('ยกเลิก')), FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('ยืนยัน'))],
        ),
      ) ==
      true;

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final c = _c;
    if (c == null) return Scaffold(appBar: AppBar(), body: const Center(child: CircularProgressIndicator()));
    final me = st.me!.id;
    final members = c.members ?? [];
    return Scaffold(
      appBar: AppBar(title: Text(c.isGroup ? 'ข้อมูลกลุ่ม' : 'ข้อมูลแชต')),
      body: AbsorbPointer(
        absorbing: _busy,
        child: ListView(children: [
          const SizedBox(height: 16),
          Center(child: Avatar(name: c.name, seed: c.peerId ?? c.id, group: c.isGroup, size: 72, photo: c.peerAvatarFileId)),
          const SizedBox(height: 8),
          Center(child: Text(c.name, style: Theme.of(context).textTheme.titleLarge)),
          if (c.isGroup) Center(child: Text('${members.length} สมาชิก · บทบาทของคุณ: ${roleLabel(c.myRole)}')),
          const SizedBox(height: 8),
          SwitchListTile(
            secondary: const Icon(Icons.notifications_off_outlined),
            title: const Text('ปิดการแจ้งเตือน'),
            value: c.muted,
            onChanged: (v) => _do(() => st.api.setMuted(c.id, v)),
          ),
          if(c.secret) ListTile(leading:const Icon(Icons.key),title:const Text('กุญแจแชตเข้ารหัส'),subtitle:const Text('นำเข้า หรือแชร์ผ่านช่องทางอื่น'),onTap:()=>Navigator.of(context).push(MaterialPageRoute(builder:(_)=>SecretKeysPage(conversationId:c.id)))),
          if(!c.isGroup||c.isAdmin) ListTile(leading:const Icon(Icons.timer_outlined),title:const Text('ลบข้อความใหม่อัตโนมัติ'),
            subtitle:Text(c.retentionSeconds==0?'ปิด':'หลังส่ง ${c.retentionSeconds~/60} นาที'),
            trailing:DropdownButton<int>(value:[0,60,3600,86400,604800].contains(c.retentionSeconds)?c.retentionSeconds:null,
              items:const[DropdownMenuItem(value:0,child:Text('ปิด')),DropdownMenuItem(value:60,child:Text('1 นาที')),DropdownMenuItem(value:3600,child:Text('1 ชั่วโมง')),DropdownMenuItem(value:86400,child:Text('1 วัน')),DropdownMenuItem(value:604800,child:Text('7 วัน'))],
              onChanged:(v){if(v!=null)_do(()async{await st.api.setRetention(c.id,v);});})),
          if (c.isGroup && c.isAdmin) ListTile(leading: const Icon(Icons.edit), title: const Text('เปลี่ยนชื่อกลุ่ม'), onTap: _rename),
          if (c.isGroup)
            ListTile(
              leading: const Icon(Icons.person_add_alt),
              title: const Text('เพิ่มสมาชิก'),
              onTap: () async {
                final picked = await MemberPickerPage.pick(context, title: 'เพิ่มสมาชิก', exclude: members.map((m) => m.userId).toSet());
                if (picked != null && picked.isNotEmpty) await _do(() async => st.api.addMembers(c.id, picked.toList()));
              },
            ),
          const Divider(),
          Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: Text('สมาชิก', style: Theme.of(context).textTheme.titleSmall)),
          for (final m in members)
            ListTile(
              leading: Avatar(name: m.displayName, seed: m.userId, online: st.isOnline(m.userId), photo: m.avatarFileId),
              title: Text(m.userId == me ? '${m.displayName} (คุณ)' : m.displayName),
              subtitle: Text(roleLabel(m.role)),
              trailing: c.isGroup && m.userId != me && (c.myRole == 'owner' || (c.myRole == 'admin' && m.role == 'member'))
                  ? PopupMenuButton<String>(
                      onSelected: (v) async {
                        switch (v) {
                          case 'admin':
                          case 'member':
                          case 'owner':
                            if (v == 'owner' && !await _confirm('โอนความเป็นเจ้าของกลุ่มให้ ${m.displayName}?')) return;
                            await _do(() => st.api.setConvMemberRole(c.id, m.userId, v));
                          case 'remove':
                            if (await _confirm('นำ ${m.displayName} ออกจากกลุ่ม?')) await _do(() => st.api.removeConvMember(c.id, m.userId));
                        }
                      },
                      itemBuilder: (_) => [
                        if (c.myRole == 'owner' && m.role != 'admin') const PopupMenuItem(value: 'admin', child: Text('ตั้งเป็นผู้ดูแล')),
                        if (c.myRole == 'owner' && m.role == 'admin') const PopupMenuItem(value: 'member', child: Text('ยกเลิกผู้ดูแล')),
                        if (c.myRole == 'owner') const PopupMenuItem(value: 'owner', child: Text('โอนความเป็นเจ้าของ')),
                        const PopupMenuItem(value: 'remove', child: Text('นำออกจากกลุ่ม', style: TextStyle(color: Colors.red))),
                      ],
                    )
                  : null,
            ),
          if (c.isGroup) ...[
            const Divider(),
            ListTile(
              leading: const Icon(Icons.logout, color: Colors.red),
              title: const Text('ออกจากกลุ่ม', style: TextStyle(color: Colors.red)),
              onTap: () async {
                if (!await _confirm('ออกจากกลุ่ม "${c.name}"?')) return;
                try {
                  await st.api.removeConvMember(c.id, me);
                  await st.engine?.resync();
                  if (context.mounted) Navigator.of(context).popUntil((r) => r.isFirst);
                } catch (e) {
                  if (context.mounted) showError(context, e);
                }
              },
            ),
          ],
        ]),
      ),
    );
  }
}
