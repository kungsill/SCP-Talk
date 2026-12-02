import { useEffect, useState } from 'react';
import { authedFetch, chat, request, type Presence } from './api';

// Per-user app theme & chat backgrounds, saved with the user account
// (/api/v1/me/chat-prefs) and cached in localStorage for instant startup.

export type LookKey =
  | 'auto'
  | 'white'
  | 'soft'
  | 'pink'
  | 'sky'
  | 'mint'
  | 'lavender'
  | 'warm'
  | 'brand'
  | 'avatar'
  | 'wallpaper-sakura'
  | 'wallpaper-aurora'
  | 'wallpaper-sky'
  | 'wallpaper-nature'
  | 'dark'
  | 'image';

export interface ThemePreset {
  key: Exclude<LookKey, 'image'>;
  label: string;
  desc?: string;
  css: string;
  bg?: string;
  surface?: string;
  surface2?: string;
  border?: string;
  brand?: string;
  brandStrong?: string;
  dark?: boolean;
  group?: 'color' | 'wallpaper' | 'special';
}

const SAKURA_WALLPAPER =
  'radial-gradient(circle at 15% 20%, rgba(255, 182, 219, 0.55) 0%, transparent 45%), radial-gradient(circle at 85% 15%, rgba(255, 205, 232, 0.6) 0%, transparent 50%), radial-gradient(circle at 75% 80%, rgba(244, 114, 182, 0.35) 0%, transparent 55%), linear-gradient(160deg, #fff5fa 0%, #ffe4f2 50%, #fce7f3 100%)';

const AURORA_WALLPAPER =
  'radial-gradient(circle at 12% 18%, rgba(167, 243, 208, 0.65) 0%, transparent 48%), radial-gradient(circle at 88% 22%, rgba(196, 181, 253, 0.65) 0%, transparent 52%), radial-gradient(circle at 50% 85%, rgba(251, 207, 232, 0.65) 0%, transparent 55%), linear-gradient(145deg, #f0fdf4 0%, #eff6ff 50%, #fdf4ff 100%)';

const SKY_WALLPAPER =
  'radial-gradient(circle at 20% 20%, rgba(255, 255, 255, 0.9) 0%, transparent 40%), radial-gradient(circle at 80% 30%, rgba(186, 230, 253, 0.75) 0%, transparent 50%), radial-gradient(circle at 40% 80%, rgba(125, 211, 252, 0.45) 0%, transparent 55%), linear-gradient(180deg, #e0f2fe 0%, #f0f9ff 65%, #ffffff 100%)';

const NATURE_WALLPAPER =
  'radial-gradient(circle at 18% 22%, rgba(187, 247, 208, 0.7) 0%, transparent 48%), radial-gradient(circle at 82% 75%, rgba(153, 246, 228, 0.6) 0%, transparent 50%), linear-gradient(160deg, #ecfdf5 0%, #f0fdf4 55%, #f7fee7 100%)';

