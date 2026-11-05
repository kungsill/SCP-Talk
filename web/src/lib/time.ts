// Date helpers. Meetings are stored as epoch milliseconds; the UI shows Thai
// Buddhist-era dates in the browser's time zone.

const dateFmt = new Intl.DateTimeFormat('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });

export function formatDate(ms: number): string {
  return dateFmt.format(ms);
}

export function formatTime(ms: number): string {
  return timeFmt.format(ms);
}

export function formatRange(start: number, end: number): string {
  const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
  return sameDay
    ? `${formatDate(start)} ${formatTime(start)}–${formatTime(end)} น.`
    : `${formatDate(start)} ${formatTime(start)} – ${formatDate(end)} ${formatTime(end)} น.`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Value for <input type="datetime-local"> in local time. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Parses a datetime-local value as local time; NaN when empty or invalid. */
export function fromLocalInput(v: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return NaN;
  const [, y, mo, d, h, mi] = m.map(Number);
  const date = new Date(y, mo - 1, d, h, mi);
  return date.getMonth() === mo - 1 ? date.getTime() : NaN;
}

/** Rounds up to the next quarter hour, for default start times. */
export function nextQuarter(ms: number): number {
  const q = 15 * 60_000;
  return Math.ceil(ms / q) * q;
}

export type Phase = 'cancelled' | 'ended' | 'live' | 'soon' | 'upcoming';

/** Mirrors the server's join window: 15 minutes before start to 30 after end. */
export function meetingPhase(m: { startAt: number; endAt: number; status: string; roomClosed?: boolean }, now: number): Phase {
  if (m.status === 'cancelled') return 'cancelled';
  if (m.roomClosed) return 'ended';
  if (now > m.endAt + 30 * 60_000) return 'ended';
  if (now >= m.startAt && now <= m.endAt + 30 * 60_000) return 'live';
  if (now >= m.startAt - 15 * 60_000) return 'soon';
  return 'upcoming';
}

export function canJoin(phase: Phase): boolean {
  return phase === 'live' || phase === 'soon';
}
