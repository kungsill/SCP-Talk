import 'dart:async';
import 'dart:io';

import 'package:client_core/client_core.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'call_screen.dart';
import 'chat_fun.dart';
import 'chat_list_page.dart' show previewText;
import 'conversation_info_page.dart';
import 'theme.dart';

/// Folder where received files are saved.
Future<String> downloadFolder() async {
  Directory? base;
  if (Platform.isWindows) {
    base = await getDownloadsDirectory();
  } else if (Platform.isAndroid) {
    base = await getExternalStorageDirectory();
  }
  base ??= await getApplicationDocumentsDirectory();
  final dir = Directory(p.join(base.path, 'SCP Talk'));
  await dir.create(recursive: true);
  return dir.path;
}

Future<String> uniquePath(String folder, String name) async {
  final safe = name.replaceAll(RegExp(r'[<>:"/\\|?*\x00-\x1F]'), '_');
  var path = p.join(folder, safe);
  var i = 1;
  while (await File(path).exists()) {
    path = p.join(folder, '${p.basenameWithoutExtension(safe)} ($i)${p.extension(safe)}');
    i++;
  }
  return path;
}

Future<void> openLocalFile(String path) async {
  if (Platform.isWindows) {
    await Process.run('explorer.exe', [path]);
  } else {
    await OpenFilex.open(path);
  }
}

class ChatPage extends StatefulWidget {
  final String conversationId;
  final bool embedded;
  final Message? initialMessage;
  const ChatPage({super.key, required this.conversationId, this.embedded = false, this.initialMessage});
  @override
  State<ChatPage> createState() => _ChatPageState();
}

class _ChatPageState extends State<ChatPage> {
  final _input = TextEditingController();
  final _focus = FocusNode();
  final _scroll = ScrollController();
  bool _loadingOlder = false;
  bool _ding = false;
  bool _acking = false;
  bool _loadingFocus = false;
  Message? _focusedMessage;
  Message? _replyTo;
  late final AppState _st;
  final Map<String, String> _downloaded = {}; // fileId -> local path
  final Map<String, double> _progress = {};
  Presence? _peer; // the other person of a direct chat: online, duty, quiet
  Timer? _peerTimer;

  ChatEngine? get _engine => _st.engine;

  @override
  void initState() {
    super.initState();
    _st = context.read<AppState>();
    _scroll.addListener(_onScroll);
    _focusedMessage = widget.initialMessage;
    _loadingFocus = _focusedMessage != null;
    _open();
    _peerTimer = Timer.periodic(const Duration(minutes: 1), (_) => _loadPeer());
  }

  Future<void> _loadPeer() async {
    final conv = _engine?.conversations[widget.conversationId];
    final peer = conv?.peerId;
    if (conv == null || conv.isGroup || peer == null) return;
    try {
      final p = (await _st.api.presence([peer]))[peer];
      if (mounted) setState(() => _peer = p);
    } catch (_) {}
  }