export const PRESETS: ThemePreset[] = [
  {
    key: 'white',
    label: 'ขาวสะอาด (ค่าเริ่มต้น)',
    desc: 'พื้นหลังสีขาวสว่าง สดใส อ่านง่ายสบายตา',
    css: '#ffffff',
    bg: '#f8f9fc',
    surface: '#ffffff',
    surface2: '#f1f3f8',
    border: '#e3e6ef',
    brand: '#c2257a',
    brandStrong: '#a11c64',
    group: 'color',
  },
  {
    key: 'soft',
    label: 'ชมพูพาสเทล นุ่มตา',
    desc: 'ขาวอมชมพูอ่อนๆ นุ่มนวล',
    css: 'linear-gradient(180deg, #fffafd 0%, #f9f5fb 100%)',
    bg: '#faf6f9',
    surface: '#ffffff',
    surface2: '#f4edf3',
    border: '#eadfe8',
    brand: '#c2257a',
    brandStrong: '#a11c64',
    group: 'color',
  },
  {
    key: 'pink',
    label: 'ชมพูสดใส รพ.สีชมพู',
    desc: 'โทนชมพูหวานสดใส เอกลักษณ์โรงพยาบาล',
    css: 'linear-gradient(160deg, #fff0f7 0%, #fde8f2 100%)',
    bg: '#fdf2f8',
    surface: '#ffffff',
    surface2: '#fce7f3',
    border: '#f9a8d4',
    brand: '#db2777',
    brandStrong: '#be185d',
    group: 'color',
  },
  {
    key: 'sky',
    label: 'ฟ้าสดใส สบายตา',
    desc: 'โทนสีฟ้าคลีน สดชื่น ผ่อนคลาย',
    css: 'linear-gradient(160deg, #f0f9ff 0%, #e0f2fe 100%)',
    bg: '#f0f9ff',
    surface: '#ffffff',
    surface2: '#e0f2fe',
    border: '#bae6fd',
    brand: '#0284c7',
    brandStrong: '#0369a1',
    group: 'color',
  },
  {
    key: 'mint',
    label: 'เขียวมิ้นต์ สดชื่น',
    desc: 'โทนสีเขียวธรรมชาติ สบายสายตา',
    css: 'linear-gradient(160deg, #ecfdf5 0%, #d1fae5 100%)',
    bg: '#f0fdf4',
    surface: '#ffffff',
    surface2: '#dcfce7',
    border: '#a7f3d0',
    brand: '#059669',
    brandStrong: '#047857',
    group: 'color',
  },
  {
    key: 'lavender',
    label: 'ม่วงลาเวนเดอร์',
    desc: 'โทนสีม่วงพาสเทล ทันสมัย',
    css: 'linear-gradient(160deg, #faf5ff 0%, #f3e8ff 100%)',
    bg: '#faf5ff',
    surface: '#ffffff',
    surface2: '#f3e8ff',
    border: '#ddd6fe',
    brand: '#7c3aed',
    brandStrong: '#6d28d9',
    group: 'color',
  },
  {
    key: 'warm',
    label: 'ครีมอุ่น สบายตา',
    desc: 'โทนสีครีมพีช ถนอมสายตาเวลาอ่านนานๆ',
    css: 'linear-gradient(160deg, #fffbeb 0%, #fef3c7 100%)',
    bg: '#fffdf7',
    surface: '#ffffff',
    surface2: '#fef3c7',
    border: '#fde68a',
    brand: '#d97706',
    brandStrong: '#b45309',
    group: 'color',
  },
  {
    key: 'brand',
    label: 'ไล่สีพาสเทลสดใส',
    desc: 'ไล่เฉดสีชมพู-ฟ้า-มิ้นต์ ตามโลโก้ SCP Talk',
    css: 'linear-gradient(160deg, #fde3f0 0%, #e2f4fb 55%, #e6f7e4 100%)',
    bg: '#f8fafc',
    surface: '#ffffff',
    surface2: '#f1f5f9',
    border: '#e2e8f0',
    brand: '#c2257a',
    brandStrong: '#a11c64',
    group: 'wallpaper',
  },
  {
    key: 'wallpaper-sakura',
    label: 'ลวดลาย ซากุระสีชมพู',
    desc: 'พื้นหลังลวดลายดอกซากุระสว่างสดใส',
    css: SAKURA_WALLPAPER,
    bg: '#fff5fa',
    surface: '#ffffff',
    surface2: '#fce7f3',
    border: '#fbcfe8',
    brand: '#db2777',
    brandStrong: '#be185d',
    group: 'wallpaper',
  },
  {
    key: 'wallpaper-aurora',
    label: 'ลวดลาย แสงเหนือพาสเทล',
    desc: 'พื้นหลังไล่แสงสีพาสเทล มิ้นต์-ลาเวนเดอร์-ชมพู',
    css: AURORA_WALLPAPER,
    bg: '#f8fafc',
    surface: '#ffffff',
    surface2: '#f1f5f9',
    border: '#e2e8f0',
    brand: '#9333ea',
    brandStrong: '#7e22ce',
    group: 'wallpaper',
  },
  {
    key: 'wallpaper-sky',
    label: 'ลวดลาย ท้องฟ้าสดใส',
    desc: 'พื้นหลังท้องฟ้าและปุยเมฆสีขาวสะอาด',
    css: SKY_WALLPAPER,
    bg: '#f0f9ff',
    surface: '#ffffff',
    surface2: '#e0f2fe',
    border: '#bae6fd',
    brand: '#0284c7',
    brandStrong: '#0369a1',
    group: 'wallpaper',
  },
  {
    key: 'wallpaper-nature',
    label: 'ลวดลาย ธรรมชาติสีเขียว',
    desc: 'พื้นหลังใบไม้และแสงแดดอ่อนยามเช้า',
    css: NATURE_WALLPAPER,
    bg: '#f0fdf4',
    surface: '#ffffff',
    surface2: '#dcfce7',
    border: '#bbf7d0',
    brand: '#059669',
    brandStrong: '#047857',
    group: 'wallpaper',
  },
  {
    key: 'avatar',
    label: 'ปรับตามรูปโปรไฟล์ของฉัน',
    desc: 'ดึงโทนสีและภาพพื้นหลังแบบเบลอนุ่มๆ จากรูปโปรไฟล์ของคุณ',
    css: 'linear-gradient(135deg, #fce7f3 0%, #e0f2fe 50%, #dcfce7 100%)',
    bg: '#f8f9fc',
    surface: '#ffffff',
    surface2: '#f1f5f9',
    border: '#e2e8f0',
    brand: '#c2257a',
    brandStrong: '#a11c64',
    group: 'special',
  },
  {
    key: 'dark',
    label: 'โหมดมืด (กลางคืน)',
    desc: 'พื้นหลังสีเข้มสำหรับใช้งานในที่แสงน้อย',
    css: '#1d1b23',
    dark: true,
    group: 'special',
  },
  {
    key: 'auto',
    label: 'ขาวมาตรฐาน',
    desc: 'โทนสว่างมาตรฐานของระบบ',
    css: '#ffffff',
    bg: '#f8f9fc',
    surface: '#ffffff',
    surface2: '#f1f3f8',
    border: '#e3e6ef',
    brand: '#c2257a',
    brandStrong: '#a11c64',
    group: 'special',
  },
];

