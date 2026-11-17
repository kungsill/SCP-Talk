import { describe, expect, it } from 'vitest';
import { dateTile, durationText, meetingDays, replyCounts, startsText, withDuration } from './meetview';

const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime(); // November 2026
const meeting = (id: string, start: number, mins = 60) => ({ id, startAt: start, endAt: start + mins * 60_000 });

describe('durationText', () => {
  it('uses minutes, then hours and minutes', () => {
    expect(durationText(at(17, 9), at(17, 9, 30))).toBe('30 นาที');
    expect(durationText(at(17, 9), at(17, 10))).toBe('1 ชม.');
    expect(durationText(at(17, 9), at(17, 10, 30))).toBe('1 ชม. 30 นาที');
  });
});

describe('meetingDays', () => {
  it('groups by day in start order, naming today and tomorrow', () => {
    const now = at(17, 8);
    const days = meetingDays([meeting('c', at(20, 9)), meeting('b', at(18, 13)), meeting('a2', at(17, 14)), meeting('a1', at(17, 10))], now);
    expect(days[0].label).toBe('วันนี้');
    expect(days[1].label).toBe('พรุ่งนี้');
    expect(days[2].label).toMatch(/ศุกร์.*20/);
    expect(days.map((d) => d.items.map((m) => m.id))).toEqual([['a1', 'a2'], ['b'], ['c']]);
  });
});

describe('dateTile', () => {
  it('gives the day number and short month', () => {
    const t = dateTile(at(17, 9));
    expect(t.day).toBe('17');
    expect(t.month).toBe('พ.ย.');
  });
});

describe('startsText', () => {
  it('counts down before the start and up after it', () => {
    const m = meeting('x', at(17, 10));
    expect(startsText(m, at(17, 9, 48))).toBe('เริ่มในอีก 12 นาที');
    expect(startsText(m, at(17, 10) - 30_000)).toBe('กำลังจะเริ่ม');
    expect(startsText(m, at(17, 10, 5))).toBe('เริ่มแล้ว 5 นาที');
    expect(startsText(m, at(17, 10) + 20_000)).toBe('เพิ่งเริ่ม');
    expect(startsText(m, at(17, 11, 20))).toBe('เลยเวลาจบ 20 นาที');
  });
});

describe('replyCounts', () => {
  it('counts invitees by reply, leaving out the organizer', () => {
    const people = [
      { userId: 'o', response: 'accepted' },
      { userId: 'a', response: 'accepted' },
      { userId: 'b', response: 'pending' },
      { userId: 'c', response: 'declined' },
      { userId: 'd', response: 'tentative' },
      { userId: 'e', response: 'pending' },
    ];
    expect(replyCounts(people, 'o')).toEqual({ accepted: 1, tentative: 1, declined: 1, pending: 2 });
  });
});

describe('withDuration', () => {
  it('moves the end to start plus the minutes, in datetime-local form', () => {
    expect(withDuration('2026-11-17T09:45', 90)).toBe('2026-11-17T11:15');
    expect(withDuration('2026-11-17T23:30', 60)).toBe('2026-11-18T00:30');
    expect(withDuration('', 60)).toBe('');
  });
});
