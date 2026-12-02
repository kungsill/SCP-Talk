import { BarChart3, BellRing, BookOpen, Bot, Building2, CircleCheck, ClipboardCheck, ClipboardList, Clock, FileText, Folder, Megaphone, ShieldCheck, Sparkles, Video, type LucideIcon } from 'lucide-react';

/** One app on the DingTalk-style workbench — the same list as the Android app (app/lib/ui/workbench_items.dart). */
export interface WorkbenchItem {
  label: string;
  path: string;
  section: string;
  color: string;
  icon: LucideIcon;
}

const OFFICE = 'งานสำนักงาน';
const KNOWLEDGE = 'เอกสารและความรู้';
const ADMIN = 'จัดการ';

export function isAdmin(role: string): boolean {
  return role === 'admin' || role === 'owner';
}

/** superadmin adds the web-only ผู้ดูแลระบบ tile (not in the Android app). */
export function workbenchItems(admin: boolean, superadmin = false): WorkbenchItem[] {
  const items: WorkbenchItem[] = [
    { label: 'ประกาศ', path: '/announcements', section: OFFICE, color: '#E11D48', icon: Megaphone },
    { label: 'อนุมัติ', path: '/approvals', section: OFFICE, color: '#F59E0B', icon: ClipboardCheck },
    { label: 'ลงเวลา', path: '/attendance', section: OFFICE, color: '#10B981', icon: Clock },
    { label: 'งาน', path: '/tasks', section: OFFICE, color: '#3B82F6', icon: CircleCheck },
    { label: 'ฟอร์ม', path: '/forms', section: OFFICE, color: '#8B5CF6', icon: ClipboardList },
    { label: 'ประชุม', path: '/meetings', section: OFFICE, color: '#0EA5E9', icon: Video },
    { label: 'SCP Notify', path: '/notify', section: OFFICE, color: '#C4247A', icon: BellRing },
    { label: 'บอตองค์กร', path: '/bots', section: OFFICE, color: '#7C3AED', icon: Bot },
    { label: 'ไฟล์', path: '/drive', section: KNOWLEDGE, color: '#F97316', icon: Folder },
    { label: 'เอกสาร', path: '/docs', section: KNOWLEDGE, color: '#2563EB', icon: FileText },
    { label: 'คลังความรู้', path: '/wiki', section: KNOWLEDGE, color: '#14B8A6', icon: BookOpen },
  ];
  if (admin) items.push({ label: 'องค์กร', path: '/org', section: ADMIN, color: '#64748B', icon: Building2 });
  if (admin) items.push({ label: 'ลงเวลา', path: '/attendance/admin', section: ADMIN, color: '#10B981', icon: Clock });
  if (admin) items.push({ label: 'สถิติการใช้งาน', path: '/stats', section: ADMIN, color: '#7C3AED', icon: BarChart3 });
  if (admin) items.push({ label: 'ตั้งค่า Notify', path: '/notify/admin', section: ADMIN, color: '#C4247A', icon: BellRing });
  if (admin) items.push({ label: 'จัดการบอต', path: '/bots/admin', section: ADMIN, color: '#7C3AED', icon: Bot });
  if (admin) items.push({ label: 'น้องชมพู (AI)', path: '/assistant/admin', section: ADMIN, color: '#E11D74', icon: Sparkles });
  if (superadmin) items.push({ label: 'ผู้ดูแลระบบ', path: '/admin', section: ADMIN, color: '#DC2626', icon: ShieldCheck });
  return items;
}
