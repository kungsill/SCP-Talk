import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';

import 'theme.dart';

/// Sticker packs and pictures from the server, kept in memory and in the
/// app's cache folder (a sticker id never changes its picture).
class Stickers {
  /// Points at whichever API is signed in at the time (set by AppState).
  static ScpApi Function()? source;
  static ScpApi? get api {
    try {
      return source?.call();
    } catch (_) {
      return null; // not set up yet
    }
  }

  /// The organization whose own stickers to add (set by AppState).
  static String? Function()? orgOf;

  static final Map<String, Future<StickerCatalog?>> _catalogs = {};
  static final Map<String, Future<Uint8List?>> _loading = {};
  static final Map<String, Uint8List> _ready = {};

  /// Built-in packs plus the current organization's own, ahead of them.
  static Future<StickerCatalog?> catalog() {
    final a = api;
    if (a == null) return Future.value(null);
    String? org;
    try {
      org = orgOf?.call();
    } catch (_) {}
    final key = org ?? '';
    return _catalogs[key] ??= () async {
      final results = await Future.wait<Object?>([
        a.stickerCatalog(),
        if (org != null) a.orgStickers(org).catchError((_) => <OrgSticker>[]),
      ]);
      final base = results[0] as StickerCatalog?;
      final mine = results.length > 1 ? results[1] as List<OrgSticker> : const <OrgSticker>[];
      if (base == null && mine.isEmpty) {
        _catalogs.remove(key); // try again next time
        return null;
      }
      return (base ?? const StickerCatalog([])).withOrg(mine);
    }();
  }

  static Uint8List? peek(String ref, {bool thumb = false}) => _ready[_key(ref, thumb)];

  static String _key(String ref, bool thumb) => thumb ? '$ref-t' : ref;

  static Future<Uint8List?> load(String ref, {bool thumb = false}) => _loading.putIfAbsent(_key(ref, thumb), () async {
        final key = _key(ref, thumb);
        final disk = await _disk(key);
        if (disk != null && await disk.exists()) {
          try {
            return _ready[key] = await disk.readAsBytes();
          } catch (_) {}
        }
        final bytes = await api?.stickerBytes(ref, thumb: thumb);
        if (bytes == null) {
          _loading.remove(key);
          return null;
        }
        final b = _ready[key] = Uint8List.fromList(bytes);
        if (disk != null) {
          try {
            await disk.parent.create(recursive: true);
            await disk.writeAsBytes(b);
          } catch (_) {}
        }
        return b;
      });

  static Future<File?> _disk(String key) async {
    if (stickerPath(key.replaceAll(RegExp(r'-t$'), '')) == null) return null;
    try {
      return File('${(await getApplicationCacheDirectory()).path}/stickers/${key.replaceAll('/', '_')}.webp');
    } catch (_) {
      return null;
    }
  }

  static void reset() {
    _catalogs.clear();
    _loading.clear();
    _ready.clear();
  }
}

/// A sticker picture (animated WebP plays on its own).
class StickerImage extends StatelessWidget {
  final String ref;
  final bool thumb;
  final double size;
  const StickerImage(this.ref, {super.key, this.thumb = false, this.size = 132});

  @override
  Widget build(BuildContext context) {
    final ready = Stickers.peek(ref, thumb: thumb);
    Widget show(Uint8List? b) => b == null
        ? Icon(Icons.emoji_emotions_outlined, size: size * 0.5, color: Theme.of(context).colorScheme.outline)
        : Image.memory(b, width: size, height: size, fit: BoxFit.contain, gaplessPlayback: true, errorBuilder: (_, __, ___) => const Text('[สติกเกอร์]'));
    if (ready != null) return SizedBox(width: size, height: size, child: show(ready));
    return SizedBox(
      width: size,
      height: size,
      child: FutureBuilder<Uint8List?>(future: Stickers.load(ref, thumb: thumb), builder: (_, s) => s.connectionState == ConnectionState.done ? show(s.data) : const Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)))),
    );
  }
}

/// A sticker as sent in chat, with its caption for captioned packs.
class StickerMessage extends StatelessWidget {
  final String ref;
  const StickerMessage(this.ref, {super.key});
  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return FutureBuilder<StickerCatalog?>(
      future: Stickers.catalog(),
      builder: (_, snap) {
        final info = snap.data?.find(ref);
        return Semantics(
          label: 'สติกเกอร์ ${info?.label ?? ''}',
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            StickerImage(ref),
            if (info?.caption != null)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
                decoration: BoxDecoration(color: cs.surface, borderRadius: BorderRadius.circular(999), border: Border.all(color: cs.outlineVariant)),
                child: Text(info!.caption!, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
              ),
          ]),
        );
      },
    );
  }
}