export interface Look {
  bg: LookKey;
  image?: string; // file id when bg = image
}
export interface ChatPrefs {
  app?: Look;
  all?: Look;
  conv?: Record<string, Look>;
}

const LOCAL_APP_LOOK_KEY = 'scptalk.appLook';

function readCachedAppLook(): Look | null {
  try {
    const raw = localStorage.getItem(LOCAL_APP_LOOK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Look;
    if (parsed && typeof parsed.bg === 'string') return parsed;
  } catch {
    /* ignore */
  }
  return null;
}

function writeCachedAppLook(look: Look | undefined) {
  try {
    if (!look) localStorage.removeItem(LOCAL_APP_LOOK_KEY);
    else localStorage.setItem(LOCAL_APP_LOOK_KEY, JSON.stringify(look));
  } catch {
    /* ignore */
  }
}

let cache: Promise<ChatPrefs> | null = null;
const listeners = new Set<(p: ChatPrefs) => void>();

export function loadPrefs(): Promise<ChatPrefs> {
  if (!cache) {
    cache = request<ChatPrefs>('GET', '/api/v1/me/chat-prefs')
      .then((p) => {
        if (p?.app) writeCachedAppLook(p.app);
        return p ?? {};
      })
      .catch(() => ({}));
  }
  return cache;
}

export async function savePrefs(p: ChatPrefs): Promise<void> {
  if (p.app) writeCachedAppLook(p.app);
  const saved = await request<ChatPrefs>('PUT', '/api/v1/me/chat-prefs', p);
  cache = Promise.resolve(saved);
  listeners.forEach((l) => l(saved));
}

export async function uploadBackground(file: File): Promise<string> {
  const resp = await authedFetch('/api/v1/me/chat-background', {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'image/jpeg' },
    body: file,
  });
  if (!resp.ok) throw new Error((await resp.json().catch(() => null))?.error?.message ?? 'อัปโหลดไม่สำเร็จ');
  return ((await resp.json()) as { fileId: string }).fileId;
}

