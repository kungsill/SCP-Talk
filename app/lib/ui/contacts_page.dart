import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'member_picker.dart';
import 'theme.dart';

class ContactsPage extends StatefulWidget {
  final void Function(String userId) onMessage;
  const ContactsPage({super.key, required this.onMessage});
  @override
  State<ContactsPage> createState() => _ContactsPageState();
}

class _ContactsPageState extends State<ContactsPage> {
  String _q = '';
  String? _dept;
  List<Department> _departments = [];

  @override
  void initState() {
    super.initState();
    _loadDepartments();
  }

  Future<void> _loadDepartments() async {
    final st = context.read<AppState>();
    final org = st.org;
    if (org == null) return;
    try {
      final d = await st.api.departments(org.id);
      if (mounted) setState(() => _departments = d);
    } catch (_) {}
  }

  void _showProfile(Member m) {
    final st = context.read<AppState>();
    showModalBottomSheet(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Avatar(name: m.displayName, seed: m.userId, size: 72, online: st.isOnline(m.userId)),
            const SizedBox(height: 12),
            Text(m.displayName, style: Theme.of(context).textTheme.titleLarge),
            if (m.title.isNotEmpty) Text(m.title),
            if (m.departmentName != null) Text(m.departmentName!, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
            const SizedBox(height: 12),
            ListTile(leading: const Icon(Icons.email_outlined), title: SelectableText(m.email), dense: true),
            if (m.phone.isNotEmpty) ListTile(leading: const Icon(Icons.phone_outlined), title: SelectableText(m.phone), dense: true),
            ListTile(leading: const Icon(Icons.verified_user_outlined), title: Text(roleLabel(m.role)), dense: true),
            const SizedBox(height: 8),
            if (m.userId != st.me?.id)
              FilledButton.icon(
                key: const Key('profile-message'),
                onPressed: () {
                  Navigator.pop(ctx);
                  widget.onMessage(m.userId);
                },
                icon: const Icon(Icons.chat_bubble_outline),
                label: const Text('ส่งข้อความ'),
              ),
          ]),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final q = _q.toLowerCase();
    final list = st.members
        .where((m) => _dept == null || m.departmentId == _dept)
        .where((m) => q.isEmpty || m.displayName.toLowerCase().contains(q) || m.email.toLowerCase().contains(q) || (m.departmentName ?? '').toLowerCase().contains(q) || m.title.toLowerCase().contains(q))
        .toList();
    return Scaffold(
      appBar: AppBar(title: Text('รายชื่อ · ${st.org?.name ?? ''}'), actions: [
        if (st.orgs.length > 1)
          PopupMenuButton<Org>(
            tooltip: 'เปลี่ยนองค์กร',
            icon: const Icon(Icons.swap_horiz),
            onSelected: st.selectOrg,
            itemBuilder: (_) => [for (final o in st.orgs) PopupMenuItem(value: o, child: Text(o.name))],
          ),
      ]),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
          child: TextField(key: const Key('contact-search'), decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'ค้นหาชื่อ ตำแหน่ง แผนก หรืออีเมล'), onChanged: (v) => setState(() => _q = v)),
        ),
        if (_departments.isNotEmpty)
          SizedBox(
            height: 48,
            child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 8), children: [
              Padding(padding: const EdgeInsets.all(4), child: ChoiceChip(label: const Text('ทั้งหมด'), selected: _dept == null, onSelected: (_) => setState(() => _dept = null))),
              for (final d in _departments)
                Padding(
                  padding: const EdgeInsets.all(4),
                  child: ChoiceChip(label: Text('${d.name} (${d.memberCount})'), selected: _dept == d.id, onSelected: (_) => setState(() => _dept = d.id)),
                ),
            ]),
          ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () async {
              await st.refreshMembers();
              await _loadDepartments();
            },
            child: ListView.builder(
              itemCount: list.length,
              itemBuilder: (_, i) {
                final m = list[i];
                return ListTile(
                  key: Key('member-${m.email}'),
                  leading: Avatar(name: m.displayName, seed: m.userId, online: st.isOnline(m.userId)),
                  title: Text(m.userId == st.me?.id ? '${m.displayName} (คุณ)' : m.displayName),
                  subtitle: memberSubtitle(m),
                  trailing: m.userId == st.me?.id ? null : IconButton(tooltip: 'ส่งข้อความ', icon: const Icon(Icons.chat_bubble_outline), onPressed: () => widget.onMessage(m.userId)),
                  onTap: () => _showProfile(m),
                );
              },
            ),
          ),
        ),
      ]),
    );
  }
}
