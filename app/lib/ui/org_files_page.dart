import 'dart:io';
import 'package:client_core/client_core.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../state/app_state.dart';
import 'chat_fun.dart';
import 'chat_page.dart';
import 'theme.dart';

class OrgFilesPage extends StatefulWidget {
  final String orgId, orgName;
  const OrgFilesPage({super.key, required this.orgId, required this.orgName});
  @override
  State<OrgFilesPage> createState() => _OrgFilesPageState();
}

class _OrgFilesPageState extends State<OrgFilesPage> {
  List<FileInfo>? _files;
  String? _error;
  bool _busy = false;
  final _query = TextEditingController();
  int _request = 0;
  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final request = ++_request;
    try {
      final f = await context.read<AppState>().api.orgFiles(
        widget.orgId,
        q: _query.text.trim(),
      );
      if (mounted && request == _request) {
        setState(() {
          _files = f;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted && request == _request) setState(() => _error = '$e');
    }
  }

  Future<void> _run(Future<void> Function() action) async {
    setState(() => _busy = true);
    try {
      await action();
      await _load();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _upload() async {
    final api = context.read<AppState>().api;
    final files = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (files == null || !mounted) return;
    await _run(() async {
      for (final f in files.files) {
        if (f.path == null) continue;
        final local = File(f.path!);
        await api.uploadFile(
          '',
          f.name,
          local.openRead(),
          await local.length(),
          orgId: widget.orgId,
        );
      }
    });
  }

  Future<void> _sendToChat(FileInfo f) async {
    final st = context.read<AppState>();
    if (st.members.isEmpty) await st.refreshMembers();
    if (!mounted) return;
    final to = await pickSendTargets(context, title: 'ส่งไฟล์ในแชต', what: '📎 ${f.name}', conversations: st.engine?.sortedConversations ?? <Conversation>[], people: st.members, me: st.me?.id ?? '');
    if (to == null || !mounted) return;
    await _run(() async {
      final opened = await Future.wait(to.people.map(st.openDirect));
      await st.api.sendDriveFile(f.id, [...to.conversations, ...opened.map((c) => c.id)]);
      await st.engine?.resync();
      if (mounted) showInfo(context, 'ส่งแล้ว ${to.length} แห่ง');
    });
  }

  Future<void> _download(FileInfo f) async {
    final api = context.read<AppState>().api;
    await _run(() async {
      final path = await uniquePath(await downloadFolder(), f.name);
      await api.download(f.id, path);
      await openLocalFile(path);
    });
  }

  Future<void> _rename(FileInfo f) async {
    final api = context.read<AppState>().api;
    var draft = f.name;
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('เปลี่ยนชื่อไฟล์'),
        content: TextFormField(
          initialValue: draft,
          onChanged: (value) => draft = value,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('ยกเลิก'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, draft.trim()),
            child: const Text('บันทึก'),
          ),
        ],
      ),
    );
    if (name != null && name.isNotEmpty && mounted) {
      await _run(() => api.renameOrgFile(f.id, name));
    }
  }

  Future<void> _delete(FileInfo f) async {
    final api = context.read<AppState>().api;
    final yes = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('ลบไฟล์องค์กร?'),
        content: Text(f.name),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('ยกเลิก'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('ลบ'),
          ),
        ],
      ),
    );
    if (yes == true && mounted) await _run(() => api.deleteOrgFile(f.id));
  }

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final admin =
        st.orgs.where((o) => o.id == widget.orgId).firstOrNull?.isAdmin ==
            true ||
        st.org?.id == widget.orgId && st.org!.isAdmin;
    return Scaffold(
      appBar: AppBar(
        title: Text('ไฟล์ · ${widget.orgName}'),
        actions: [
          IconButton(
            onPressed: _busy ? null : _load,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _busy ? null : _upload,
        icon: const Icon(Icons.upload_file),
        label: const Text('อัปโหลด'),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(12),
            child: TextField(
              controller: _query,
              onSubmitted: (_) => _load(),
              decoration: InputDecoration(
                labelText: 'ค้นหาไฟล์',
                suffixIcon: IconButton(
                  onPressed: _load,
                  icon: const Icon(Icons.search),
                ),
              ),
            ),
          ),
          if (_busy) const LinearProgressIndicator(),
          if (_error != null)
            Padding(padding: const EdgeInsets.all(16), child: Text(_error!)),
          Expanded(
            child: _files == null
                ? const Center(child: CircularProgressIndicator())
                : _files!.isEmpty
                ? const Center(child: Text('ยังไม่มีไฟล์ หรือไม่พบผลการค้นหา'))
                : ListView(
                    padding: const EdgeInsets.only(bottom: 90),
                    children: [
                      for (final f in _files!)
                        ListTile(
                          leading: Icon(
                            f.isImage
                                ? Icons.image_outlined
                                : Icons.insert_drive_file_outlined,
                          ),
                          title: Text(f.name),
                          subtitle: Text(formatBytes(f.size)),
                          onTap: _busy ? null : () => _download(f),
                          trailing: PopupMenuButton<String>(
                            key: Key('file-menu-${f.id}'),
                            enabled: !_busy,
                            onSelected: (v) => switch (v) {
                              'send' => _sendToChat(f),
                              'download' => _download(f),
                              'rename' => _rename(f),
                              _ => _delete(f),
                            },
                            itemBuilder: (_) => [
                              const PopupMenuItem(value: 'send', child: ListTile(leading: Icon(Icons.send_outlined), title: Text('ส่งในแชต'))),
                              const PopupMenuItem(value: 'download', child: ListTile(leading: Icon(Icons.download), title: Text('ดาวน์โหลด'))),
                              if (admin || f.uploaderId == st.me?.id) ...const [
                                PopupMenuItem(value: 'rename', child: ListTile(leading: Icon(Icons.edit_outlined), title: Text('เปลี่ยนชื่อ'))),
                                PopupMenuItem(value: 'delete', child: ListTile(leading: Icon(Icons.delete_outline), title: Text('ลบ'))),
                              ],
                            ],
                          ),
                        ),
                    ],
                  ),
          ),
          const Padding(
            padding: EdgeInsets.all(8),
            child: Text(
              'สมาชิกองค์กรเห็นไฟล์ร่วมกัน · แสดงสูงสุด 500 รายการ',
              style: TextStyle(fontSize: 11),
            ),
          ),
        ],
      ),
    );
  }
}
