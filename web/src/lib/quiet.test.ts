import { describe, expect, it } from 'vitest';
import { presenceParts, quietChoices, quietNow, statusText } from './quiet';

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

describe('quiet status', () => {
  const now = new Date(2026, 11, 9, 14, 0).getTime();

  it('is quiet until its end, or until turned off', () => {
    expect(quietNow({ mode: '' }, now)).toBe(false);
    expect(quietNow({ mode: 'dnd' }, now)).toBe(true);
    expect(quietNow({ mode: 'dnd', until: now + 1 }, now)).toBe(true);
    expect(quietNow({ mode: 'meeting', until: now }, now)).toBe(false);
  });

  it('says what it is', () => {
    expect(statusText({ mode: '' }, now, hhmm)).toBe('ว่าง');
    expect(statusText({ mode: 'dnd' }, now, hhmm)).toBe('ห้ามรบกวน');
    expect(statusText({ mode: 'meeting', until: new Date(2026, 11, 9, 15, 30).getTime() }, now, hhmm)).toBe('ประชุมอยู่ ถึง 15:30');
    expect(statusText({ mode: 'dnd', until: now - 1 }, now, hhmm)).toBe('ว่าง');
  });

  it('offers lengths, 08:00 next and until turned off', () => {
    const c = quietChoices(now);
    expect(c.map((x) => x.label)).toEqual(['30 นาที', '1 ชั่วโมง', '2 ชั่วโมง', 'ถึงพรุ่งนี้ 08:00', 'จนกว่าจะปิดเอง']);
    expect(c[1].until).toBe(now + 3_600_000);
    expect(c[3].until).toBe(new Date(2026, 11, 10, 8, 0).getTime());
    expect(c[4].until).toBeUndefined();
    // Before 08:00 it is this morning.
    const early = quietChoices(new Date(2026, 11, 9, 6, 0).getTime());
    expect(early[3]).toEqual({
      label: 'ถึง 08:00',
      until: new Date(2026, 11, 9, 8, 0).getTime(),
    });
  });

  it('shows online, duty and quiet side by side', () => {
    const since = new Date(2026, 11, 9, 8, 5).getTime();
    expect(presenceParts({ status: 'on_duty', since, online: false }, hhmm)).toEqual({
      online: false,
      text: 'ออฟไลน์ · กำลังปฏิบัติงาน (เข้างาน 08:05)',
      quiet: undefined,
    });
    expect(
      presenceParts(
        {
          status: 'online',
          online: true,
          quiet: 'dnd',
          quietUntil: new Date(2026, 11, 9, 16, 0).getTime(),
        },
        hhmm,
      ),
    ).toEqual({
      online: true,
      text: 'ออนไลน์',
      quiet: '⛔ ห้ามรบกวน ถึง 16:00',
    });
    // An older server without "online": on duty counted as online, as before.
    expect(presenceParts({ status: 'on_duty' }, hhmm).online).toBe(true);
    expect(presenceParts({ status: 'off_duty', online: true, quiet: 'meeting' }, hhmm)).toEqual({
      online: true,
      text: 'ออนไลน์ · นอกเวลางาน',
      quiet: '📅 ประชุมอยู่',
    });
  });
});
