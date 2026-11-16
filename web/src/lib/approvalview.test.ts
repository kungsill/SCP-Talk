import { describe, expect, it } from 'vitest';
import { statusTone, stepState } from './approvalview';

const step = (index: number, mode: 'any' | 'all', decisions: string[]) => ({
  index,
  mode,
  approvers: decisions.map((decision, i) => ({ userId: 'u' + i, decision })),
});

describe('stepState', () => {
  it('the current step of a pending request is waiting on someone', () => {
    expect(stepState(step(0, 'any', ['pending', 'pending']), 0, 'pending')).toBe('current');
  });
  it('later steps have not started', () => {
    expect(stepState(step(1, 'any', ['pending']), 0, 'pending')).toBe('upcoming');
  });
  it('one approval finishes an any-step; an all-step needs everyone', () => {
    expect(stepState(step(0, 'any', ['approved', 'pending']), 1, 'pending')).toBe('approved');
    expect(stepState(step(0, 'all', ['approved', 'pending']), 0, 'pending')).toBe('current');
    expect(stepState(step(0, 'all', ['approved', 'approved']), 1, 'pending')).toBe('approved');
  });
  it('a rejection or return marks the step', () => {
    expect(stepState(step(0, 'any', ['rejected']), 0, 'rejected')).toBe('rejected');
    expect(stepState(step(0, 'any', ['returned']), 0, 'returned')).toBe('returned');
  });
  it('a withdrawn request leaves undecided steps idle, not current', () => {
    expect(stepState(step(0, 'any', ['pending']), 0, 'withdrawn')).toBe('upcoming');
  });
});

describe('statusTone', () => {
  it('maps each status to a badge colour', () => {
    expect(statusTone.pending).toBe('wait');
    expect(statusTone.approved).toBe('ok');
    expect(statusTone.rejected).toBe('off');
    expect(statusTone.returned).toBe('brand');
    expect(statusTone.withdrawn).toBe('mute');
  });
});