  Future<void> _open() async {
    try {
      await _engine?.open(widget.conversationId);
      if (_focusedMessage != null) await _engine?.reveal(_focusedMessage!);
      unawaited(_loadPeer());
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _loadingFocus = false);
    }
  }

  @override
  void dispose() {
    _engine?.close(widget.conversationId);
    _peerTimer?.cancel();
    _input.dispose();
    _focus.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    // reverse: true → maxScrollExtent is the top (oldest messages).
    if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 300 && !_loadingOlder && (_engine?.hasOlder(widget.conversationId) ?? false)) {
      _loadingOlder = true;
      _engine!.loadOlder(widget.conversationId).whenComplete(() => _loadingOlder = false);
    }
  }

  Future<void> _send() async {
    final text = _input.text;
    if (text.trim().isEmpty) return;
    final ding = _ding;
    try {
      await _engine?.sendText(widget.conversationId, text, ding: ding, replyTo:_replyTo?.id);
      _input.clear(); _focus.requestFocus();
      if(mounted)setState(() { _ding = false; _focusedMessage = null; _replyTo = null; });
    } catch(e) { if(mounted)showError(context,e); }
  }

  Future<void> _forward(Message m) async {
    if (_st.members.isEmpty) await _st.refreshMembers();
    if (!mounted) return;
    final to = await pickSendTargets(context,
        title: 'ส่งต่อไปยัง', what: previewText(m), action: 'ส่งต่อ', conversations: _engine?.sortedConversations ?? <Conversation>[], people: _st.members, me: _st.me?.id ?? '');
    if (to == null || !mounted) return;
    await _engine?.forward(m, to.conversations, people: to.people);
    if (mounted) showInfo(context, 'ส่งต่อแล้ว ${to.length} แห่ง');
  }

  Future<void> _sticker() async {
    final info = _st.serverInfo ?? await _st.api.serverInfo().catchError((_) => <String, dynamic>{});
    if (!mounted) return;
    final choice = await pickSticker(context, gifSearch: info['gifSearch'] == true, pickDeviceGif: () async {
      final res = await FilePicker.platform.pickFiles(type: FileType.custom, allowedExtensions: ['gif', 'webp', 'png']);
      return res?.files.single.path;
    });
    if (choice == null || !mounted) return;
    try {
      if (choice.sticker != null) await _engine?.sendSticker(widget.conversationId, choice.sticker!);
      if (choice.gifId != null) await _engine?.sendGif(widget.conversationId, choice.gifId!);
      if (choice.devicePath != null) await _engine?.sendFile(widget.conversationId, choice.devicePath!);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _react(Message m, String? emoji) async {
    try {
      await _engine?.react(m, emoji);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _dingStatus(Message m) async {
    final recipients = await _st.api.dingState(m.id);
    if (!mounted) return;
    await showDialog(context: context, builder: (ctx) => AlertDialog(
      title: const Text('สถานะข้อความด่วน'),
      content: SizedBox(width: 400, child: ListView(shrinkWrap: true, children: [
        for (final r in recipients) ListTile(title: Text(r.displayName),
          leading: Icon(r.ackedAt == null ? Icons.hourglass_empty : Icons.check_circle,
            color: r.ackedAt == null ? Colors.orange : Colors.green),
          subtitle: Text(r.ackedAt == null ? 'ยังไม่ยืนยัน' : 'ยืนยันแล้ว ${DateFormat('d/M HH:mm').format(r.ackedAt!)}')),
      ])),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('ปิด'))],
    ));
  }

  Future<void> _ack(Message m) async {
    setState(() => _acking = true);
    try { await _engine?.acknowledge(m); }
    catch (e) { if (mounted) showError(context, e); }
    finally { if (mounted) setState(() => _acking = false); }
  }

  Future<void> _attach() async {
    final res = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (res == null) return;
    for (final f in res.files) {
      if (f.path == null) continue;
      await _engine?.sendFile(widget.conversationId, f.path!);
    }
  }

  Future<void> _download(FileInfo f, {bool open = true}) async {
    try {
      var local = _downloaded[f.id];
      if (local == null || !await File(local).exists()) {
        final dest = await uniquePath(await downloadFolder(), f.name);
        setState(() => _progress[f.id] = 0);
        await _st.api.download(f.id, dest, onProgress: (got, total) {
          if (total > 0 && mounted) setState(() => _progress[f.id] = got / total);
        });
        local = dest;
        _downloaded[f.id] = dest;
        if (mounted) showInfo(context, 'บันทึกแล้ว: $dest');
      }
      if (open) await openLocalFile(local);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _progress.remove(f.id));
    }
  }

  void _messageMenu(Message m, Offset? at) async {
    final mine = m.senderId == _st.me?.id;
    final canRecall = mine && !m.recalled && !m.isPending && DateTime.now().difference(m.createdAt) < const Duration(hours: 24);
    final items = <PopupMenuEntry<String>>[
      if (!m.recalled && !m.isPending && !m.isSystem) ReactionPickerItem(current: m.myReaction(_st.me?.id ?? '')),
      if (!m.recalled && !m.isPending && !m.isSystem) const PopupMenuDivider(),
      if (!m.recalled && !m.isPending && !m.isSystem) const PopupMenuItem(value:'reply',child:ListTile(leading:Icon(Icons.reply),title:Text('ตอบกลับ'))),
      if (!m.recalled && !m.isPending && !m.isSystem && _engine?.conversations[m.conversationId]?.secret != true) const PopupMenuItem(value: 'forward', child: ListTile(leading: Icon(Icons.forward), title: Text('ส่งต่อ...'))),
      if (m.ding && !m.recalled && !m.isPending) const PopupMenuItem(value: 'ding-status', child: ListTile(leading: Icon(Icons.fact_check), title: Text('ดูผู้รับทราบข้อความด่วน'))),
      if (m.type == 'text' && !m.recalled) const PopupMenuItem(value: 'copy', child: ListTile(leading: Icon(Icons.copy), title: Text('คัดลอก'))),
      if (m.file != null && !m.recalled) const PopupMenuItem(value: 'save', child: ListTile(leading: Icon(Icons.download), title: Text('บันทึกไฟล์'))),
      if (canRecall) const PopupMenuItem(value: 'recall', child: ListTile(leading: Icon(Icons.undo), title: Text('ดึงข้อความกลับ'))),
      if (m.state == SendState.failed) const PopupMenuItem(value: 'retry', child: ListTile(leading: Icon(Icons.refresh), title: Text('ส่งอีกครั้ง'))),
      if (m.isPending) const PopupMenuItem(value: 'discard', child: ListTile(leading: Icon(Icons.delete_outline), title: Text('ยกเลิกการส่ง'))),
    ];
    if (items.isEmpty) return;
    final size = MediaQuery.sizeOf(context);
    final pos = at ?? Offset(size.width / 2, size.height / 2);
    final v = await showMenu<String>(context: context, position: RelativeRect.fromLTRB(pos.dx, pos.dy, size.width - pos.dx, size.height - pos.dy), items: items);
    if (!mounted || v == null) return;
    if (v.startsWith('react:')) {
      final e = v.substring(6);
      return _react(m, e.isEmpty ? null : e);
    }
    try {
      switch (v) {
        case 'reply':
          setState(()=>_replyTo=m);_focus.requestFocus();
        case 'forward':
          await _forward(m);
        case 'ding-status':
          await _dingStatus(m);
        case 'copy':
          final text = await _st.secrets?.decrypt(m.conversationId,m.body) ?? m.body;
          await Clipboard.setData(ClipboardData(text: text));
        case 'save':
          await _download(m.file!, open: false);
        case 'recall':
          await _engine?.recall(m);
        case 'retry':
          await _engine?.retry(m.clientMsgId!);
        case 'discard':
          await _engine?.discard(m.clientMsgId!);
      }
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final engine = st.engine;
    final conv = engine?.conversations[widget.conversationId];
    if (engine == null || conv == null) {
      return Scaffold(appBar: AppBar(), body: const Center(child: Text('ไม่พบแชตนี้ หรือคุณไม่ได้เป็นสมาชิกแล้ว')));
    }
    final messages = engine.messagesOf(conv.id).where((m) => _focusedMessage == null || m.seq <= _focusedMessage!.seq).toList();
    final pending = engine.pendingDings[conv.id] ?? <Message>[];
    final typing = engine.typingIn(conv.id).map((id) => conv.members?.where((m) => m.userId == id).firstOrNull?.displayName ?? '').where((n) => n.isNotEmpty).toList();
    final peerOnline = conv.peerId != null && st.isOnline(conv.peerId!);
    final subtitle = typing.isNotEmpty
        ? '${typing.join(', ')} กำลังพิมพ์...'
        : conv.isGroup
            ? '${conv.memberCount} คน'
            : [_peer?.text ?? (peerOnline ? 'ออนไลน์' : 'ออฟไลน์'), if (_peer?.quietText != null) _peer!.quietText!].join(' · ');

    return Scaffold(
      appBar: AppBar(
        automaticallyImplyLeading: !widget.embedded,
        titleSpacing: widget.embedded ? 16 : 0,
        title: Row(children: [
          Avatar(name: conv.name, seed: conv.peerId ?? conv.id, group: conv.isGroup, size: 36, online: peerOnline, photo: conv.peerAvatarFileId),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(conv.name, maxLines: 1, overflow: TextOverflow.ellipsis),
              Text(subtitle, style: TextStyle(fontSize: 12, color: typing.isNotEmpty ? Brand.pink : Theme.of(context).colorScheme.onSurfaceVariant)),
            ]),
          ),
        ]),
        actions: [
          if (!conv.secret) ...[
            IconButton(key: const Key('call-audio'), tooltip: 'โทรเสียง', icon: const Icon(Icons.call_outlined), onPressed: () => startCall(context, conv.id, video: false)),
            IconButton(key: const Key('call-video'), tooltip: 'วิดีโอคอล', icon: const Icon(Icons.videocam_outlined), onPressed: () => startCall(context, conv.id, video: true)),
          ],
          IconButton(
            key: const Key('conv-info'),
            tooltip: 'ข้อมูลแชต',
            icon: const Icon(Icons.info_outline),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ConversationInfoPage(conversationId: conv.id))),
          ),
        ],
      ),
      body: Column(children: [
        if (_loadingFocus) const LinearProgressIndicator(),
        if (_focusedMessage != null) MaterialBanner(
          content: const Text('ตำแหน่งข้อความจากผลการค้นหา'),
          actions: [TextButton(onPressed: () => setState(() => _focusedMessage = null), child: const Text('กลับข้อความล่าสุด'))],
        ),
        if (pending.isNotEmpty) MaterialBanner(
          backgroundColor: Theme.of(context).colorScheme.tertiaryContainer,
          leading: const Icon(Icons.notification_important, color: Colors.deepOrange),
          content: Text('ข้อความด่วนรอรับทราบ ${pending.length} ข้อความ\n${pending.first.senderName}: ${pending.first.body}', maxLines: 4, overflow: TextOverflow.ellipsis),
          actions: [FilledButton(key: const Key('ding-ack'), onPressed: _acking ? null : () => _ack(pending.first), child: const Text('ยืนยันว่าอ่านแล้ว'))],
        ),
        Expanded(
          child: ListView.builder(
            key: const Key('message-list'),
            controller: _scroll,
            reverse: true,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            itemCount: messages.length,
            itemBuilder: (_, i) {
              final idx = messages.length - 1 - i;
              final m = messages[idx];
              final prev = idx > 0 ? messages[idx - 1] : null;
              final showDate = prev == null || !_sameDay(prev.createdAt, m.createdAt);
              final showName = conv.isGroup && m.senderId != st.me?.id && (prev == null || prev.senderId != m.senderId || showDate || prev.isSystem);
              final mine = m.senderId == st.me?.id;
              final bubble = _Bubble(
                  key: Key('msg-${m.clientMsgId ?? m.id}'),
                  message: m,
                  replyMessage:messages.where((x)=>x.id==m.replyTo).firstOrNull,
                  mine: mine,
                  showName: showName,
                  readCount: engine.readCount(conv, m),
                  isGroup: conv.isGroup,
                  progress: m.file == null ? null : _progress[m.file!.id],
                  downloaded: m.file != null && _downloaded.containsKey(m.file!.id),
                  api: st.api,
                  onFileTap: () => m.file != null && !m.isPending ? _download(m.file!) : null,
                  onMenu: (pos) => _messageMenu(m, pos),
                  me: st.me?.id ?? '',
                  nameOf: (u) => conv.members?.where((x) => x.userId == u).firstOrNull?.displayName ?? 'สมาชิก',
                  onReact: (e) => _react(m, e),
                );
              // In groups, the sender's face starts each run of their messages.
              final sender = conv.isGroup && !mine && !m.isSystem ? conv.members?.where((x) => x.userId == m.senderId).firstOrNull : null;
              return ColoredBox(color: m.id == _focusedMessage?.id ? Colors.amber.withValues(alpha: 0.2) : Colors.transparent, child: Column(children: [
                if (showDate) _DateChip(m.createdAt),
                if (conv.isGroup && !mine && !m.isSystem)
                  Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    showName
                        ? Padding(padding: const EdgeInsets.only(top: 24), child: Avatar(name: m.senderName, seed: m.senderId ?? '', size: 30, photo: sender?.avatarFileId))
                        : const SizedBox(width: 30),
                    const SizedBox(width: 6),
                    Expanded(child: bubble),
                  ])
                else
                  bubble,
              ]));
            },
          ),
        ),
        const Divider(height: 1),
        if (_peer?.quietText != null)
          Container(
            key: const Key('peer-quiet'),
            width: double.infinity,
            color: Theme.of(context).colorScheme.errorContainer.withValues(alpha: 0.5),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            child: Text('${_peer!.quietText} · ข้อความจะส่งถึง แต่${conv.name}จะไม่ได้รับการแจ้งเตือน (รวมถึงข้อความด่วนและสายโทร)', style: const TextStyle(fontSize: 12.5)),
          ),
        if(_replyTo!=null) ListTile(dense:true,leading:const Icon(Icons.reply),title:Text('ตอบกลับ ${_replyTo!.senderName}'),
          subtitle:Text(_replyTo!.body.startsWith('enc:v1:')?'🔒 ข้อความเข้ารหัส':(_replyTo!.file?.name??_replyTo!.body),maxLines:2,overflow:TextOverflow.ellipsis),
          trailing:IconButton(tooltip:'ยกเลิกตอบกลับ',onPressed:()=>setState(()=>_replyTo=null),icon:const Icon(Icons.close))),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(4, 6, 8, 6),
            child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
              if(!conv.secret) IconButton(key: const Key('attach'), tooltip: 'แนบไฟล์', icon: const Icon(Icons.attach_file), onPressed: _attach),
              if(!conv.secret) IconButton(key: const Key('sticker'), tooltip: 'สติกเกอร์', icon: const Icon(Icons.emoji_emotions_outlined), onPressed: _sticker),
              if(!conv.secret && conv.retentionSeconds==0)
              IconButton(key: const Key('ding-toggle'), tooltip: 'ข้อความด่วน · ผู้รับต้องกดรับทราบ',
                isSelected: _ding, color: _ding ? Colors.deepOrange : null,
                icon: const Icon(Icons.notification_important_outlined), selectedIcon: const Icon(Icons.notification_important),
                onPressed: () => setState(() => _ding = !_ding)),
              Expanded(
                child: CallbackShortcuts(
                  bindings: {
                    // Desktop: Enter sends, Shift+Enter adds a new line.
                    if (Platform.isWindows) const SingleActivator(LogicalKeyboardKey.enter): _send,
                  },
                  child: TextField(
                    key: const Key('composer'),
                    controller: _input,
                    focusNode: _focus,
                    minLines: 1,
                    maxLines: 6,
                    maxLength: 5000,
                    buildCounter: (_, {required currentLength, required isFocused, maxLength}) => null,
                    textInputAction: Platform.isWindows ? TextInputAction.newline : TextInputAction.send,
                    onSubmitted: (_) => _send(),
                    onChanged: (_) => engine.sendTyping(conv.id),
                    decoration: const InputDecoration(hintText: 'พิมพ์ข้อความ...', border: OutlineInputBorder(borderRadius: BorderRadius.all(Radius.circular(20)))),
                  ),
                ),
              ),
              const SizedBox(width: 4),
              IconButton.filled(key: const Key('send'), tooltip: 'ส่ง', icon: const Icon(Icons.send), onPressed: _send),
            ]),
          ),
        ),
      ]),
    );
  }
}

