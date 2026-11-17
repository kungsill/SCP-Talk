import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../state/app_state.dart';
import 'member_picker.dart';
import 'theme.dart';
import 'calendar_page.dart';

String meetingTime(Meeting m) {
  final d = DateFormat('EEE d MMM y', 'th');
  final t = DateFormat.Hm('th');
  return '${d.format(m.startAt)} · ${t.format(m.startAt)}–${t.format(m.endAt)}';
}

String responseLabel(String r) => switch (r) { 'accepted' => 'ตอบรับ', 'declined' => 'ปฏิเสธ', 'tentative' => 'อาจเข้าร่วม', _ => 'รอตอบกลับ' };

class MeetingsPage extends StatefulWidget {
  const MeetingsPage({super.key});
  @override
  State<MeetingsPage> createState() => _MeetingsPageState();
}

class _MeetingsPageState extends State<MeetingsPage> {
  List<Meeting>? _items;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final items = await context.read<AppState>().api.meetings(from: DateTime.now().subtract(const Duration(days: 1)), to: DateTime.now().add(const Duration(days: 120)));
      if (mounted) setState(() => (_items = items, _error = null));
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = _items;
    return Scaffold(
      appBar: AppBar(title: const Text('การประชุม'), actions: [IconButton(tooltip: 'ปฏิทิน', onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const CalendarPage())), icon: const Icon(Icons.calendar_month)), IconButton(onPressed: _load, icon: const Icon(Icons.refresh))]),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('new-meeting'),
        onPressed: () async {
          final created = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => const MeetingEditPage()));
          if (created == true) _load();
        },
        icon: const Icon(Icons.add),
        label: const Text('นัดประชุม'),
      ),
      body: _error != null
          ? Center(child: Text(_error!))
          : items == null
              ? const Center(child: CircularProgressIndicator())
              : RefreshIndicator(
                  onRefresh: _load,
                  child: items.isEmpty
                      ? ListView(children: const [SizedBox(height: 120), Center(child: Text('ไม่มีการประชุมที่กำลังจะมาถึง'))])
                      : ListView.builder(
                          padding: const EdgeInsets.only(bottom: 80),
                          itemCount: items.length,
                          itemBuilder: (_, i) {
                            final m = items[i];
                            final now = DateTime.now();
                            final live = !m.cancelled && m.startAt.isBefore(now) && m.endAt.isAfter(now);
                            return Card(
                              margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                              child: ListTile(
                                leading: CircleAvatar(
                                  backgroundColor: m.cancelled ? Colors.grey : (live ? Brand.green : Brand.cyan),
                                  child: Text(DateFormat.d().format(m.startAt), style: const TextStyle(color: Colors.white)),
                                ),
                                title: Text(m.title, style: TextStyle(decoration: m.cancelled ? TextDecoration.lineThrough : null)),
                                subtitle: Text('${meetingTime(m)}\n${m.cancelled ? 'ยกเลิกแล้ว' : (live ? 'กำลังประชุม' : responseLabel(m.myResponse))}${m.location.isNotEmpty ? ' · ${m.location}' : ''}'),
                                isThreeLine: true,
                                onTap: () async {
                                  await MeetingDetailPage.open(context, m.id);
                                  _load();
                                },
                              ),
                            );
                          },
                        ),
                ),
    );
  }
}

class MeetingDetailPage extends StatefulWidget {
  final String id;
  const MeetingDetailPage({super.key, required this.id});

  static Future<void> open(BuildContext context, String id) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => MeetingDetailPage(id: id)));

  @override
  State<MeetingDetailPage> createState() => _MeetingDetailPageState();
}

class _MeetingDetailPageState extends State<MeetingDetailPage> {
  Meeting? _m;
  bool _webMeeting = false; // server has the web meeting room (LiveKit) configured
  bool _opening = false;

  @override
  void initState() {
    super.initState();
    _load();
    context.read<AppState>().api.serverInfo().then((i) {
      if (mounted) setState(() => _webMeeting = i['meetingConfigured'] == true);
    }).catchError((_) {});
  }

