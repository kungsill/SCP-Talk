// Password rules shown while typing (the server checks the same rules).

/** At least 8 characters, a digit, and any other visible character (server: validatePassword). */
export function passwordChecks(pw: string) {
  const length = [...pw].length >= 8 && new TextEncoder().encode(pw).length <= 72;
  const digit = /[0-9]/.test(pw);
  const letter = [...pw].some((c) => c > ' ' && !/[0-9]/.test(c));
  return { length, letter, digit, ok: length && letter && digit };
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