/// What was picked in the sticker sheet: a sticker, a GIPHY GIF, or a GIF file from the phone.
class StickerChoice {
  final String? sticker;
  final String? gifId;
  final String? devicePath;
  const StickerChoice({this.sticker, this.gifId, this.devicePath});
}

/// Bottom sheet of sticker packs, plus GIF search when the server has it.
Future<StickerChoice?> pickSticker(BuildContext context, {bool gifSearch = false, Future<String?> Function()? pickDeviceGif}) => showModalBottomSheet<StickerChoice>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (ctx) => FutureBuilder<StickerCatalog?>(
        future: Stickers.catalog(),
        builder: (ctx, snap) {
          final packs = snap.data?.packs ?? const <StickerPack>[];
          if (snap.connectionState != ConnectionState.done) return const SizedBox(height: 240, child: Center(child: CircularProgressIndicator()));
          final cs = Theme.of(ctx).colorScheme;
          final tabs = packs.length + (gifSearch ? 1 : 0);
          final deviceButton = pickDeviceGif == null
              ? null
              : TextButton.icon(
                  key: const Key('device-gif'),
                  onPressed: () async {
                    final path = await pickDeviceGif();
                    if (path != null && ctx.mounted) Navigator.pop(ctx, StickerChoice(devicePath: path));
                  },
                  icon: const Icon(Icons.add_photo_alternate_outlined, size: 18),
                  label: const Text('GIF จากเครื่อง'),
                );
          if (tabs == 0) {
            return SizedBox(height: 180, child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [const Text('ยังไม่มีสติกเกอร์ในเซิร์ฟเวอร์นี้'), ?deviceButton]));
          }
          Widget foot(String credit) => Padding(
                padding: const EdgeInsets.fromLTRB(4, 0, 12, 4),
                child: Row(children: [
                  ?deviceButton,
                  Expanded(child: Text(credit, textAlign: TextAlign.end, style: TextStyle(fontSize: 10, color: cs.onSurfaceVariant))),
                ]),
              );
          return DefaultTabController(
            length: tabs,
            child: SizedBox(
              height: MediaQuery.sizeOf(ctx).height * 0.6,
              child: Column(children: [
                TabBar(isScrollable: true, tabAlignment: TabAlignment.start, tabs: [
                  for (final p in packs)
                    Tab(child: Row(mainAxisSize: MainAxisSize.min, children: [if (p.stickers.isNotEmpty) StickerImage(p.stickers.first.ref, thumb: true, size: 22), const SizedBox(width: 6), Text(p.name)])),
                  if (gifSearch) const Tab(key: Key('gif-tab'), child: Text('GIF', style: TextStyle(fontWeight: FontWeight.w800))),
                ]),
                Expanded(
                  child: TabBarView(children: [
                    for (final p in packs)
                      Column(children: [
                        Expanded(
                          child: GridView.extent(maxCrossAxisExtent: 96, padding: const EdgeInsets.all(8), children: [
                            for (final s in p.stickers)
                              InkWell(
                                key: Key('sticker-${s.ref}'),
                                borderRadius: BorderRadius.circular(12),
                                onTap: () => Navigator.pop(ctx, StickerChoice(sticker: s.ref)),
                                child: Tooltip(
                                  message: s.label.isEmpty ? p.name : s.label,
                                  child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                                    StickerImage(s.ref, thumb: true, size: 64),
                                    if (s.caption != null) Text(s.caption!, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11)),
                                  ]),
                                ),
                              ),
                          ]),
                        ),
                        foot(p.credit),
                      ]),
                    if (gifSearch)
                      Column(children: [
                        Expanded(child: GifSearch(onPick: (id) => Navigator.pop(ctx, StickerChoice(gifId: id)))),
                        foot('Powered by GIPHY'),
                      ]),
                  ]),
                ),
              ]),
            ),
          );
        },
      ),
    );

/// GIF previews, relayed by our server (devices never contact GIPHY).
class GifPreviews {
  static final Map<String, Future<Uint8List?>> _loading = {};
  static Future<Uint8List?> load(String id) => _loading.putIfAbsent(id, () async {
        final b = await Stickers.api?.gifPreviewBytes(id);
        if (b == null) {
          _loading.remove(id);
          return null;
        }
        return Uint8List.fromList(b);
      });
}

/// Search box and results grid for GIPHY (what is trending until you type).
class GifSearch extends StatefulWidget {
  final void Function(String gifId) onPick;
  const GifSearch({super.key, required this.onPick});
  @override
  State<GifSearch> createState() => _GifSearchState();
}

