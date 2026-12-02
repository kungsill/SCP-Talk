// Display helpers for the attendance (ลงเวลา) page.
import type { AttendanceLogEntry, AttendanceSettings, DayStatus, ScanFailure } from './api';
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

export interface FollowUp {
  userId: string;
  displayName: string;
  department: string;
  issue: 'no_out' | 'failed_in' | 'failed_out';
  /** When the problem showed: the failed scan, or the clock-in that has no clock-out. */
  at: number;
}

type LogLike = Pick<AttendanceLogEntry, 'userId' | 'displayName' | 'department' | 'kind' | 'at' | 'faceStatus'>;
type FailLike = Pick<ScanFailure, 'userId' | 'displayName' | 'department' | 'kind' | 'at'>;

/**
 * People HRD has to follow up for one day: a face scan that failed and was never
 * made good, or (once the day is over) a clock-in with no clock-out.
 * Clock-out is only allowed on the day of the clock-in, so a missing one is a real miss.
 */
export function followUps(records: LogLike[], failures: FailLike[], dayOver: boolean): FollowUp[] {
  const has = new Set<string>();
  const inAt = new Map<string, LogLike>();
  for (const r of records) {
    if (r.faceStatus === 'rejected') continue;
    has.add(r.userId + ':' + r.kind);
    if (r.kind === 'in' && !inAt.has(r.userId)) inAt.set(r.userId, r);
  }
  const out = new Map<string, FollowUp>();
  for (const f of failures) {
    if (has.has(f.userId + ':' + f.kind)) continue;
    const key = f.userId + ':' + f.kind;
    const prev = out.get(key);
    if (!prev || f.at > prev.at) out.set(key, { userId: f.userId, displayName: f.displayName, department: f.department, issue: f.kind === 'in' ? 'failed_in' : 'failed_out', at: f.at });
  }
  if (dayOver) {
    for (const [uid, r] of inAt) {
      if (has.has(uid + ':out') || out.has(uid + ':out')) continue;
      out.set(uid + ':out', { userId: uid, displayName: r.displayName, department: r.department, issue: 'no_out', at: r.at });
    }
  }
  return [...out.values()].sort((a, b) => a.displayName.localeCompare(b.displayName, 'th') || a.at - b.at);
}

export const followUpLabel: Record<FollowUp['issue'], string> = {
  no_out: 'ไม่ได้สแกนออก',
  failed_in: 'สแกนเข้าไม่ผ่าน ยังไม่มีเวลาเข้า',
  failed_out: 'สแกนออกไม่ผ่าน ยังไม่มีเวลาออก',
};
