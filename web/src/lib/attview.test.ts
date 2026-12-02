import { describe, expect, it } from 'vitest';
import { lateText, monthStats, outOpensAt, shownDays } from './attview';
import type { AttendanceSettings, DayStatus } from './api';

const d = (date: string, status: DayStatus['status'], extra: Partial<DayStatus> = {}): DayStatus => ({ date, in: null, out: null, status, lateMinutes: 0, corrected: false, ...extra });

describe('lateText', () => {
  it('uses minutes, then hours and minutes', () => {
    expect(lateText(5)).toBe('5 นาที');
    expect(lateText(60)).toBe('1 ชม.');
    expect(lateText(542)).toBe('9 ชม. 2 นาที');
  });
});

describe('monthStats', () => {
  it('counts worked, late, absent and leave days and total late minutes', () => {
    const s = monthStats([
      d('2026-11-02', 'on_time', { in: 1, out: 2 }),
      d('2026-11-03', 'late', { in: 1, out: 2, lateMinutes: 12 }),
      d('2026-11-04', 'late', { in: 1, lateMinutes: 3 }),
      d('2026-11-05', 'absent'),
      d('2026-11-06', 'leave', { leave: 'ลาป่วย' }),
      d('2026-11-07', 'off'),
      d('2026-11-08', 'upcoming'),
      d('2026-11-09', 'incomplete', { in: 1 }),
      d('2026-11-10', 'working', { in: 1 }),
    ]);
    expect(s).toEqual({ worked: 5, late: 2, lateMinutes: 15, absent: 1, leave: 1, incomplete: 1 });
  });
});

describe('shownDays', () => {
  it('hides days still to come and days off without a record, newest first', () => {
    const days = [d('2026-11-01', 'off'), d('2026-11-02', 'on_time', { in: 1 }), d('2026-11-03', 'off', { in: 5 }), d('2026-11-04', 'upcoming'), d('2026-11-05', 'not_member')];
    expect(shownDays(days).map((x) => x.date)).toEqual(['2026-11-03', '2026-11-02']);
  });
});

describe('outOpensAt', () => {
  const st = { workStart: '08:30', workEnd: '16:30', workdays: [1, 2, 3, 4, 5], holidays: [] } as unknown as AttendanceSettings;
  const bkk = (iso: string) => Date.parse(iso + '+07:00');
  it('keeps clocking out closed until the end of a workday', () => {
    expect(outOpensAt(st, bkk('2026-11-27T10:00:00'))).toEqual({ at: '16:30', minutesLeft: 390 });
    expect(outOpensAt(st, bkk('2026-11-27T16:29:59'))).toEqual({ at: '16:30', minutesLeft: 1 });
    expect(outOpensAt(st, bkk('2026-11-27T16:30:00'))).toBeNull();
  });
  it('opens on days off, holidays and when HRD switches it off', () => {
    expect(outOpensAt(st, bkk('2026-11-28T10:00:00'))).toBeNull(); // Saturday
    expect(outOpensAt({ ...st, holidays: [{ date: '2026-11-27', name: 'หยุด' }] }, bkk('2026-11-27T10:00:00'))).toBeNull();
    expect(outOpensAt({ ...st, earlyOutLock: false }, bkk('2026-11-27T10:00:00'))).toBeNull();
  });
});
