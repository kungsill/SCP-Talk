import 'package:flutter/material.dart';

/// One app on the DingTalk-style workbench. [path] is the website page opened
/// inside the app; null means the native meetings screen.
class WorkbenchItem {
  final String label;
  final IconData icon;
  final String? path;
  final String section;
  final Color color;
  const WorkbenchItem(this.label, this.icon, this.path, this.section, this.color);
}

const _office = 'งานสำนักงาน';
const _knowledge = 'เอกสารและความรู้';
const _admin = 'จัดการ';

List<WorkbenchItem> workbenchItems({required bool isAdmin}) => [
      const WorkbenchItem('ประกาศ', Icons.campaign_outlined, '/announcements', _office, Color(0xFFE11D48)),
      const WorkbenchItem('อนุมัติ', Icons.fact_check_outlined, '/approvals', _office, Color(0xFFF59E0B)),
      const WorkbenchItem('ลงเวลา', Icons.schedule_outlined, '/attendance', _office, Color(0xFF10B981)),
      const WorkbenchItem('งาน', Icons.task_alt_outlined, '/tasks', _office, Color(0xFF3B82F6)),
      const WorkbenchItem('ฟอร์ม', Icons.assignment_outlined, '/forms', _office, Color(0xFF8B5CF6)),
      const WorkbenchItem('ประชุม', Icons.videocam_outlined, null, _office, Color(0xFF0EA5E9)),
      const WorkbenchItem('ไฟล์', Icons.folder_outlined, '/drive', _knowledge, Color(0xFFF97316)),
      const WorkbenchItem('เอกสาร', Icons.description_outlined, '/docs', _knowledge, Color(0xFF2563EB)),
      const WorkbenchItem('คลังความรู้', Icons.menu_book_outlined, '/wiki', _knowledge, Color(0xFF14B8A6)),
      if (isAdmin) const WorkbenchItem('องค์กร', Icons.apartment_outlined, '/org', _admin, Color(0xFF64748B)),
    ];

/// The first URL path for an embedded page: the web hides its own menu bar
/// and shows the same organization as the app.
String embedPath(String path, String? orgId) {
  final sep = path.contains('?') ? '&' : '?';
  return orgId == null ? '$path${sep}embed=1' : '$path${sep}embed=1&org=${Uri.encodeQueryComponent(orgId).replaceAll('+', '%20')}';
}