const imageCache = new Map<string, Promise<string>>();
export function imageUrl(id: string): Promise<string> {
  let p = imageCache.get(id);
  if (!p) {
    p = chat.fileBlob(id).then((b) => URL.createObjectURL(b));
    p.catch(() => imageCache.delete(id));
    imageCache.set(id, p);
  }
  return p;
}

/** Extract a pleasant vibrant accent color and soft background tint from an image URL. */
async function extractAvatarPalette(blobUrl: string): Promise<{ brand: string; brandStrong: string; bg: string; surface2: string; border: string } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let rSum = 0,
          gSum = 0,
          bSum = 0,
          wSum = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i],
            g = data[i + 1],
            b = data[i + 2],
            a = data[i + 3];
          if (a < 128) continue;
          const max = Math.max(r, g, b),
            min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          const lum = (r + g + b) / 3;
          // Prefer colorful mid-tone pixels
          const weight = sat * 3 + (lum > 40 && lum < 220 ? 1 : 0.2);
          rSum += r * weight;
          gSum += g * weight;
          bSum += b * weight;
          wSum += weight;
        }
        if (wSum === 0) return resolve(null);
        let r = Math.round(rSum / wSum);
        let g = Math.round(gSum / wSum);
        let b = Math.round(bSum / wSum);
        // Ensure good contrast against white text for brand buttons
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum > 175) {
          r = Math.round(r * 0.72);
          g = Math.round(g * 0.72);
          b = Math.round(b * 0.72);
        } else if (lum < 55) {
          r = Math.min(220, r + 55);
          g = Math.min(220, g + 55);
          b = Math.min(220, b + 55);
        }
        const brand = `rgb(${r}, ${g}, ${b})`;
        const brandStrong = `rgb(${Math.round(r * 0.84)}, ${Math.round(g * 0.84)}, ${Math.round(b * 0.84)})`;
        const bg = `rgb(${Math.round(255 - (255 - r) * 0.08)}, ${Math.round(255 - (255 - g) * 0.08)}, ${Math.round(255 - (255 - b) * 0.08)})`;
        const surface2 = `rgb(${Math.round(255 - (255 - r) * 0.14)}, ${Math.round(255 - (255 - g) * 0.14)}, ${Math.round(255 - (255 - b) * 0.14)})`;
        const border = `rgb(${Math.round(255 - (255 - r) * 0.24)}, ${Math.round(255 - (255 - g) * 0.24)}, ${Math.round(255 - (255 - b) * 0.24)})`;
        resolve({ brand, brandStrong, bg, surface2, border });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = blobUrl;
  });
}

/**
 * App-wide theme & background hook used by Layout and MePage.
 * Defaults to clean, bright white ('white') so the app never turns dark unless the user explicitly selects 'dark'.
 */
