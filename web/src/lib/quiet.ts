// My status: available, "do not disturb" or "in a meeting". While quiet,
// messages still arrive but nothing notifies me: the server sends no phone or
// browser notification and calls do not ring; this app plays no sound and
// shows no pop-up. Being in an SCP Talk meeting room is "in a meeting" by itself.

import { useEffect, useState } from 'react';
import { request, type Presence } from './api';
import { subscribe } from './realtime';
import { formatTime } from './time';

export type QuietMode = '' | 'dnd' | 'meeting';

export interface MyStatus {
  mode: QuietMode;
  until?: number;
  /** Set by being in an SCP Talk meeting room, not by hand. */
  auto?: boolean;
}

export const quietLabel: Record<Exclude<QuietMode, ''>, string> = {
  dnd: 'ห้ามรบกวน',
  meeting: 'ประชุมอยู่',
};

export const quietIcon: Record<Exclude<QuietMode, ''>, string> = {
  dnd: '⛔',
  meeting: '📅',
};

/** Is this status quiet at the moment `now`? */
export function quietNow(s: MyStatus, now: number): boolean {
  return s.mode !== '' && (s.until === undefined || s.until === null || s.until > now);
}

/** How long to stay quiet: a few lengths, until 08:00, or until turned off. */
export function quietChoices(now: number): { label: string; until?: number }[] {
  const at8 = new Date(now);
  at8.setHours(8, 0, 0, 0);
  if (at8.getTime() <= now) at8.setDate(at8.getDate() + 1);
  const tomorrow = new Date(now).getDate() !== at8.getDate();
  return [
    { label: '30 นาที', until: now + 30 * 60_000 },
    { label: '1 ชั่วโมง', until: now + 60 * 60_000 },
    { label: '2 ชั่วโมง', until: now + 2 * 60 * 60_000 },
    { label: tomorrow ? 'ถึงพรุ่งนี้ 08:00' : 'ถึง 08:00', until: at8.getTime() },
    { label: 'จนกว่าจะปิดเอง' },
  ];
}

/** "ห้ามรบกวน ถึง 15:30", "ประชุมอยู่", or "ว่าง". */
export function statusText(s: MyStatus, now: number, time: (ms: number) => string = formatTime): string {
  if (!quietNow(s, now) || s.mode === '') return 'ว่าง';
  return quietLabel[s.mode] + (s.until ? ` ถึง ${time(s.until)}` : '');
}

/** Online or not, duty from clocking in, and a quiet status: shown side by side. */
export function presenceParts(p: Presence, time: (ms: number) => string = formatTime): { online: boolean; text: string; quiet?: string } {
  const online = p.online ?? (p.status === 'online' || p.status === 'on_duty');
  const parts = [online ? 'ออนไลน์' : 'ออฟไลน์'];
  if (p.status === 'on_duty') parts.push('กำลังปฏิบัติงาน' + (p.since ? ` (เข้างาน ${time(p.since)})` : ''));
  if (p.status === 'off_duty') parts.push('นอกเวลางาน' + (p.since ? ` (ออกงาน ${time(p.since)})` : ''));
  const quiet = p.quiet ? `${quietIcon[p.quiet]} ${quietLabel[p.quiet]}` + (p.quietUntil ? ` ถึง ${time(p.quietUntil)}` : '') : undefined;
  return { online, text: parts.join(' · '), quiet };
}

// ---- my status, shared by every part of the app ----

let current: MyStatus = { mode: '' };
const listeners = new Set<(s: MyStatus) => void>();
let started = false;

function setCurrent(s: MyStatus) {
  current = { mode: s.mode ?? '', until: s.until ?? undefined, auto: s.auto };
  for (const l of listeners) l(current);
}

export function refreshMyStatus(): Promise<void> {
  return request<MyStatus>('GET', '/api/v1/me/status')
    .then(setCurrent)
    .catch(() => undefined);
}

/** Keeps my status current: on load, from my other tabs and devices, and each minute (meeting rooms). */
export function startMyStatusSync(): void {
  if (started) return;
  started = true;
  void refreshMyStatus();
  subscribe((ev) => {
    if (ev.type === 'status.updated') setCurrent(ev.data as MyStatus);
    else if (ev.type === 'hello') void refreshMyStatus();
  });
  window.setInterval(() => void refreshMyStatus(), 60_000);
}

/** Should this app stay silent right now? */
export function isQuietNow(): boolean {
  return quietNow(current, Date.now());
}

export async function setMyStatus(mode: QuietMode, until?: number): Promise<MyStatus> {
  const s = await request<MyStatus>('PUT', '/api/v1/me/status', {
    mode,
    until: mode ? (until ?? null) : null,
  });
  setCurrent(s);
  return current;
}

export function useMyStatus(): MyStatus {
  const [s, setS] = useState(current);
  useEffect(() => {
    startMyStatusSync();
    listeners.add(setS);
    setS(current);
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}
