// Display helpers for the meeting pages.
import { fromLocalInput, toLocalInput } from './time';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const longDateFmt = new Intl.DateTimeFormat('th-TH', { weekday: 'long', day: 'numeric', month: 'long' });
const monthFmt = new Intl.DateTimeFormat('th-TH', { month: 'short' });
const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

function minutesText(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} นาที`;
  return m === 0 ? `${h} ชม.` : `${h} ชม. ${m} นาที`;
}

/** How long a meeting runs: 30 นาที, 1 ชม., 1 ชม. 30 นาที. */
export function durationText(start: number, end: number): string {
  return minutesText(Math.max(0, Math.round((end - start) / MIN)));
}

export interface MeetingDay<T> {
  key: number;
  label: string;
  items: T[];
}

/** Meetings grouped by the day they start, in start order: วันนี้, พรุ่งนี้, then the date. */
export function meetingDays<T extends { startAt: number }>(meetings: T[], now = Date.now()): MeetingDay<T>[] {
  const today = startOfDay(now);
  const days = new Map<number, MeetingDay<T>>();
  for (const m of [...meetings].sort((a, b) => a.startAt - b.startAt)) {
    const key = startOfDay(m.startAt);
    let day = days.get(key);
    if (!day) {
      const diff = Math.round((key - today) / DAY);
      const label = diff === 0 ? 'วันนี้' : diff === 1 ? 'พรุ่งนี้' : longDateFmt.format(m.startAt);
      day = { key, label, items: [] };
      days.set(key, day);
    }
    day.items.push(m);
  }
  return [...days.values()];
}

/** Day number and short month for a calendar-style tile. */
export function dateTile(ms: number): { day: string; month: string } {
  return { day: String(new Date(ms).getDate()), month: monthFmt.format(ms) };
}

/** Where a joinable meeting stands: counting down to the start, or up from it. */
export function startsText(m: { startAt: number; endAt: number }, now = Date.now()): string {
  if (now < m.startAt) {
    const mins = Math.ceil((m.startAt - now) / MIN);
    return mins <= 1 ? 'กำลังจะเริ่ม' : `เริ่มในอีก ${minutesText(mins)}`;
  }
  if (now > m.endAt) return `เลยเวลาจบ ${minutesText(Math.floor((now - m.endAt) / MIN))}`;
  const since = Math.floor((now - m.startAt) / MIN);
  return since < 1 ? 'เพิ่งเริ่ม' : `เริ่มแล้ว ${minutesText(since)}`;
}

export interface ReplyCounts {
  accepted: number;
  tentative: number;
  declined: number;
  pending: number;
}

/** Invitees by their reply; the organizer is not counted. */
export function replyCounts(people: { userId: string; response: string }[], organizerId: string): ReplyCounts {
  const c: ReplyCounts = { accepted: 0, tentative: 0, declined: 0, pending: 0 };
  for (const p of people) {
    if (p.userId === organizerId) continue;
    const k = (p.response in c ? p.response : 'pending') as keyof ReplyCounts;
    c[k]++;
  }
  return c;
}

/** The datetime-local value `minutes` after `start`; empty when start is not set. */
export function withDuration(start: string, minutes: number): string {
  const ms = fromLocalInput(start);
  return Number.isNaN(ms) ? '' : toLocalInput(ms + minutes * MIN);
}
