// How the task list groups and describes deadlines. Pure functions, so the
// page stays simple and the wording is tested.

export type DueGroup = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later' | 'none';

export const DUE_GROUP_LABEL: Record<DueGroup, string> = {
  overdue: 'เลยกำหนด',
  today: 'วันนี้',
  tomorrow: 'พรุ่งนี้',
  week: 'สัปดาห์นี้',
  later: 'ภายหลัง',
  none: 'ไม่มีกำหนดส่ง',
};
const ORDER: DueGroup[] = ['overdue', 'today', 'tomorrow', 'week', 'later', 'none'];

const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const addDays = (ms: number, n: number) => {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
};

/** Weeks run Monday to Sunday, as on Thai calendars. */
export function dueGroup(dueAt: number | null, now: number): DueGroup {
  if (dueAt === null) return 'none';
  if (dueAt < now) return 'overdue';
  const today = startOfDay(now);
  if (dueAt < addDays(today, 1)) return 'today';
  if (dueAt < addDays(today, 2)) return 'tomorrow';
  const daysToMonday = (8 - new Date(today).getDay()) % 7 || 7;
  if (dueAt < addDays(today, daysToMonday)) return 'week';
  return 'later';
}

const hm = new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
const dayMonth = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short' });
const weekday = new Intl.DateTimeFormat('th-TH', { weekday: 'short' });

export function dueLabel(dueAt: number, now: number): string {
  if (dueAt < now) {
    const mins = Math.floor((now - dueAt) / 60000);
    if (mins < 60) return `เลยกำหนด ${Math.max(mins, 1)} นาที`;
    if (mins < 24 * 60) return `เลยกำหนด ${Math.floor(mins / 60)} ชม.`;
    return `เลยกำหนด ${Math.floor(mins / (24 * 60))} วัน`;
  }
  const g = dueGroup(dueAt, now);
  if (g === 'today') return `วันนี้ ${hm.format(dueAt)}`;
  if (g === 'tomorrow') return `พรุ่งนี้ ${hm.format(dueAt)}`;
  if (g === 'week') return `${weekday.format(dueAt)} ${hm.format(dueAt)}`;
  return `${dayMonth.format(dueAt)} ${hm.format(dueAt)}`;
}

interface Groupable {
  dueAt: number | null;
}

export function groupTasks<T extends Groupable>(items: T[], now: number): { key: DueGroup; label: string; items: T[] }[] {
  const by = new Map<DueGroup, T[]>();
  for (const t of items) {
    const k = dueGroup(t.dueAt, now);
    by.set(k, [...(by.get(k) ?? []), t]);
  }
  return ORDER.filter((k) => by.has(k)).map((k) => ({
    key: k,
    label: DUE_GROUP_LABEL[k],
    items: k === 'none' ? by.get(k)! : [...by.get(k)!].sort((a, b) => a.dueAt! - b.dueAt!),
  }));
}

export function taskCounts(items: { status: string; overdue: boolean }[]) {
  return {
    all: items.length,
    todo: items.filter((t) => t.status === 'todo').length,
    doing: items.filter((t) => t.status === 'doing').length,
    overdue: items.filter((t) => t.overdue).length,
  };
}
