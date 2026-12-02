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

export type AlertSoundKind = 'chat' | 'ding' | 'ai' | 'notify';

/** Distinct sound patterns for chat, urgent DING, AI replies, and hospital system notifications. */
export function playAlertSound(kind: AlertSoundKind = 'chat'): void {
  try {
    audio ??= new AudioContext();
    const ctx = audio;
    const patterns: Record<AlertSoundKind, { notes: number[]; step: number; dur: number; gain: number; wave: OscillatorType }> = {
      chat: { notes: [880, 1175], step: 0.13, dur: 0.12, gain: 0.16, wave: 'sine' },
      ding: { notes: [988, 784, 988, 784, 1175], step: 0.13, dur: 0.12, gain: 0.24, wave: 'triangle' },
      ai: { notes: [659, 880, 1318], step: 0.11, dur: 0.13, gain: 0.15, wave: 'sine' },
      notify: { notes: [784, 1046, 1318], step: 0.13, dur: 0.15, gain: 0.2, wave: 'sine' },
    };
    const p = patterns[kind] ?? patterns.chat;
    p.notes.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      o.type = p.wave;
      const t = ctx.currentTime + i * p.step;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(p.gain, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + p.dur);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + p.dur + 0.01);
    });
  } catch {
    /* no audio: fine */
  }
}

/** A short two-note sound (louder pattern for DING). */
export function playDing(urgent = false): void {
  playAlertSound(urgent ? 'ding' : 'chat');
}

/** Shows a native Windows/Android OS notification when the tab is minimized or in the background. */
export function showDesktopNotification(opts: { title: string; body: string; tag?: string; urgent?: boolean; onClick?: () => void }): void {
  try {
    if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(opts.title, {
      body: opts.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: opts.tag,
      requireInteraction: !!opts.urgent,
    });
    n.onclick = () => {
      window.focus();
      opts.onClick?.();
      n.close();
    };
  } catch {
    /* ignore if blocked by browser */
  }
}

export function setUnreadTitle(n: number): void {
  const base = 'SCP Talk';
  document.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${base}` : base;
}
