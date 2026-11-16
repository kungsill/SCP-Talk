import 'package:client_core/client_core.dart';
import 'package:flutter/material.dart';

import 'chat_list_page.dart' show shortTime;

bool _showing = false;

/// Shows each announcement still waiting for this person, pinned first then
/// oldest, one dialog at a time: รับทราบ when it must be acknowledged,
/// otherwise ปิด (marks it read). Errors are ignored; it asks again next time.
Future<void> showPendingAnnouncements(BuildContext context, ScpApi api, String orgId) async {
  if (_showing) return;
  _showing = true;
  try {
    final list = (await api.announcements(orgId)).where((a) => a.pending).toList()
      ..sort((a, b) => a.pinned != b.pinned ? (a.pinned ? -1 : 1) : a.createdAt.compareTo(b.createdAt));
    for (final a in list) {
      if (!context.mounted) return;
      final ok = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => AnnouncementDialog(a: a),
      );
      if (ok != true) return;
      await (a.requireAck ? api.ackAnnouncement(a.id) : api.readAnnouncement(a.id));
    }
  } catch (_) {
    // Offline or not allowed: try again on the next start or notification.
  } finally {
    _showing = false;
  }
}

class AnnouncementDialog extends StatelessWidget {
  final Announcement a;
  const AnnouncementDialog({super.key, required this.a});

  @override
  Widget build(BuildContext context) {
    const red = Color(0xFFE11D48);
    return AlertDialog(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: const BorderSide(color: red, width: 0)),
      titlePadding: const EdgeInsets.fromLTRB(20, 20, 20, 8),
      title: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(
          width: 40,
          height: 40,
          decoration: BoxDecoration(color: red.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(12)),
          child: const Icon(Icons.campaign_outlined, color: red),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('ประกาศ · ${a.authorName} · ${shortTime(a.createdAt)}', style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 2),
            Text(a.title, style: const TextStyle(fontWeight: FontWeight.bold)),
          ]),
        ),
      ]),
      content: a.body.isEmpty ? null : SingleChildScrollView(child: Text(a.body, style: const TextStyle(height: 1.5))),
      actions: [
        FilledButton.icon(
          onPressed: () => Navigator.pop(context, true),
          icon: Icon(a.requireAck ? Icons.done_all : Icons.check),
          label: Text(a.requireAck ? 'รับทราบ' : 'ปิด'),
        ),
      ],
    );
  }
}