class _GifSearchState extends State<GifSearch> {
  final _q = TextEditingController();
  Timer? _debounce;
  List<GifResult> _gifs = [];
  int? _next;
  String? _error;
  bool _loading = true;
  int _gen = 0;

  @override
  void initState() {
    super.initState();
    _search();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _q.dispose();
    super.dispose();
  }

  Future<void> _search({bool more = false}) async {
    final api = Stickers.api;
    if (api == null) return;
    final gen = more ? _gen : ++_gen;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await api.searchGifs(_q.text.trim(), offset: more ? (_next ?? 0) : 0);
      if (!mounted || gen != _gen) return;
      setState(() {
        _gifs = more ? [..._gifs, ...page.gifs.where((g) => !_gifs.any((x) => x.id == g.id))] : page.gifs;
        _next = page.next;
      });
    } catch (e) {
      if (mounted && gen == _gen) setState(() => _error = e is ApiException ? e.message : 'ค้นหา GIF ไม่สำเร็จ');
    } finally {
      if (mounted && gen == _gen) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
        child: TextField(
          key: const Key('gif-search'),
          controller: _q,
          decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'ค้นหา GIF เช่น ขอบคุณ, cat, happy', isDense: true, border: OutlineInputBorder(borderRadius: BorderRadius.all(Radius.circular(12)))),
          onChanged: (_) {
            _debounce?.cancel();
            _debounce = Timer(const Duration(milliseconds: 450), _search);
          },
        ),
      ),
      if (_error != null) Padding(padding: const EdgeInsets.all(8), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
      if (_loading && _gifs.isEmpty) const LinearProgressIndicator(),
      Expanded(
        child: _gifs.isEmpty && !_loading && _error == null
            ? const Center(child: Text('ไม่พบ GIF'))
            : NotificationListener<ScrollNotification>(
                onNotification: (n) {
                  if (n.metrics.extentAfter < 300 && _next != null && !_loading) _search(more: true);
                  return false;
                },
                child: GridView.extent(
                  maxCrossAxisExtent: 160,
                  padding: const EdgeInsets.all(8),
                  mainAxisSpacing: 4,
                  crossAxisSpacing: 4,
                  children: [
                    for (final g in _gifs)
                      InkWell(
                        key: Key('gif-${g.id}'),
                        onTap: () => widget.onPick(g.id),
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(8),
                          child: FutureBuilder<Uint8List?>(
                            future: GifPreviews.load(g.id),
                            builder: (_, s) => s.data == null
                                ? ColoredBox(color: Theme.of(context).colorScheme.surfaceContainerHighest)
                                : Image.memory(s.data!, fit: BoxFit.cover, gaplessPlayback: true, semanticLabel: g.title),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
      ),
    ]);
  }
}

/// The reaction row shown at the top of the message menu.
class ReactionPickerItem extends PopupMenuEntry<String> {
  final String? current;
  const ReactionPickerItem({super.key, this.current});
  @override
  double get height => 52;
  @override
  bool represents(String? value) => false;
  @override
  State<ReactionPickerItem> createState() => _ReactionPickerItemState();
}

class _ReactionPickerItemState extends State<ReactionPickerItem> {
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          for (final e in quickReactions)
            InkResponse(
              key: Key('react-$e'),
              radius: 22,
              onTap: () => Navigator.pop(context, e == widget.current ? 'react:' : 'react:$e'),
              child: Container(
                padding: const EdgeInsets.all(6),
                decoration: e == widget.current ? BoxDecoration(color: Brand.pink.withValues(alpha: 0.18), shape: BoxShape.circle) : null,
                child: Text(e, style: const TextStyle(fontSize: 22)),
              ),
            ),
        ]),
      );
}

/// Reaction counts under a bubble; tapping one adds or removes mine.
class ReactionChips extends StatelessWidget {
  final Message message;
  final String me;
  final String Function(String userId) nameOf;
  final void Function(String? emoji) onReact;
  const ReactionChips({super.key, required this.message, required this.me, required this.nameOf, required this.onReact});

  @override
  Widget build(BuildContext context) {
    if (message.reactions.isEmpty || message.recalled) return const SizedBox.shrink();
    final cs = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6),
      child: Wrap(spacing: 4, runSpacing: 4, children: [
        for (final r in message.reactions)
          Tooltip(
            message: r.userIds.map((u) => u == me ? 'คุณ' : nameOf(u)).join(', '),
            child: InkWell(
              key: Key('reaction-${message.id}-${r.emoji}'),
              borderRadius: BorderRadius.circular(999),
              onTap: () => onReact(r.userIds.contains(me) ? null : r.emoji),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(
                  color: r.userIds.contains(me) ? Brand.pink.withValues(alpha: 0.14) : cs.surface,
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: r.userIds.contains(me) ? Brand.pink : cs.outlineVariant),
                ),
                child: Text(r.userIds.length > 1 ? '${r.emoji} ${r.userIds.length}' : r.emoji, style: const TextStyle(fontSize: 13)),
              ),
            ),
          ),
      ]),
    );
  }
}

