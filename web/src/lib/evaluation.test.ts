import { describe, expect, it } from 'vitest';
import { passRate, readiness } from './evalview';
import type { EvalGroup } from './evaluation';

const g = (cases: number, passed: number, critical = 0, errors = 0): EvalGroup => ({ key: 'k', name: 'n', cases, passed, critical, errors, avgScore: null, avgLatencyMs: 0 });

describe('readiness', () => {
  it('needs at least five questions', () => {
    expect(readiness(g(4, 4))).toBe('gray');
  });
  it('is ready at 90% with nothing critical', () => {
    expect(readiness(g(10, 9))).toBe('green');
  });
  it('should improve between 70% and 89%', () => {
    expect(readiness(g(10, 8))).toBe('yellow');
  });
  it('is not ready below 70% or with anything critical', () => {
    expect(readiness(g(10, 6))).toBe('red');
    expect(readiness(g(10, 10, 1))).toBe('red');
  });
  it('leaves errors (the AI did not answer) out of the rate', () => {
    expect(passRate(g(10, 8, 0, 2))).toBe(100);
    expect(readiness(g(10, 8, 0, 2))).toBe('green');
    expect(readiness(g(6, 0, 0, 6))).toBe('gray');
  });
});