bool _sameDay(DateTime a, DateTime b) => a.year == b.year && a.month == b.month && a.day == b.day;

class _DateChip extends StatelessWidget {
  final DateTime d;
  const _DateChip(this.d);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Chip(label: Text(DateFormat('EEEEที่ d MMMM y', 'th').format(d), style: const TextStyle(fontSize: 11)), visualDensity: VisualDensity.compact),
      );
}

class _Bubble extends StatelessWidget {
  final Message? replyMessage;
  final Message message;
  final bool mine;
  final bool showName;
  final bool isGroup;
  final int readCount;
  final double? progress;
  final bool downloaded;
  final ScpApi api;
  final VoidCallback onFileTap;
  final void Function(Offset?) onMenu;
  final String me;
  final String Function(String userId) nameOf;
  final void Function(String? emoji) onReact;

  const _Bubble({
    super.key,
    this.replyMessage,
    required this.message,
    required this.mine,
    required this.showName,
    required this.isGroup,
    required this.readCount,
    required this.progress,
    required this.downloaded,
    required this.api,
    required this.onFileTap,
    required this.onMenu,
    required this.me,
    required this.nameOf,
    required this.onReact,
  });

  @override
  Widget build(BuildContext context) {
    final m = message;
    final cs = Theme.of(context).colorScheme;
    if (m.isSystem) {
      final icon = callRecordIcon(m.type, m.senderId, m.body);
      if (icon != null) {
        final missed = icon == Icons.phone_missed;
        final color = missed ? cs.error : cs.onSurfaceVariant;
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Center(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
              decoration: BoxDecoration(color: missed ? cs.errorContainer.withValues(alpha: 0.5) : cs.surfaceContainerHighest, borderRadius: BorderRadius.circular(999)),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(icon, size: 15, color: color),
                const SizedBox(width: 6),
                Text('${m.body} · ${DateFormat.Hm('th').format(m.createdAt)}', style: TextStyle(fontSize: 12, color: color)),
              ]),
            ),
          ),
        );
      }
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Text(m.body, textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
      );
    }
    final sticker = m.isSticker && !m.recalled;
    final bg = sticker ? Colors.transparent : m.ding && !m.recalled ? cs.tertiaryContainer : (mine ? Brand.pink.withValues(alpha: 0.14) : cs.surfaceContainerHighest);
    Widget content;
    if (m.recalled) {
      content = Text(m.isExpired ? 'ข้อความหมดอายุ' : (mine ? 'คุณดึงข้อความกลับแล้ว' : 'ข้อความถูกดึงกลับ'), style: TextStyle(fontStyle: FontStyle.italic, color: cs.onSurfaceVariant));
    } else if (m.isSticker) {
      content = StickerMessage(m.body);
    } else if (m.file != null) {
      content = _FileContent(message: m, api: api, progress: progress, downloaded: downloaded, onTap: onFileTap);
    } else {
      content = _MessageText(message:m);
    }
    if(!m.recalled && m.replyTo!=null) {
      content=Column(crossAxisAlignment:CrossAxisAlignment.start,mainAxisSize:MainAxisSize.min,children:[
      Container(padding:const EdgeInsets.all(8),margin:const EdgeInsets.only(bottom:6),decoration:BoxDecoration(border:Border(left:BorderSide(color:cs.primary,width:3))),
        child:replyMessage==null?const Text('อ้างอิงข้อความก่อนหน้า',style:TextStyle(fontSize:12)):replyMessage!.recalled?const Text('ข้อความอ้างอิงถูกดึงกลับแล้ว',style:TextStyle(fontSize:12)):Column(crossAxisAlignment:CrossAxisAlignment.start,children:[Text(replyMessage!.senderName,style:const TextStyle(fontSize:11)),
          if(replyMessage!.file!=null)Text(replyMessage!.file!.name,maxLines:2)else _MessageText(message:replyMessage!,quote:true)])),
      content,
      ]);
    }
    if (!m.recalled && (m.ding || m.forwardedFrom.isNotEmpty)) {
      content = Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        if (m.ding) const Text('🔔 ข้อความด่วน · ต้องกดรับทราบ', style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold)),
        if (m.forwardedFrom.isNotEmpty) Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.forward, size: 13, color: cs.onSurfaceVariant),
          const SizedBox(width: 3),
          Text('ส่งต่อจาก ${m.forwardedFrom}', style: TextStyle(fontSize: 11, fontStyle: FontStyle.italic, color: cs.onSurfaceVariant)),
        ]),
        const SizedBox(height: 4), content,
      ]);
    }
    final status = <Widget>[
      Text(DateFormat.Hm('th').format(m.createdAt), style: TextStyle(fontSize: 10, color: cs.onSurfaceVariant)),
      if (mine) ...[
        const SizedBox(width: 4),
        if (m.state == SendState.sending)
          Icon(Icons.schedule, size: 12, color: cs.onSurfaceVariant, key: const Key('state-sending'))
        else if (m.state == SendState.failed)
          const Icon(Icons.error, size: 14, color: Colors.red, key: Key('state-failed'))
        else if (readCount > 0)
          Text(isGroup ? 'อ่าน $readCount' : 'อ่านแล้ว', style: const TextStyle(fontSize: 10, color: Brand.cyan))
        else
          Icon(Icons.check, size: 12, color: cs.onSurfaceVariant, key: const Key('state-sent')),
      ],
      if (!m.recalled) IconButton(
        key: Key('message-menu-${m.id}'), tooltip: 'ตัวเลือกข้อความ',
        icon: const Icon(Icons.more_horiz, size: 18),
        visualDensity: VisualDensity.compact, padding: EdgeInsets.zero,
        constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
        onPressed: () => onMenu(null),
      ),
    ];
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * (MediaQuery.sizeOf(context).width > 840 ? 0.45 : 0.78)),
        child: GestureDetector(
          onLongPressStart: (d) => onMenu(d.globalPosition),
          onSecondaryTapDown: (d) => onMenu(d.globalPosition),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 2),
            child: Column(crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start, children: [
              if (showName) Padding(padding: const EdgeInsets.only(left: 8, top: 6, bottom: 2), child: Text(m.senderName, style: TextStyle(fontSize: 12, color: avatarColor(m.senderId ?? '')))),
              Container(
                padding: sticker ? const EdgeInsets.all(2) : const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: bg,
                  borderRadius: BorderRadius.only(
                    topLeft: const Radius.circular(16),
                    topRight: const Radius.circular(16),
                    bottomLeft: Radius.circular(mine ? 16 : 4),
                    bottomRight: Radius.circular(mine ? 4 : 16),
                  ),
                  border: m.state == SendState.failed ? Border.all(color: Colors.red) : null,
                ),
                child: content,
              ),
              ReactionChips(message: m, me: me, nameOf: nameOf, onReact: onReact),
              Padding(padding: const EdgeInsets.fromLTRB(6, 2, 6, 2), child: Row(mainAxisSize: MainAxisSize.min, children: status)),
              if (m.state == SendState.failed)
                Text('${m.error ?? 'ส่งไม่สำเร็จ'} · เปิดเมนูเพื่อส่งอีกครั้ง', style: const TextStyle(fontSize: 11, color: Colors.red)),
            ]),
          ),
        ),
      ),
    );
  }
}

