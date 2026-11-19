// Browser notifications (Web Push), the unread count in the tab title and a
// short sound for new messages while the page is open.

import { request } from './api';

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function pushPermission(): NotificationPermission | 'unsupported' {
  return pushSupported() ? Notification.permission : 'unsupported';
}

function keyBytes(b64: string): Uint8Array {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function subscribe(): Promise<void> {
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { publicKey } = await request<{ publicKey: string }>('GET', '/api/v1/push/web/key');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) as BufferSource });
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await request<null>('POST', '/api/v1/push/web', { endpoint: j.endpoint, keys: j.keys });
}

/** Asks for permission (must follow a click) and subscribes this browser. */
export async function enablePush(): Promise<boolean> {
  if (!pushSupported()) return false;
  const p = await Notification.requestPermission();
  if (p !== 'granted') return false;
  await subscribe();
  return true;
}

/** On each start: keep this browser's subscription linked to the current sign-in. */
export function refreshPush(): void {
  if (pushPermission() === 'granted') void subscribe().catch(() => undefined);
}

let audio: AudioContext | null = null;
/** A short two-note sound (louder pattern for DING). */
export function playDing(urgent = false): void {
  try {
    audio ??= new AudioContext();
    const ctx = audio;
    const notes = urgent ? [988, 784, 988, 784] : [880, 1175];
    notes.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      o.type = 'sine';
      const t = ctx.currentTime + i * 0.14;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.14);
    });
  } catch {
    /* no audio: fine */
  }
}

export function setUnreadTitle(n: number): void {
  const base = 'SCP Talk';
  document.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${base}` : base;
}
