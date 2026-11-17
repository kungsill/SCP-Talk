// Display helpers for the chat list and conversation.

const timeFmt = new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
const weekdayFmt = new Intl.DateTimeFormat('th-TH', { weekday: 'short' });
const shortDateFmt = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short' });
const longDateFmt = new Intl.DateTimeFormat('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

const DAY = 24 * 60 * 60_000;
const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
/** Whole calendar days between ms and now (0 = today). */
const daysAgo = (ms: number, now: number) => Math.round((startOfDay(now) - startOfDay(ms)) / DAY);

/** Time in the chat list: 09:05 today, เมื่อวาน, the weekday this week, else the date. */
export function listTime(ms: number, now = Date.now()): string {
  const d = daysAgo(ms, now);
  if (d <= 0) return timeFmt.format(ms);
  if (d === 1) return 'เมื่อวาน';
  if (d < 7) return weekdayFmt.format(ms);
  return shortDateFmt.format(ms);
}

/** Day separator in a conversation: วันนี้, เมื่อวาน, else the full date. */
export function dayLabel(ms: number, now = Date.now()): string {
  const d = daysAgo(ms, now);
  if (d <= 0) return 'วันนี้';
  if (d === 1) return 'เมื่อวาน';
  return longDateFmt.format(ms);
}

const LEADING_VOWELS = 'เแโใไ';

// Thai titles that start many names (longest first, so นางสาว wins over นาง).
const TITLES = ['ทพญ.', 'นางสาว', 'น.ส.', 'นพ.', 'พญ.', 'ทพ.', 'ภก.', 'ภญ.', 'ดร.', 'ผศ.', 'รศ.', 'ศ.', 'นาย', 'นาง'];

/** The name without a leading title such as นพ. or นางสาว (unless that is all there is). */
export function withoutTitle(name: string): string {
  const t = name.trim();
  for (const title of TITLES) {
    if (t.startsWith(title)) {
      const rest = t.slice(title.length).trim();
      if (rest) return rest;
    }
  }
  return t;
}

/** One letter for an avatar; titles are skipped and a leading Thai vowel keeps its consonant (เก). */
export function avatarText(name: string): string {
  const s = [...withoutTitle(name)];
  if (s.length === 0) return '?';
  if (LEADING_VOWELS.includes(s[0]) && s.length > 1) return s[0] + s[1];
  return s[0].toUpperCase();
}

// Mid-tone colours that carry white text in light and dark themes.
const PALETTE = ['#c2257a', '#7c3aed', '#2563eb', '#0e7490', '#047857', '#b45309', '#be123c', '#4f46e5', '#0f766e', '#9333ea'];

/** A stable colour per name. */
export function avatarColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const RUN_GAP = 5 * 60_000;

/**
 * Marks where runs of messages from one sender start and end, so a run shows
 * the sender's name once and sits close together. A run breaks on a new
 * sender, a gap over five minutes, a new day, or a system message.
 */
export function messageRuns(msgs: { senderId: string | null; createdAt: number; type: string }[]): { first: boolean; last: boolean }[] {
  const joins = (a: (typeof msgs)[number] | undefined, b: (typeof msgs)[number] | undefined) =>
    !!a && !!b && a.type !== 'system' && b.type !== 'system' && a.senderId === b.senderId && b.createdAt - a.createdAt <= RUN_GAP && startOfDay(a.createdAt) === startOfDay(b.createdAt);
  return msgs.map((m, i) => ({ first: !joins(msgs[i - 1], m), last: !joins(m, msgs[i + 1]) }));
}
