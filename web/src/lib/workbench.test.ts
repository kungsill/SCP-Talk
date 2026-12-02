import { describe, expect, it } from 'vitest';
import { isAdmin, workbenchItems } from './workbench';

// Mirrors app/lib/ui/workbench_items.dart so the phone web and the Android app look the same.
describe('workbench', () => {
  it('lists office and knowledge apps in the Android order', () => {
    expect(workbenchItems(false).map((i) => i.label)).toEqual([
      'ประกาศ',
      'อนุมัติ',
      'ลงเวลา',
      'งาน',
      'ฟอร์ม',
      'ประชุม',
      'SCP Notify',
      'บอตองค์กร',
      'ไฟล์',
      'เอกสาร',
      'คลังความรู้',
    ]);
    expect(workbenchItems(false).map((i) => i.section)).toEqual([
      'งานสำนักงาน',
      'งานสำนักงาน',
      'งานสำนักงาน',
      'งานสำนักงาน',
      'งานสำนักงาน',
      'งานสำนักงาน',
      'งานสำนักงาน',
      'งานสำนักงาน',
      'เอกสารและความรู้',
      'เอกสารและความรู้',
      'เอกสารและความรู้',
    ]);
  });
  it('opens meetings on the web', () => {
    expect(workbenchItems(false).find((i) => i.label === 'ประชุม')?.path).toBe('/meetings');
  });
  it('shows the organization tile to admins only', () => {
    const admin = workbenchItems(true);
    expect(admin.find((i) => i.path === '/org')).toMatchObject({ label: 'องค์กร', path: '/org', section: 'จัดการ' });
    expect(workbenchItems(false).some((i) => i.path === '/org')).toBe(false);
  });
  it('shows the system admin tile to superadmins only', () => {
    expect(workbenchItems(false, true).at(-1)).toMatchObject({ label: 'ผู้ดูแลระบบ', path: '/admin', section: 'จัดการ' });
    expect(workbenchItems(true).some((i) => i.path === '/admin')).toBe(false);
  });
  it('treats owners and admins as admins', () => {
    expect(isAdmin('owner')).toBe(true);
    expect(isAdmin('admin')).toBe(true);
    expect(isAdmin('member')).toBe(false);
    expect(isAdmin('')).toBe(false);
  });
});
