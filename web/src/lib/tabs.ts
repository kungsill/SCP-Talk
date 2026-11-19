/** Bottom tabs on phones, in the Android app's order. */
export const TABS = [
  { label: 'แชต', path: '/chats', owns: ['/chats', '/bots'] },
  { label: 'เอกสาร', path: '/docs', owns: ['/docs', '/drive', '/wiki'] },
  { label: 'พื้นที่ทำงาน', path: '/work', owns: ['/work', '/announcements', '/approvals', '/attendance', '/tasks', '/forms', '/meetings', '/org', '/stats', '/admin', '/notify/admin'] },
  { label: 'รายชื่อ', path: '/contacts', owns: ['/contacts'] },
  { label: 'ฉัน', path: '/me', owns: ['/me', '/notify'] },
] as const;

export function activeTab(pathname: string): string | null {
  const t = TABS.find((t) => t.owns.some((p) => pathname === p || pathname.startsWith(p + '/')));
  return t?.path ?? null;
}

/** The docs tab's three sections, as the Android app's segmented button. */
export const DOC_SEGMENTS = [
  { label: 'เอกสาร', path: '/docs' },
  { label: 'ไฟล์', path: '/drive' },
  { label: 'คลังความรู้', path: '/wiki' },
] as const;

export const ROLE_LABEL: Record<string, string> = { owner: 'เจ้าของ', admin: 'ผู้ดูแล', member: 'สมาชิก' };
