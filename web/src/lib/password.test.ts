import { describe, expect, it } from 'vitest';
import { passwordChecks, platformLabel } from './password';

describe('passwordChecks', () => {
  it('matches the server rules: 8+ characters with letters and digits', () => {
    expect(passwordChecks('abc')).toEqual({ length: false, letter: true, digit: false, ok: false });
    expect(passwordChecks('12345678')).toEqual({ length: true, letter: false, digit: true, ok: false });
    expect(passwordChecks('รหัสใหม่2569')).toEqual({ length: true, letter: true, digit: true, ok: true });
    expect(passwordChecks('Passw0rd!')).toMatchObject({ ok: true });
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
