import { describe, expect, it } from 'vitest';
import { canJoin, fromLocalInput, meetingPhase, nextQuarter, toLocalInput } from './time';

describe('local datetime input', () => {
  it('round-trips local time', () => {
    const ms = new Date(2026, 10, 5, 9, 45).getTime();
    expect(toLocalInput(ms)).toBe('2026-11-05T09:45');
    expect(fromLocalInput('2026-11-05T09:45')).toBe(ms);
  });
  it('rejects malformed and impossible dates', () => {
    expect(fromLocalInput('')).toBeNaN();
    expect(fromLocalInput('2026-02-30T10:00')).toBeNaN();
    expect(fromLocalInput('tomorrow')).toBeNaN();
  });
  it('rounds to the next quarter hour', () => {
    const base = new Date(2026, 0, 1, 10, 1).getTime();
    expect(new Date(nextQuarter(base)).getMinutes()).toBe(15);
  });
});

describe('meeting phase matches the server join window', () => {
  const start = 1_000_000_000_000;
  const m = { startAt: start, endAt: start + 3_600_000, status: 'scheduled' };
  const min = 60_000;
  it.each([
    [start - 16 * min, 'upcoming', false],
    [start - 15 * min, 'soon', true],
    [start + 10 * min, 'live', true],
    [m.endAt + 30 * min, 'live', true],
    [m.endAt + 31 * min, 'ended', false],
  ])('at %d is %s', (now, phase, joinable) => {
    const p = meetingPhase(m, now);
    expect(p).toBe(phase);
    expect(canJoin(p)).toBe(joinable);
  });
  it('cancelled is never joinable', () => {
    expect(canJoin(meetingPhase({ ...m, status: 'cancelled' }, start))).toBe(false);
  });
});
