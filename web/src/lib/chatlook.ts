import { useEffect, useState } from 'react';
import { authedFetch, chat, request, type Presence } from './api';

// Chat backgrounds each person chooses (for all chats or one chat), saved with
// the account so every device shows the same.

export type LookKey = 'auto' | 'soft' | 'white' | 'pink' | 'sky' | 'mint' | 'brand' | 'dark' | 'image';

export const PRESETS: { key: Exclude<LookKey, 'image'>; label: string; css: string; dark?: boolean }[] = [
  { key: 'auto', label: 'ตามโหมดเครื่อง (เริ่มต้น)', css: 'linear-gradient(135deg, #fdf7fb 0%, #fdf7fb 50%, #1d1b23 50%, #1d1b23 100%)' },
  { key: 'soft', label: 'นุ่มตา', css: 'linear-gradient(180deg, #fdf7fb 0%, #f6f3fb 100%)' },
  { key: 'white', label: 'ขาว', css: '#ffffff' },
  { key: 'pink', label: 'ชมพูอ่อน', css: '#fde8f2' },
  { key: 'sky', label: 'ฟ้าอ่อน', css: '#e6f4fb' },
  { key: 'mint', label: 'เขียวมิ้นต์', css: '#e3f6ee' },
  { key: 'brand', label: 'ไล่สีโลโก้', css: 'linear-gradient(160deg, #fde3f0 0%, #e2f4fb 55%, #e6f7e4 100%)' },
  { key: 'dark', label: 'มืด', css: '#1d1b23', dark: true },
];

export interface Look {
  bg: LookKey;
  image?: string; // file id when bg = image
}
export interface ChatPrefs {
  all?: Look;
  conv?: Record<string, Look>;
}

let cache: Promise<ChatPrefs> | null = null;
const listeners = new Set<(p: ChatPrefs) => void>();

export function loadPrefs(): Promise<ChatPrefs> {
  if (!cache) {
    cache = request<ChatPrefs>('GET', '/api/v1/me/chat-prefs').catch(() => ({}));
  }
  return cache;
}

export async function savePrefs(p: ChatPrefs): Promise<void> {
  const saved = await request<ChatPrefs>('PUT', '/api/v1/me/chat-prefs', p);
  cache = Promise.resolve(saved);
  listeners.forEach((l) => l(saved));
}

export async function uploadBackground(file: File): Promise<string> {
  const resp = await authedFetch('/api/v1/me/chat-background', { method: 'POST', headers: { 'Content-Type': file.type || 'image/jpeg' }, body: file });
  if (!resp.ok) throw new Error((await resp.json().catch(() => null))?.error?.message ?? 'อัปโหลดไม่สำเร็จ');
  return ((await resp.json()) as { fileId: string }).fileId;
}

const imageCache = new Map<string, Promise<string>>();
function imageUrl(id: string): Promise<string> {
  let p = imageCache.get(id);
  if (!p) {
    p = chat.fileBlob(id).then((b) => URL.createObjectURL(b));
    p.catch(() => imageCache.delete(id));
    imageCache.set(id, p);
  }
  return p;
}

/** The background for one chat: its own choice, else the "all chats" one. */
export function useChatLook(convId: string): { background: string; dark: boolean; prefs: ChatPrefs } {
  const [prefs, setPrefs] = useState<ChatPrefs>({});
  const [img, setImg] = useState('');
  useEffect(() => {
    let live = true;
    void loadPrefs().then((p) => live && setPrefs(p));
    const l = (p: ChatPrefs) => setPrefs(p);
    listeners.add(l);
    return () => {
      live = false;
      listeners.delete(l);
    };
  }, []);
  const sysDark = useSystemDark();
  const look = prefs.conv?.[convId] ?? prefs.all ?? { bg: 'auto' };
  useEffect(() => {
    setImg('');
    if (look.bg === 'image' && look.image) {
      let live = true;
      void imageUrl(look.image)
        .then((u) => live && setImg(u))
        .catch(() => undefined);
      return () => {
        live = false;
      };
    }
  }, [look.bg, look.image]);
  const soft = PRESETS[1];
  if (look.bg === 'image') return { background: img ? `center / cover no-repeat url("${img}")` : soft.css, dark: false, prefs };
  const key = look.bg === 'auto' ? (sysDark ? 'dark' : 'soft') : look.bg;
  const preset = PRESETS.find((p) => p.key === key) ?? soft;
  return { background: preset.css, dark: !!preset.dark, prefs };
}

/** Whether the device is in dark mode (follows changes live). */
export function useSystemDark(): boolean {
  const q = '(prefers-color-scheme: dark)';
  const [dark, setDark] = useState(() => typeof matchMedia === 'function' && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(q);
    const on = () => setDark(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return dark;
}

/** Duty / online status of people, refreshed every minute. */
export function usePresence(ids: string[]): Record<string, Presence> {
  const [map, setMap] = useState<Record<string, Presence>>({});
  const key = [...ids].sort().join(',');
  useEffect(() => {
    if (!key) return;
    let live = true;
    const load = () =>
      request<Record<string, Presence>>('GET', '/api/v1/presence?ids=' + encodeURIComponent(key))
        .then((m) => live && setMap(m))
        .catch(() => undefined);
    void load();
    const t = window.setInterval(load, 60_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [key]);
  return map;
}

export const presenceLabel: Record<Presence['status'], string> = {
  on_duty: 'กำลังปฏิบัติงาน',
  off_duty: 'นอกเวลางาน',
  online: 'ออนไลน์',
  offline: 'ออฟไลน์',
};
