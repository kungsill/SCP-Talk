import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'chat_page.dart';

class MessageSearchPage extends StatefulWidget {
  final String initialQuery;
  const MessageSearchPage({super.key, this.initialQuery = ''});
  @override
  State<MessageSearchPage> createState() => _MessageSearchPageState();
}

class _MessageSearchPageState extends State<MessageSearchPage> {
  late final TextEditingController _query;
  List<Message> _results = [];
  bool _busy = false;
  String? _error;
  bool _searched = false;
  int _request = 0;

  @override
  void initState() {
    super.initState();
    _query = TextEditingController(text: widget.initialQuery);
    if (_query.text.trim().isNotEmpty) _search();
  }

  @override
  void dispose() { _query.dispose(); super.dispose(); }

  Future<void> _search() async {
    final q = _query.text.trim();
    final request = ++_request;
    if (q.isEmpty) {
      setState(() { _results = []; _searched = false; _busy = false; _error = null; });
      return;
    }
    setState(() { _busy = true; _error = null; _searched = true; });
    try {
      final results = await context.read<AppState>().api.searchMessages(q);
      if (mounted && request == _request) setState(() => _results = results);
    } catch (e) {
      if (mounted && request == _request) setState(() => _error = '$e');
    } finally {
      if (mounted && request == _request) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final groups = <String, List<Message>>{};
    for (final m in _results) { groups.putIfAbsent(m.conversationId, () => []).add(m); }
    return Scaffold(
      appBar: AppBar(title: const Text('ค้นหาข้อความ')),
      body: Column(children: [
        Padding(padding: const EdgeInsets.all(12), child: TextField(
          key: const Key('message-search-query'), controller: _query,
          autofocus: widget.initialQuery.isEmpty, maxLength: 200,
          textInputAction: TextInputAction.search, onSubmitted: (_) => _search(),
          decoration: InputDecoration(hintText: 'ค้นหาเนื้อหาในแชตที่คุณเป็นสมาชิก',
            suffixIcon: IconButton(onPressed: _search, icon: const Icon(Icons.search))),
        )),
        if (_busy) const LinearProgressIndicator(),
        if (_error != null) Padding(padding: const EdgeInsets.all(16), child: Text(_error!)),
        if (!_busy && _error == null && _searched && _results.isEmpty)
          const Padding(padding: EdgeInsets.all(24), child: Text('ไม่พบข้อความ')),
        if (!_searched) const Padding(padding: EdgeInsets.all(24), child: Text('พิมพ์คำค้น แล้วกดค้นหา')),
        Expanded(child: ListView(children: [
          for (final entry in groups.entries) ...[
            Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 4), child: Text(
              '${st.engine?.conversations[entry.key]?.name ?? 'แชต'} (${entry.value.length})',
              style: Theme.of(context).textTheme.titleSmall,
            )),
            for (final m in entry.value) ListTile(
              key: Key('search-${m.id}'),
              title: Text(m.body, maxLines: 3, overflow: TextOverflow.ellipsis),
              subtitle: Text('${m.senderName} · ${m.createdAt.toLocal()}'),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.of(context).push(MaterialPageRoute(
                builder: (_) => ChatPage(conversationId: m.conversationId, initialMessage: m))),
            ),
          ],
          if (_results.length >= 100) const Padding(padding: EdgeInsets.all(16), child: Text('แสดง 100 ผลลัพธ์ล่าสุด กรุณาระบุคำค้นให้เจาะจงขึ้น')),
        ])),
      ]),
    );
  }
}
