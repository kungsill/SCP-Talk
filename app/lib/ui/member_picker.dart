import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'theme.dart';

/// Multi- or single-select list of organization members.
class MemberPickerPage extends StatefulWidget {
  final String title;
  final bool multi;
  final Set<String> exclude;
  final Set<String> initial;
  const MemberPickerPage({super.key, required this.title, this.multi = true, this.exclude = const {}, this.initial = const {}});

  static Future<Set<String>?> pick(BuildContext context, {required String title, bool multi = true, Set<String> exclude = const {}, Set<String> initial = const {}}) =>
      Navigator.of(context).push<Set<String>>(MaterialPageRoute(builder: (_) => MemberPickerPage(title: title, multi: multi, exclude: exclude, initial: initial)));

  @override
  State<MemberPickerPage> createState() => _MemberPickerPageState();
}

class _MemberPickerPageState extends State<MemberPickerPage> {
  late final Set<String> _selected = {...widget.initial};
  String _q = '';

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final meId = st.me?.id;
    final q = _q.toLowerCase();
    final list = st.members
        .where((m) => m.userId != meId && !widget.exclude.contains(m.userId))
        .where((m) => q.isEmpty || m.displayName.toLowerCase().contains(q) || m.email.toLowerCase().contains(q) || (m.departmentName ?? '').toLowerCase().contains(q))
        .toList();
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title),
        actions: [
          if (widget.multi)
            TextButton(
              key: const Key('picker-done'),
              onPressed: _selected.isEmpty ? null : () => Navigator.pop(context, _selected),
              child: Text('ตกลง (${_selected.length})'),
            ),
        ],
      ),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.all(12),
          child: TextField(decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'ค้นหาชื่อ อีเมล หรือแผนก'), onChanged: (v) => setState(() => _q = v)),
        ),
        Expanded(
          child: list.isEmpty
              ? const Center(child: Text('ไม่พบสมาชิก'))
              : ListView.builder(
                  itemCount: list.length,
                  itemBuilder: (_, i) {
                    final m = list[i];
                    final sub = [if (m.title.isNotEmpty) m.title, if (m.departmentName != null) m.departmentName!].join(' · ');
                    final avatar = Avatar(name: m.displayName, seed: m.userId, online: st.isOnline(m.userId), photo: m.avatarFileId);
                    if (!widget.multi) {
                      return ListTile(leading: avatar, title: Text(m.displayName), subtitle: Text(sub.isEmpty ? m.email : sub), onTap: () => Navigator.pop(context, {m.userId}));
                    }
                    return CheckboxListTile(
                      key: Key('pick-${m.email}'),
                      secondary: avatar,
                      title: Text(m.displayName),
                      subtitle: Text(sub.isEmpty ? m.email : sub),
                      value: _selected.contains(m.userId),
                      onChanged: (v) => setState(() => v == true ? _selected.add(m.userId) : _selected.remove(m.userId)),
                    );
                  },
                ),
        ),
      ]),
    );
  }
}

String roleLabel(String r) => switch (r) { 'owner' => 'เจ้าของ', 'admin' => 'ผู้ดูแล', _ => 'สมาชิก' };

Widget memberSubtitle(Member m) {
  final parts = [if (m.title.isNotEmpty) m.title, if (m.departmentName != null) m.departmentName!, if (m.role != 'member') roleLabel(m.role)];
  return Text(parts.isEmpty ? m.email : parts.join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis);
}