class _MessageText extends StatelessWidget {
  final Message message;final bool quote;
  const _MessageText({required this.message,this.quote=false});
  @override
  Widget build(BuildContext context){
    Widget text(String s)=>quote?Text(s,maxLines:2,overflow:TextOverflow.ellipsis,style:const TextStyle(fontSize:12)):SelectableText(s,style:const TextStyle(fontSize:15));
    if(message.recalled||message.isExpired)return text('ข้อความหมดอายุหรือถูกดึงกลับ');
    if(!message.body.startsWith('enc:v1:'))return text(message.body);
    final secrets=context.read<AppState>().secrets;
    if(secrets==null)return text('🔒 ต้องนำเข้ากุญแจเพื่ออ่านข้อความ');
    return FutureBuilder<String>(future:secrets.decrypt(message.conversationId,message.body),builder:(_,snap)=>text(snap.data??'🔒 กำลังถอดรหัส...'));
  }
}

class _FileContent extends StatelessWidget {
  final Message message;
  final ScpApi api;
  final double? progress;
  final bool downloaded;
  final VoidCallback onTap;
  const _FileContent({required this.message, required this.api, required this.progress, required this.downloaded, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final f = message.file!;
    final isImage = message.type == 'image' && !message.isPending && f.id.isNotEmpty;
    return InkWell(
      key: Key('file-${f.name}'),
      onTap: onTap,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        if (isImage) _AuthImage(api: api, fileId: f.id),
        Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(isImage ? Icons.image_outlined : Icons.insert_drive_file_outlined, size: 32, color: Brand.cyan),
          const SizedBox(width: 8),
          Flexible(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(f.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w500)),
              Text(
                message.isPending ? 'กำลังอัปโหลด · ${formatBytes(f.size)}' : '${formatBytes(f.size)} · ${downloaded ? 'เปิดไฟล์' : 'แตะเพื่อดาวน์โหลด'}',
                style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.onSurfaceVariant),
              ),
            ]),
          ),
          if (!message.isPending) ...[
            const SizedBox(width: 8),
            Icon(downloaded ? Icons.open_in_new : Icons.download, size: 18),
          ],
        ]),
        if (progress != null) Padding(padding: const EdgeInsets.only(top: 6), child: SizedBox(width: 180, child: LinearProgressIndicator(value: progress))),
      ]),
    );
  }
}

