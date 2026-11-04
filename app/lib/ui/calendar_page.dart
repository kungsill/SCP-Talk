import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import '../state/app_state.dart';
import 'meetings_page.dart';
import 'theme.dart';

class CalendarPage extends StatefulWidget {
  const CalendarPage({super.key});
  @override
  State<CalendarPage> createState() => _CalendarPageState();
}

class _CalendarPageState extends State<CalendarPage> {
  DateTime _day = DateUtils.dateOnly(DateTime.now());
  List<CalendarEvent> _events = [];
  List<Meeting> _meetings = [];
  bool _busy = false;
  String? _error;
  int _request = 0;
  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final request = ++_request;
    final api = context.read<AppState>().api;
    final from = DateTime(_day.year, _day.month),
        to = DateTime(_day.year, _day.month + 1);
    setState(() => _busy = true);
    try {
      final events = await api.calendarEvents(from, to);
      final meetings = await api.meetings(from: from, to: to);
      if (mounted && request == _request) {
        setState(() {
          _events = events;
          _meetings = meetings;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted && request == _request) setState(() => _error = '$e');
    } finally {
      if (mounted && request == _request) setState(() => _busy = false);
    }
  }

  Future<void> _edit([CalendarEvent? e]) async {
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => CalendarEditPage(day: _day, event: e),
      ),
    );
    if (saved == true && mounted) _load();
  }

  @override
  Widget build(BuildContext context) {
    final end = DateTime(_day.year, _day.month, _day.day + 1);
    final events = _events
        .where((e) => e.start.isBefore(end) && e.end.isAfter(_day))
        .toList();
    final meetings = _meetings
        .where((e) => e.startAt.isBefore(end) && e.endAt.isAfter(_day))
        .toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('ปฏิทิน'),
        actions: [
          IconButton(
            tooltip: 'วันนี้',
            onPressed: () {
              setState(() => _day = DateUtils.dateOnly(DateTime.now()));
              _load();
            },
            icon: const Icon(Icons.today),
          ),
          IconButton(onPressed: _load, icon: const Icon(Icons.refresh)),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('calendar-add'),
        onPressed: () => _edit(),
        icon: const Icon(Icons.add),
        label: const Text('เพิ่มกิจกรรม'),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(12, 0, 12, 90),
        children: [
          CalendarDatePicker(
            key: ValueKey('${_day.year}-${_day.month}'),
            initialDate: _day,
            firstDate: DateTime(2020),
            lastDate: DateTime(2100),
            onDateChanged: (d) => setState(() => _day = DateUtils.dateOnly(d)),
            onDisplayedMonthChanged: (d) {
              setState(() => _day = DateUtils.dateOnly(d));
              _load();
            },
          ),
          if (_busy) const LinearProgressIndicator(),
          if (_error != null)
            Text(_error!, style: const TextStyle(color: Colors.red)),
          Text(
            DateFormat('EEEE d MMMM y', 'th').format(_day),
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const Text('กิจกรรมส่วนตัวและการประชุมที่ได้รับเชิญ'),
          if (!_busy && events.isEmpty && meetings.isEmpty)
            const Padding(
              padding: EdgeInsets.all(24),
              child: Text('ไม่มีกิจกรรมในวันนี้'),
            ),
          for (final e in events)
            Card(
              child: ListTile(
                leading: const Icon(Icons.event_note),
                title: Text(e.title),
                subtitle: Text(
                  '${DateFormat('d/M HH:mm').format(e.start)} – ${DateFormat('d/M HH:mm').format(e.end)}\n${e.location}',
                ),
                isThreeLine: true,
                onTap: () => _edit(e),
              ),
            ),
          for (final m in meetings)
            Card(
              child: ListTile(
                leading: const Icon(Icons.groups),
                title: Text(m.title),
                subtitle: Text(
                  '${meetingTime(m)}${m.cancelled ? ' · ยกเลิกแล้ว' : ''}',
                ),
                onTap: () => MeetingDetailPage.open(context, m.id),
              ),
            ),
        ],
      ),
    );
  }
}

class CalendarEditPage extends StatefulWidget {
  final DateTime day;
  final CalendarEvent? event;
  const CalendarEditPage({super.key, required this.day, this.event});
  @override
  State<CalendarEditPage> createState() => _CalendarEditPageState();
}

class _CalendarEditPageState extends State<CalendarEditPage> {
  late final _title = TextEditingController(text: widget.event?.title),
      _desc = TextEditingController(text: widget.event?.description),
      _place = TextEditingController(text: widget.event?.location);
  late DateTime _start =
      widget.event?.start ?? widget.day.add(const Duration(hours: 9));
  late DateTime _end =
      widget.event?.end ?? _start.add(const Duration(hours: 1));
  bool _busy = false;
  @override
  void dispose() {
    _title.dispose();
    _desc.dispose();
    _place.dispose();
    super.dispose();
  }

  Future<void> _pick(bool start) async {
    final initial = start ? _start : _end;
    final date = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: DateTime(2020),
      lastDate: DateTime(2100),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(initial),
    );
    if (time == null || !mounted) return;
    final value = DateTime(
      date.year,
      date.month,
      date.day,
      time.hour,
      time.minute,
    );
    setState(() {
      if (start) {
        final duration = _end.difference(_start);
        _start = value;
        _end = value.add(duration);
      } else {
        _end = value;
      }
    });
  }

  Future<void> _save() async {
    if (_title.text.trim().isEmpty || !_end.isAfter(_start)) {
      showError(context, 'กรุณาระบุชื่อและเวลาสิ้นสุดหลังเวลาเริ่ม');
      return;
    }
    setState(() => _busy = true);
    try {
      await context.read<AppState>().api.saveCalendar(
        CalendarEvent(
          id: widget.event?.id ?? '',
          title: _title.text.trim(),
          description: _desc.text,
          location: _place.text,
          start: _start,
          end: _end,
        ),
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        content: const Text('ลบกิจกรรมนี้?'),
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
    if (ok != true || !mounted) return;
    setState(() => _busy = true);
    try {
      await context.read<AppState>().api.deleteCalendar(widget.event!.id);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.event == null ? 'เพิ่มกิจกรรม' : 'แก้ไขกิจกรรม'),
    ),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        TextField(
          key: const Key('calendar-title'),
          controller: _title,
          maxLength: 200,
          decoration: const InputDecoration(labelText: 'ชื่อกิจกรรม'),
        ),
        ListTile(
          title: const Text('เริ่ม'),
          subtitle: Text(DateFormat('d MMM y HH:mm', 'th').format(_start)),
          onTap: () => _pick(true),
        ),
        ListTile(
          title: const Text('สิ้นสุด'),
          subtitle: Text(DateFormat('d MMM y HH:mm', 'th').format(_end)),
          onTap: () => _pick(false),
        ),
        TextField(
          controller: _place,
          maxLength: 500,
          decoration: const InputDecoration(labelText: 'สถานที่'),
        ),
        TextField(
          controller: _desc,
          maxLines: 4,
          maxLength: 5000,
          decoration: const InputDecoration(labelText: 'รายละเอียด'),
        ),
        FilledButton(
          key: const Key('calendar-save'),
          onPressed: _busy ? null : _save,
          child: const Text('บันทึก'),
        ),
        if (widget.event != null)
          TextButton(
            onPressed: _busy ? null : _delete,
            child: const Text('ลบกิจกรรม', style: TextStyle(color: Colors.red)),
          ),
      ],
    ),
  );
}