  /// Phase 1 connector: the meeting room runs on the website; the app hands
  /// the signed-in session over with a one-time code instead of a second login.
  Future<void> _openWebRoom(Meeting m) async {
    setState(() => _opening = true);
    try {
      final uri = await context.read<AppState>().api.webHandoff('/meet/${m.id}');
      if (!['https', 'http'].contains(uri.scheme)) throw 'ลิงก์ห้องประชุมไม่ถูกต้อง';
      if (!await launchUrl(uri, mode: LaunchMode.externalApplication) && mounted) showError(context, 'เปิดเบราว์เซอร์ไม่สำเร็จ');
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _opening = false);
    }
  }

  Future<void> _load() async {
    try {
      final m = await context.read<AppState>().api.meeting(widget.id);
      if (mounted) setState(() => _m = m);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _act(Future<Meeting> Function() fn) async {
    try {
      final m = await fn();
      if (mounted) setState(() => _m = m);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.read<AppState>();
    final m = _m;
    if (m == null) return Scaffold(appBar: AppBar(), body: const Center(child: CircularProgressIndicator()));
    final organizer = m.organizerId == st.me?.id;
    return Scaffold(
      appBar: AppBar(title: const Text('รายละเอียดการประชุม'), actions: [
        if (organizer && !m.cancelled)
          IconButton(
            tooltip: 'แก้ไข',
            icon: const Icon(Icons.edit),
            onPressed: () async {
              final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => MeetingEditPage(existing: m)));
              if (ok == true) _load();
            },
          ),
      ]),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Text(m.title, style: Theme.of(context).textTheme.headlineSmall),
        if (m.cancelled) const Padding(padding: EdgeInsets.only(top: 4), child: Text('การประชุมนี้ถูกยกเลิกแล้ว', style: TextStyle(color: Colors.red))),
        const SizedBox(height: 12),
        ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.schedule), title: Text(meetingTime(m))),
        if (m.location.isNotEmpty) ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.place_outlined), title: Text(m.location)),
        if (_webMeeting && !m.cancelled && DateTime.now().isBefore(m.endAt.add(const Duration(minutes: 30))))
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: FilledButton.icon(
              onPressed: _opening ? null : () => _openWebRoom(m),
              icon: const Icon(Icons.open_in_browser),
              label: Text(_opening ? 'กำลังเปิด…' : 'เข้าประชุมผ่านเว็บ'),
            ),
          ),
        if (organizer && !m.cancelled && m.onlineUrl.isEmpty && !_webMeeting) OutlinedButton.icon(
          onPressed: () async {
            try { await st.api.createVideo(m.id); await _load(); }
            catch(e) { if (context.mounted) showError(context,e); }
          }, icon: const Icon(Icons.video_call), label: const Text('สร้างห้องประชุมเสียง/วิดีโอ')),
        if (m.onlineUrl.isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.videocam_outlined),
            title: Text(m.onlineUrl, style: const TextStyle(color: Brand.cyan, decoration: TextDecoration.underline)),
            subtitle: const Text('เข้าร่วมประชุมเสียง/วิดีโอ'),
            onTap: m.cancelled ? null : () async {
              final uri=Uri.tryParse(m.onlineUrl);
              if(uri==null || !['https','http'].contains(uri.scheme)) { showError(context,'ลิงก์ประชุมไม่ถูกต้อง'); return; }
              if(!await launchUrl(uri, mode: LaunchMode.externalApplication) && context.mounted) showError(context,'เปิดห้องประชุมไม่สำเร็จ');
            },
          ),
        ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.person_outline), title: Text('ผู้จัด: ${m.organizerName}')),
        if (m.description.isNotEmpty) Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(m.description)),
        if (!organizer && !m.cancelled) ...[
          const SizedBox(height: 8),
          SegmentedButton<String>(
            segments: const [
              ButtonSegment(value: 'accepted', label: Text('เข้าร่วม'), icon: Icon(Icons.check)),
              ButtonSegment(value: 'tentative', label: Text('ไม่แน่ใจ'), icon: Icon(Icons.help_outline)),
              ButtonSegment(value: 'declined', label: Text('ไม่เข้าร่วม'), icon: Icon(Icons.close)),
            ],
            emptySelectionAllowed: true,
            selected: {if (m.myResponse != 'pending') m.myResponse},
            onSelectionChanged: (v) => v.isEmpty ? null : _act(() => st.api.respondMeeting(m.id, v.first)),
          ),
        ],
        const Divider(height: 32),
        Text('ผู้เข้าร่วม (${m.participants.length})', style: Theme.of(context).textTheme.titleSmall),
        for (final p in m.participants)
          ListTile(
            leading: Avatar(name: p.displayName, seed: p.userId, size: 32, photo: p.avatarFileId),
            title: Text(p.displayName),
            trailing: Text(responseLabel(p.response),
                style: TextStyle(color: switch (p.response) { 'accepted' => Brand.green, 'declined' => Colors.red, _ => Theme.of(context).colorScheme.onSurfaceVariant })),
          ),
        if (organizer && !m.cancelled) ...[
          const SizedBox(height: 16),
          OutlinedButton.icon(
            style: OutlinedButton.styleFrom(foregroundColor: Colors.red),
            onPressed: () => _act(() => st.api.cancelMeeting(m.id)),
            icon: const Icon(Icons.event_busy),
            label: const Text('ยกเลิกการประชุม'),
          ),
        ],
      ]),
    );
  }
}

class MeetingEditPage extends StatefulWidget {
  final Meeting? existing;
  const MeetingEditPage({super.key, this.existing});
  @override
  State<MeetingEditPage> createState() => _MeetingEditPageState();
}

class _MeetingEditPageState extends State<MeetingEditPage> {
  late final _title = TextEditingController(text: widget.existing?.title);
  late final _location = TextEditingController(text: widget.existing?.location);
  late final _url = TextEditingController(text: widget.existing?.onlineUrl);
  late final _desc = TextEditingController(text: widget.existing?.description);
  late DateTime _start = widget.existing?.startAt ?? _roundUp(DateTime.now().add(const Duration(hours: 1)));
  late Duration _duration = widget.existing == null ? const Duration(hours: 1) : widget.existing!.endAt.difference(widget.existing!.startAt);
  late Set<String> _participants = widget.existing?.participants.map((p) => p.userId).where((id) => id != widget.existing!.organizerId).toSet() ?? {};
  bool _busy = false;