/// Loads an image with the bearer token (files are never public).
class _AuthImage extends StatefulWidget {
  final ScpApi api;
  final String fileId;
  const _AuthImage({required this.api, required this.fileId});
  @override
  State<_AuthImage> createState() => _AuthImageState();
}

final _imageCache = <String, Uint8List>{};

class _AuthImageState extends State<_AuthImage> {
  Uint8List? _bytes;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _bytes = _imageCache[widget.fileId];
    if (_bytes == null) _load();
  }

  Future<void> _load() async {
    try {
      final b = Uint8List.fromList(await widget.api.downloadBytes(widget.fileId));
      if (_imageCache.length > 100) _imageCache.remove(_imageCache.keys.first);
      _imageCache[widget.fileId] = b;
      if (mounted) setState(() => _bytes = b);
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_failed) return const SizedBox.shrink();
    if (_bytes == null) return const SizedBox(width: 200, height: 120, child: Center(child: CircularProgressIndicator(strokeWidth: 2)));
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: GestureDetector(
        onTap: () => showDialog(
          context: context,
          builder: (_) => Dialog(child: InteractiveViewer(child: Image.memory(_bytes!))),
        ),
        child: ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.memory(_bytes!, width: 240, fit: BoxFit.cover, errorBuilder: (_, __, ___) => const SizedBox.shrink())),
      ),
    );
  }
}
