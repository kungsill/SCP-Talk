import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'web_module_page.dart';
import 'workbench_items.dart';

/// The "เอกสาร" tab: documents, files and the knowledge base in one place.
class DocsTabPage extends StatefulWidget {
  const DocsTabPage({super.key});

  @override
  State<DocsTabPage> createState() => _DocsTabPageState();
}

class _DocsTabPageState extends State<DocsTabPage> {
  static const _sections = [('/docs', 'เอกสาร', Icons.description_outlined), ('/drive', 'ไฟล์', Icons.folder_outlined), ('/wiki', 'คลังความรู้', Icons.menu_book_outlined)];
  String _section = '/docs';

  @override
  Widget build(BuildContext context) {
    final orgId = context.select<AppState, String?>((s) => s.org?.id);
    final picker = SegmentedButton<String>(
      segments: [for (final s in _sections) ButtonSegment(value: s.$1, label: Text(s.$2), icon: Icon(s.$3))],
      selected: {_section},
      showSelectedIcon: false,
      onSelectionChanged: (v) => setState(() => _section = v.first),
    );
    if (!embedsWeb) {
      return Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Text('เอกสาร ไฟล์ และคลังความรู้เปิดในเบราว์เซอร์'),
          const SizedBox(height: 12),
          for (final s in _sections)
            Padding(
              padding: const EdgeInsets.all(4),
              child: OutlinedButton.icon(onPressed: () => openInBrowser(context, s.$1), icon: Icon(s.$3), label: Text(s.$2)),
            ),
        ]),
      );
    }
    return Column(children: [
      Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 4), child: SizedBox(width: double.infinity, child: picker)),
      // Keyed by organization so switching org starts a fresh page.
      Expanded(child: ScpWebView(key: ValueKey(orgId), path: embedPath(_section, orgId))),
    ]);
  }
}
