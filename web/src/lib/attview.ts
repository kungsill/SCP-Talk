// Display helpers for the attendance (ลงเวลา) page.
import type { DayStatus } from './api';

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
  return days.filter((d) => d.status !== 'upcoming' && d.status !== 'not_member' && (d.status !== 'off' || d.in || d.out)).reverse();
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