  static DateTime _roundUp(DateTime d) => DateTime(d.year, d.month, d.day, d.hour, d.minute < 30 ? 30 : 0).add(Duration(hours: d.minute < 30 ? 0 : 1));

  Future<void> _pickDate() async {
    final d = await showDatePicker(context: context, initialDate: _start, firstDate: DateTime.now().subtract(const Duration(days: 1)), lastDate: DateTime.now().add(const Duration(days: 365)));
    if (d != null) setState(() => _start = DateTime(d.year, d.month, d.day, _start.hour, _start.minute));
  }

  Future<void> _pickTime() async {
    final t = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(_start));
    if (t != null) setState(() => _start = DateTime(_start.year, _start.month, _start.day, t.hour, t.minute));
  }

  Future<void> _save() async {
    final st = context.read<AppState>();
    if (_title.text.trim().isEmpty) {
      showError(context, 'กรุณาระบุหัวข้อ');
      return;
    }
    setState(() => _busy = true);
    try {
      if (widget.existing == null) {
        await st.api.createMeeting(
          orgId: st.org!.id,
          title: _title.text.trim(),
          start: _start,
          end: _start.add(_duration),
          location: _location.text.trim(),
          onlineUrl: _url.text.trim(),
          description: _desc.text.trim(),
          participantIds: _participants.toList(),
        );
      } else {
        await st.api.updateMeeting(widget.existing!.id, {
          'title': _title.text.trim(),
          'location': _location.text.trim(),
          'onlineUrl': _url.text.trim(),
          'description': _desc.text.trim(),
          'startAt': _start.millisecondsSinceEpoch,
          'endAt': _start.add(_duration).millisecondsSinceEpoch,
          'participantIds': _participants.toList(),
        });
      }
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final st = context.watch<AppState>();
    final names = _participants.map((id) => st.memberById(id)?.displayName ?? '?').join(', ');
    return Scaffold(
      appBar: AppBar(title: Text(widget.existing == null ? 'นัดประชุม' : 'แก้ไขการประชุม'), actions: [
        TextButton(key: const Key('save-meeting'), onPressed: _busy ? null : _save, child: const Text('บันทึก')),
      ]),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        TextField(key: const Key('meeting-title'), controller: _title, decoration: const InputDecoration(labelText: 'หัวข้อ')),
        const SizedBox(height: 12),
        Row(children: [
          Expanded(child: OutlinedButton.icon(onPressed: _pickDate, icon: const Icon(Icons.calendar_today), label: Text(DateFormat('EEE d MMM y', 'th').format(_start)))),
          const SizedBox(width: 8),
          Expanded(child: OutlinedButton.icon(onPressed: _pickTime, icon: const Icon(Icons.access_time), label: Text(DateFormat.Hm('th').format(_start)))),
        ]),
        const SizedBox(height: 12),
        DropdownButtonFormField<int>(
          value: _duration.inMinutes,
          decoration: const InputDecoration(labelText: 'ระยะเวลา'),
          items: {15, 30, 45, 60, 90, 120, 180, 240, _duration.inMinutes}.map((m) => DropdownMenuItem(value: m, child: Text(m < 60 ? '$m นาที' : '${m ~/ 60} ชม. ${m % 60 == 0 ? '' : '${m % 60} นาที'}'))).toList(),
          onChanged: (v) => setState(() => _duration = Duration(minutes: v ?? 60)),
        ),
        const SizedBox(height: 12),
        TextField(controller: _location, decoration: const InputDecoration(labelText: 'สถานที่', prefixIcon: Icon(Icons.place_outlined))),
        const SizedBox(height: 12),
        TextField(controller: _url, keyboardType: TextInputType.url, decoration: const InputDecoration(labelText: 'ลิงก์ประชุมออนไลน์ (ถ้ามี)', prefixIcon: Icon(Icons.videocam_outlined))),
        const SizedBox(height: 12),
        TextField(controller: _desc, minLines: 2, maxLines: 6, decoration: const InputDecoration(labelText: 'รายละเอียด / วาระ')),
        const SizedBox(height: 12),
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.group_add_outlined),
          title: Text('ผู้เข้าร่วม (${_participants.length})'),
          subtitle: Text(names.isEmpty ? 'แตะเพื่อเลือก' : names, maxLines: 2, overflow: TextOverflow.ellipsis),
          onTap: () async {
            final picked = await MemberPickerPage.pick(context, title: 'เลือกผู้เข้าร่วม', initial: _participants);
            if (picked != null) setState(() => _participants = picked);
          },
        ),
        const SizedBox(height: 8),
        Text('ระบบจะส่งการแจ้งเตือนให้ผู้เข้าร่วม และเตือนอีกครั้งก่อนเริ่มประชุม', style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
      ]),
    );
  }
}
