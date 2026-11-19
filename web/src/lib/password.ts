// Password rules shown while typing (the server checks the same rules).

/** At least 8 characters with uppercase, lowercase, digit, and special character (server: validatePassword). */
export function passwordChecks(pw: string) {
  const length = [...pw].length >= 8 && new TextEncoder().encode(pw).length <= 72;
  const upper = /[A-Z]/.test(pw);
  const lower = /[a-z]/.test(pw);
  const digit = /[0-9]/.test(pw);
  const special = [...pw].some((c) => c > ' ' && !/[\p{L}\p{N}]/u.test(c));
  return { length, upper, lower, digit, special, ok: length && upper && lower && digit && special };
}

/** Human-readable error message when a password fails passwordChecks, or '' when valid. */
export function passwordProblem(pw: string): string {
  const c = passwordChecks(pw);
  if (!c.length) return 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร';
  if (!c.upper || !c.lower || !c.digit || !c.special) {
    return 'รหัสผ่านต้องมีตัวพิมพ์ใหญ่ ตัวพิมพ์เล็ก ตัวเลข และอักขระพิเศษ';
  }
  return '';
}

const PLATFORMS: Record<string, string> = {
  android: 'แอป Android',
  ios: 'iPhone',
  web: 'เว็บเบราว์เซอร์',
  windows: 'โปรแกรม Windows',
  e2e: 'ทดสอบระบบ',
};

/** Thai name for a session's platform. */
export function platformLabel(p: string): string {
  return PLATFORMS[p] ?? p;
}
