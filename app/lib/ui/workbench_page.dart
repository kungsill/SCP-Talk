import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'meetings_page.dart';
import 'web_module_page.dart';
import 'workbench_items.dart';

/// DingTalk-style "พื้นที่ทำงาน": a grid of the organization's apps.
class WorkbenchPage extends StatelessWidget {
  final bool isAdmin;
  const WorkbenchPage({super.key, required this.isAdmin});

  void _open(BuildContext context, WorkbenchItem item) {
    final path = item.path;
    if (path == null) {
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => const MeetingsPage()));
      return;
    }
    openWebModule(context, title: item.label, path: embedPath(path, context.read<AppState>().org?.id));
  }

  @override
  Widget build(BuildContext context) {
    final items = workbenchItems(isAdmin: isAdmin);
    final sections = {for (final i in items) i.section};
    final orgName = context.select<AppState, String?>((s) => s.org?.name);
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('พื้นที่ทำงาน')),
      body: ListView(padding: const EdgeInsets.fromLTRB(12, 0, 12, 24), children: [
        if (orgName != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
            child: Text(orgName, style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
          ),
        for (final section in sections)
          Card(
            margin: const EdgeInsets.only(bottom: 12),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 4),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(section, style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.bold)),
                const SizedBox(height: 8),
                GridView.count(
                  crossAxisCount: 4,
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  childAspectRatio: 0.82,
                  children: [for (final i in items.where((i) => i.section == section)) _Tile(item: i, onTap: () => _open(context, i))],
                ),
              ]),
            ),
          ),
      ]),
    );
  }
}

class _Tile extends StatelessWidget {
  final WorkbenchItem item;
  final VoidCallback onTap;
  const _Tile({required this.item, required this.onTap});

  @override
  Widget build(BuildContext context) => InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          Container(
            width: 46,
            height: 46,
            decoration: BoxDecoration(color: item.color, borderRadius: BorderRadius.circular(14)),
            child: Icon(item.icon, color: Colors.white, size: 26),
          ),
          const SizedBox(height: 6),
          Text(item.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.bodySmall),
        ]),
      );
}
