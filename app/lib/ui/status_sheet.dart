import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';
import 'theme.dart';

/// Colour of a quiet status: red for "do not disturb", orange for "in a meeting", green when available.
Color quietColor(String mode) => switch (mode) {
      'dnd' => const Color(0xFFD64545),
      'meeting' => const Color(0xFFD98A1A),
      _ => const Color(0xFF22A565),
    };

/// "สถานะของฉัน" on the Me page: available, "do not disturb" or "in a meeting".
class MyStatusTile extends StatelessWidget {
  const MyStatusTile({super.key});

  @override
  Widget build(BuildContext context) {
    final engine = context.watch<AppState>().engine;
    final s = engine?.myStatus ?? MyStatus.available;
    final now = DateTime.now();
    final mode = s.quietAt(now) ? s.mode : '';
    return ListTile(
      key: const Key('my-status'),
      leading: Icon(Icons.circle, size: 14, color: quietColor(mode)),
      title: const Text('สถานะของฉัน'),
      subtitle: Text(mode.isEmpty ? 'ว่าง · แจ้งเตือนตามปกติ' : '${s.textAt(now)} · ไม่มีการแจ้งเตือน'),
      trailing: const Icon(Icons.chevron_right),
      onTap: engine == null ? null : () => showStatusSheet(context),
    );
  }
}

/// Bottom sheet to set my status; the same choices as the website.
Future<void> showStatusSheet(BuildContext context) => showModalBottomSheet(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (_) => const _StatusSheet(),
    );

class _StatusSheet extends StatefulWidget {
  const _StatusSheet();
  @override
  State<_StatusSheet> createState() => _StatusSheetState();
}

class _StatusSheetState extends State<_StatusSheet> {
  bool _busy = false;

  Future<void> _pick(String mode, DateTime? until) async {
    final engine = context.read<AppState>().engine;
    if (engine == null) return;
    setState(() => _busy = true);
    try {
      await engine.setMyStatus(mode, until: until);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final engine = context.watch<AppState>().engine;
    final s = engine?.myStatus ?? MyStatus.available;
    final now = DateTime.now();
    final mode = s.quietAt(now) ? s.mode : '';
    final muted = TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13);
    Widget group(String m) => Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${quietIcons[m]} ${quietLabels[m]}', style: TextStyle(fontWeight: FontWeight.w600, color: mode == m ? quietColor(m) : null)),
            const SizedBox(height: 6),
            Wrap(spacing: 8, runSpacing: 6, children: [
              for (final c in quietChoices(now))
                ActionChip(
                  key: Key('status-$m-${c.label}'),
                  label: Text(c.label),
                  onPressed: _busy ? null : () => _pick(m, c.until),
                ),
            ]),
          ]),
        );
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.only(bottom: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
          ListTile(title: const Text('สถานะของฉัน', style: TextStyle(fontWeight: FontWeight.w700)), trailing: Text(s.textAt(now), style: muted)),
          if (s.auto && mode == 'meeting')
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
              child: Text('📅 คุณอยู่ในห้องประชุม ระบบตั้ง “ประชุมอยู่” ให้เองจนกว่าจะออกจากห้อง', style: muted),
            ),
          ListTile(
            key: const Key('status-free'),
            leading: Icon(Icons.circle, size: 14, color: quietColor('')),
            title: const Text('ว่าง'),
            subtitle: const Text('แจ้งเตือนตามปกติ'),
            selected: mode.isEmpty,
            selectedColor: Brand.pink,
            onTap: _busy ? null : () => _pick('', null),
          ),
          group('dnd'),
          group('meeting'),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: Text('ระหว่างห้ามรบกวนหรือประชุมอยู่ ข้อความยังส่งถึงคุณตามปกติ แต่จะไม่มีเสียง หรือแจ้งเตือนบนมือถือ รวมถึงข้อความด่วน (DING) และสายโทรเข้า', style: muted),
          ),
        ]),
      ),
    );
  }
}