/// Who to send to: chats (by id) and people without a chat yet (by user id).
class SendTargets {
  final List<String> conversations;
  final List<String> people;
  const SendTargets(this.conversations, this.people);
  int get length => conversations.length + people.length;
}

/// Search chats and colleagues, pick up to 20, and confirm.
Future<SendTargets?> pickSendTargets(BuildContext context, {required String title, required String what, String action = 'ส่ง', required List<Conversation> conversations, required List<Member> people, required String me}) {
  final chatted = {for (final c in conversations) if (!c.isGroup && c.peerId != null) c.peerId!};
  final dept = {for (final p in people) p.userId: p.departmentName ?? ''};
  final convs = conversations.where((c) => !c.secret).toList()..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
  final persons = people.where((p) => p.userId != me && !chatted.contains(p.userId)).toList()..sort((a, b) => a.displayName.compareTo(b.displayName));
  final pickedConvs = <String>{};
  final pickedPeople = <String>{};
  var q = '';
  return showModalBottomSheet<SendTargets>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => StatefulBuilder(builder: (ctx, update) {
      bool hit(String name, String sub) => q.isEmpty || name.toLowerCase().contains(q) || sub.toLowerCase().contains(q);
      final count = pickedConvs.length + pickedPeople.length;
      final rows = <Widget>[
        for (final c in convs)
          if (hit(c.name, c.isGroup ? '' : dept[c.peerId] ?? ''))
            CheckboxListTile(
              key: Key('target-conv-${c.id}'),
              value: pickedConvs.contains(c.id),
              secondary: Avatar(name: c.name, seed: c.peerId ?? c.id, group: c.isGroup, size: 36, photo: c.peerAvatarFileId),
              title: Text(c.name, maxLines: 1, overflow: TextOverflow.ellipsis),
              subtitle: Text(c.isGroup ? 'กลุ่ม ${c.memberCount} คน' : (dept[c.peerId] ?? '')),
              onChanged: (v) => update(() => v == true && count < 20 ? pickedConvs.add(c.id) : pickedConvs.remove(c.id)),
            ),
        for (final p in persons)
          if (hit(p.displayName, p.departmentName ?? ''))
            CheckboxListTile(
              key: Key('target-person-${p.userId}'),
              value: pickedPeople.contains(p.userId),
              secondary: Avatar(name: p.displayName, seed: p.userId, size: 36, photo: p.avatarFileId),
              title: Text(p.displayName, maxLines: 1, overflow: TextOverflow.ellipsis),
              subtitle: Text(p.departmentName ?? ''),
              onChanged: (v) => update(() => v == true && count < 20 ? pickedPeople.add(p.userId) : pickedPeople.remove(p.userId)),
            ),
      ];
      return SizedBox(
        height: MediaQuery.sizeOf(ctx).height * 0.8,
        child: Column(children: [
          ListTile(title: Text(title, style: const TextStyle(fontWeight: FontWeight.bold)), subtitle: Text(what, maxLines: 2, overflow: TextOverflow.ellipsis)),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: TextField(
              key: const Key('target-search'),
              decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'ค้นหาแชต ชื่อคน หรือหน่วยงาน', border: OutlineInputBorder(borderRadius: BorderRadius.all(Radius.circular(12)))),
              onChanged: (v) => update(() => q = v.trim().toLowerCase()),
            ),
          ),
          Expanded(child: rows.isEmpty ? const Center(child: Text('ไม่พบ')) : ListView(children: rows)),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
              child: Row(children: [
                Expanded(child: Text(count == 0 ? 'เลือกได้สูงสุด 20' : 'เลือกแล้ว $count', style: TextStyle(color: Theme.of(ctx).colorScheme.onSurfaceVariant))),
                FilledButton.icon(
                  key: const Key('target-send'),
                  onPressed: count == 0 ? null : () => Navigator.pop(ctx, SendTargets(pickedConvs.toList(), pickedPeople.toList())),
                  icon: const Icon(Icons.forward),
                  label: Text('$action ($count)'),
                ),
              ]),
            ),
          ),
        ]),
      );
    }),
  );
}
