import { describe, expect, it } from 'vitest';
import { callLength, callRecord, endedText } from './calls';

describe('callRecord', () => {
  const sys = (body: string, senderId: string | null = 'u1') => ({ type: 'system', senderId, body });
  it('reads a finished call', () => expect(callRecord(sys('โทรเสียง · 5:32'))).toEqual({ kind: 'audio', outcome: 'completed', text: 'โทรเสียง · 5:32' }));
  it('reads missed, declined and cancelled calls', () => {
    expect(callRecord(sys('วิดีโอคอล · ไม่มีผู้รับสาย'))?.outcome).toBe('missed');
    expect(callRecord(sys('โทรเสียง · ปฏิเสธสาย'))?.outcome).toBe('declined');
    expect(callRecord(sys('โทรเสียง · ยกเลิกการโทร'))?.outcome).toBe('cancelled');
    expect(callRecord(sys('วิดีโอคอล · 1:02:03'))?.kind).toBe('video');
  });
  it('ignores other messages', () => {
    expect(callRecord(sys('สมศรี สร้างกลุ่ม', null))).toBeNull();
    expect(callRecord({ type: 'text', senderId: 'u1', body: 'โทรเสียง · 5:32' })).toBeNull();
    expect(callRecord(sys('โทรเสียง · 5:32', null))).toBeNull();
  });
});

describe('callLength', () => {
  it('formats minutes and hours', () => {
    expect(callLength(0)).toBe('0:00');
    expect(callLength(65_400)).toBe('1:05');
    expect(callLength(3_723_000)).toBe('1:02:03');
  });
});

describe('endedText', () => {
  it('says how the call ended', () => {
    expect(endedText('declined')).toBe('ปลายสายปฏิเสธ');
    expect(endedText('missed')).toBe('ไม่มีผู้รับสาย');
    expect(endedText('completed')).toBe('วางสายแล้ว');
  });
});
