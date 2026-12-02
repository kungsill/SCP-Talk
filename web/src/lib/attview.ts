// Display helpers for the attendance (ลงเวลา) page.
import type { AttendanceSettings, DayStatus } from './api';
import { formatTime } from './time';

/** "สแกนออกไม่ผ่าน 19:28 น." for a day whose clock-out (or in) scan did not pass, else null. */
export function scanFailNote(d: DayStatus): string | null {
  if (!d.scanFailedAt || !d.scanFailedKind) return null;
  return `สแกน${d.scanFailedKind === 'in' ? 'เข้า' : 'ออก'}ไม่ผ่าน ${formatTime(d.scanFailedAt)} น.`;
}

/** 5 นาที · 1 ชม. · 9 ชม. 2 นาที */
export function lateText(min: number): string {
  if (min < 60) return `${min} นาที`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} ชม. ${m} นาที` : `${h} ชม.`;
}

const WORKED: DayStatus['status'][] = ['on_time', 'late', 'incomplete', 'working'];

/** Totals for one month of my days. */
export function monthStats(days: DayStatus[]) {
  const s = { worked: 0, late: 0, lateMinutes: 0, absent: 0, leave: 0, incomplete: 0 };
  for (const d of days) {
    if (WORKED.includes(d.status)) s.worked++;
    if (d.lateMinutes > 0) {
      s.late++;
      s.lateMinutes += d.lateMinutes;
    }
    if (d.status === 'absent') s.absent++;
    if (d.status === 'leave') s.leave++;
    if (d.status === 'incomplete') s.incomplete++;
  }
  return s;
}

/** Days worth listing: not still to come, and days off only if clocked. Newest first. */
export function shownDays(days: DayStatus[]): DayStatus[] {
  // A face scan that did not pass shows its day at once (today too), so HRD can add the time.
  return days
    .filter((d) => d.status !== 'not_member' && (d.scanFailedAt || (d.status !== 'upcoming' && (d.status !== 'off' || d.in || d.out))))
    .reverse();
}

/** Badge colour (.sbadge.<tone>) per day status. */
export const dayTone: Record<DayStatus['status'], string> = {
  on_time: 'ok',
  late: 'wait',
  absent: 'off',
  leave: 'info',
  off: 'mute',
  holiday: 'info',
  upcoming: 'mute',
  working: 'brand',
  incomplete: 'wait',
  not_member: 'mute',
};

/** When clocking out opens today (HH:MM), or null when it is open now. The
 *  server makes the same check; Bangkok has no daylight saving (UTC+7). */
export function outOpensAt(st: AttendanceSettings, ms: number): { at: string; minutesLeft: number } | null {
  if (st.earlyOutLock === false) return null;
  const hm = (v: string) => {
    const [h, m] = v.split(':').map(Number);
    return h * 60 + m;
  };
  const start = hm(st.workStart);
  const end = hm(st.workEnd);
  const d = new Date(ms + 7 * 3600_000);
  const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (!(end > start) || nowMin >= end) return null;
  const wd = d.getUTCDay() || 7;
  const date = d.toISOString().slice(0, 10);
  if (!st.workdays.includes(wd) || (st.holidays ?? []).some((h) => h.date === date)) return null;
  return { at: st.workEnd, minutesLeft: end - nowMin };
}
