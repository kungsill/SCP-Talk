import { describe, expect, it } from 'vitest';
import { dueGroup, dueLabel, groupTasks, taskCounts } from './taskview';

// Wednesday 18 Nov 2026, 10:00 local time.
const now = new Date(2026, 10, 18, 10, 0).getTime();
const at = (d: number, h = 16, m = 0) => new Date(2026, 10, d, h, m).getTime();

describe('dueGroup', () => {
  it('sorts deadlines into overdue, today, tomorrow, this week, later and none', () => {
    expect(dueGroup(at(17), now)).toBe('overdue');
    expect(dueGroup(at(18, 9), now)).toBe('overdue');
    expect(dueGroup(at(18, 23, 59), now)).toBe('today');
    expect(dueGroup(at(19, 8), now)).toBe('tomorrow');
    expect(dueGroup(at(22), now)).toBe('week'); // Sunday of the same week
    expect(dueGroup(at(23), now)).toBe('later');
    expect(dueGroup(null, now)).toBe('none');
  });
});

describe('dueLabel', () => {
  it('reads like a person would say it', () => {
    expect(dueLabel(at(18, 16), now)).toBe('วันนี้ 16:00');
    expect(dueLabel(at(19, 8, 30), now)).toBe('พรุ่งนี้ 08:30');
    expect(dueLabel(at(18, 9), now)).toBe('เลยกำหนด 1 ชม.');
    expect(dueLabel(at(16, 9), now)).toBe('เลยกำหนด 2 วัน');
    expect(dueLabel(at(18, 9, 45), now)).toBe('เลยกำหนด 15 นาที');
    expect(dueLabel(at(25, 9), now)).toMatch(/25 พ\.ย\./);
  });
});

describe('groupTasks and taskCounts', () => {
  const t = (id: string, dueAt: number | null, status = 'todo', overdue = false) => ({ id, dueAt, status, overdue, priority: 'normal' });
  it('groups in order, soonest first, and drops empty groups', () => {
    const g = groupTasks([t('later', at(30)), t('none', null), t('late', at(17), 'todo', true), t('today2', at(18, 18)), t('today1', at(18, 12))], now);
    expect(g.map((x) => x.key)).toEqual(['overdue', 'today', 'later', 'none']);
    expect(g[1].items.map((x) => x.id)).toEqual(['today1', 'today2']);
    expect(g[0].label).toBe('เลยกำหนด');
  });
  it('counts by status and overdue', () => {
    expect(taskCounts([t('a', null), t('b', null, 'doing'), t('c', at(17), 'doing', true), t('d', null, 'done')])).toEqual({ all: 4, todo: 1, doing: 2, overdue: 1 });
  });
});
