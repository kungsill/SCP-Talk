import { describe, expect, it } from 'vitest';
import { passwordChecks, passwordProblem, platformLabel } from './password';

describe('passwordChecks', () => {
  it('matches the server rules: 8+ chars with upper, lower, digit, and special character', () => {
    expect(passwordChecks('abc')).toEqual({ length: false, upper: false, lower: true, digit: false, special: false, ok: false });
    expect(passwordChecks('12345678')).toEqual({ length: true, upper: false, lower: false, digit: true, special: false, ok: false });
    expect(passwordChecks('Password123')).toEqual({ length: true, upper: true, lower: true, digit: true, special: false, ok: false });
    expect(passwordChecks('password!123')).toEqual({ length: true, upper: false, lower: true, digit: true, special: true, ok: false });
    expect(passwordChecks('PASSWORD!123')).toEqual({ length: true, upper: true, lower: false, digit: true, special: true, ok: false });
    expect(passwordChecks('Password!@#')).toEqual({ length: true, upper: true, lower: true, digit: false, special: true, ok: false });
    expect(passwordChecks('Scp.10999')).toEqual({ length: true, upper: true, lower: true, digit: true, special: true, ok: true });
    expect(passwordChecks('Passw0rd!')).toMatchObject({ ok: true });
    expect(passwordProblem('short')).toContain('อย่างน้อย 8');
    expect(passwordProblem('Password123')).toContain('อักขระพิเศษ');
    expect(passwordProblem('Scp.10999')).toBe('');
  });
});

describe('platformLabel', () => {
  it('names the device kind in Thai', () => {
    expect(platformLabel('android')).toBe('แอป Android');
    expect(platformLabel('web')).toBe('เว็บเบราว์เซอร์');
    expect(platformLabel('windows')).toBe('โปรแกรม Windows');
    expect(platformLabel('something')).toBe('something');
  });
});