export function useAppTheme(avatarFileId?: string | null): {
  look: Look;
  prefs: ChatPrefs;
  customImageUrl: string;
  setAppLook: (next: Look, applyToChats?: boolean) => Promise<void>;
} {
  const [prefs, setPrefs] = useState<ChatPrefs>(() => {
    const cached = readCachedAppLook();
    return cached ? { app: cached } : {};
  });
  const [customImageUrl, setCustomImageUrl] = useState('');
  const [avatarPalette, setAvatarPalette] = useState<{
    brand: string;
    brandStrong: string;
    bg: string;
    surface2: string;
    border: string;
  } | null>(null);

  useEffect(() => {
    let live = true;
    void loadPrefs().then((p) => {
      if (live) setPrefs(p);
    });
    const l = (p: ChatPrefs) => setPrefs(p);
    listeners.add(l);
    return () => {
      live = false;
      listeners.delete(l);
    };
  }, []);

  // Resolve effective app look: user's `app` choice, or non-auto `all` choice, defaulting to bright 'white'
  const rawLook: Look =
    prefs.app ??
    (prefs.all && prefs.all.bg !== 'auto' ? prefs.all : { bg: 'white' });
  const effectiveKey: LookKey = rawLook.bg === 'auto' ? 'white' : rawLook.bg;
  const look: Look = { ...rawLook, bg: effectiveKey };

  useEffect(() => {
    let live = true;
    setCustomImageUrl('');
    setAvatarPalette(null);
    if (look.bg === 'image' && look.image) {
      void imageUrl(look.image)
        .then((u) => {
          if (live) setCustomImageUrl(u);
        })
        .catch(() => undefined);
    } else if (look.bg === 'avatar' && avatarFileId) {
      void imageUrl(avatarFileId)
        .then(async (u) => {
          if (!live) return;
          setCustomImageUrl(u);
          const pal = await extractAvatarPalette(u);
          if (live && pal) setAvatarPalette(pal);
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [look.bg, look.image, avatarFileId]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const preset = PRESETS.find((p) => p.key === look.bg) ?? PRESETS[0];

    if (look.bg === 'dark') {
      root.dataset.theme = 'dark';
      delete root.dataset.wallpaper;
      root.style.removeProperty('--bg');
      root.style.removeProperty('--surface');
      root.style.removeProperty('--surface-2');
      root.style.removeProperty('--border');
      root.style.removeProperty('--brand');
      root.style.removeProperty('--brand-strong');
      root.style.removeProperty('--accent');
      root.style.removeProperty('--app-wallpaper');
      return;
    }

    root.dataset.theme = 'light';
    const pal = look.bg === 'avatar' && avatarPalette ? avatarPalette : preset;
    root.style.setProperty('--bg', pal.bg ?? '#f8f9fc');
    root.style.setProperty('--surface', preset.surface ?? '#ffffff');
    root.style.setProperty('--surface-2', pal.surface2 ?? '#f1f3f8');
    root.style.setProperty('--border', pal.border ?? '#e3e6ef');
    root.style.setProperty('--brand', pal.brand ?? '#c2257a');
    root.style.setProperty('--brand-strong', pal.brandStrong ?? '#a11c64');
    root.style.setProperty('--accent', pal.brand ?? '#c2257a');

    if (look.bg === 'image' && customImageUrl) {
      root.dataset.wallpaper = 'photo';
      root.style.setProperty('--app-wallpaper', `center / cover no-repeat url("${customImageUrl}")`);
    } else if (look.bg === 'avatar' && customImageUrl) {
      root.dataset.wallpaper = 'avatar';
      root.style.setProperty('--app-wallpaper', `center / cover no-repeat url("${customImageUrl}")`);
    } else if (look.bg.startsWith('wallpaper-') || look.bg === 'brand') {
      root.dataset.wallpaper = 'pattern';
      root.style.setProperty('--app-wallpaper', preset.css);
    } else {
      delete root.dataset.wallpaper;
      root.style.removeProperty('--app-wallpaper');
    }
  }, [look.bg, customImageUrl, avatarPalette]);

  async function setAppLook(next: Look, applyToChats = true) {
    const nextPrefs: ChatPrefs = {
      ...prefs,
      app: next,
      ...(applyToChats ? { all: next } : {}),
    };
    setPrefs(nextPrefs);
    writeCachedAppLook(next);
    await savePrefs(nextPrefs);
  }

  return { look, prefs, customImageUrl, setAppLook };
}

/** The background for one chat: its own choice, else the "all chats" or app theme one (defaulting to bright white/soft). */
export function useChatLook(convId: string): { background: string; dark: boolean; prefs: ChatPrefs } {
  const [prefs, setPrefs] = useState<ChatPrefs>(() => {
    const cached = readCachedAppLook();
    return cached ? { app: cached } : {};
  });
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
  const look = prefs.conv?.[convId] ?? prefs.all ?? prefs.app ?? { bg: 'white' };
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
  const white = PRESETS[0];
  if (look.bg === 'image') return { background: img ? `center / cover no-repeat url("${img}")` : white.css, dark: false, prefs };
  // Never auto-force dark mode from OS; only use dark when user explicitly chose 'dark'
  const key = look.bg === 'auto' ? (prefs.app?.bg === 'dark' ? 'dark' : 'white') : look.bg;
  const preset = PRESETS.find((p) => p.key === key) ?? white;
  return { background: preset.css, dark: !!preset.dark, prefs };
}

/** Whether the user explicitly enabled dark mode. */
export function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark');
  useEffect(() => {
    const l = (p: ChatPrefs) => setDark(p.app?.bg === 'dark');
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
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

