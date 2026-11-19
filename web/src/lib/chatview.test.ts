import { describe, expect, it } from 'vitest';
import { avatarColor, avatarText, dayLabel, listTime, messageRuns } from './chatview';

const at = (y: number, mo: number, d: number, h = 10, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(2026, 11, 17, 15, 30); // Tuesday

describe('listTime', () => {
  it('shows the time for today', () => expect(listTime(at(2026, 11, 17, 9, 5), NOW)).toBe('09:05'));
  it('says yesterday', () => expect(listTime(at(2026, 11, 16, 23, 59), NOW)).toBe('เมื่อวาน'));
  // ICU versions use either the abbreviated or full Thai weekday name.
  it('shows the weekday within a week', () => expect(listTime(at(2026, 11, 13), NOW)).toMatch(/^(ศ\.|ศุกร์)$/));
  it('shows the date for older ones', () => expect(listTime(at(2026, 10, 1), NOW)).toMatch(/1 ต\.ค\./));
});

describe('dayLabel', () => {
  it('today and yesterday read as words', () => {
    expect(dayLabel(at(2026, 11, 17, 1), NOW)).toBe('วันนี้');
    expect(dayLabel(at(2026, 11, 16), NOW)).toBe('เมื่อวาน');
  });
  it('older days show the date', () => expect(dayLabel(at(2026, 11, 1), NOW)).toMatch(/1 พ\.ย\./));
});

describe('avatar', () => {
  it('uses the first letter, keeping a leading Thai vowel with its consonant', () => {
    expect(avatarText('สมศรี ใจดี')).toBe('ส');
    expect(avatarText('เกศินี')).toBe('เก');
    expect(avatarText('ann')).toBe('A');
    expect(avatarText('  ')).toBe('?');
  });
  it('skips titles such as นพ. นาง นางสาว', () => {
    expect(avatarText('นพ.วิทยา ใจดี')).toBe('ว');
    expect(avatarText('ภญ.อรอุมา จันทร์หอม')).toBe('อ');
    expect(avatarText('นางสาวกมล แก้วใส')).toBe('ก');
    expect(avatarText('นางสมศรี ใจดี')).toBe('ส');
    expect(avatarText('นายเอกชัย ดี')).toBe('เอ');
    expect(avatarText('ดร. สมชาย')).toBe('ส');
    expect(avatarText('นาง')).toBe('น');
  });
  it('gives the same name the same colour', () => {
    expect(avatarColor('สมศรี')).toBe(avatarColor('สมศรี'));
    expect(avatarColor('สมศรี')).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe('messageRuns', () => {
  const m = (senderId: string | null, createdAt: number, type = 'text') => ({ senderId, createdAt, type });
  it('joins messages from one sender within five minutes', () => {
    const r = messageRuns([m('a', at(2026, 11, 17, 9, 0)), m('a', at(2026, 11, 17, 9, 4)), m('b', at(2026, 11, 17, 9, 5)), m('b', at(2026, 11, 17, 9, 20))]);
    expect(r).toEqual([
      { first: true, last: false },
      { first: false, last: true },
      { first: true, last: true },
      { first: true, last: true },
    ]);
  });
  it('breaks a run at a system message and at midnight', () => {
    const r = messageRuns([m('a', at(2026, 11, 16, 23, 58)), m('a', at(2026, 11, 17, 0, 1)), m(null, at(2026, 11, 17, 0, 2), 'system'), m('a', at(2026, 11, 17, 0, 3))]);
    expect(r.map((x) => x.first)).toEqual([true, true, true, true]);
  });
});
