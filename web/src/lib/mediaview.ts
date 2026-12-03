import type { Message } from './api';

// What the full-screen viewer shows: pictures and videos of a chat, in order.

export function isPhoto(m: Message): boolean {
  return m.type === 'image' && !m.recalled && !!m.file;
}

/** A video file (not a voice note: older ones were stored as video/webm). */
export function isVideo(m: Message): boolean {
  return m.type === 'file' && !m.recalled && !!m.file && m.file.mime.startsWith('video/') && !m.file.name.startsWith('ข้อความเสียง-');
}

export function isMedia(m: Message): boolean {
  return isPhoto(m) || isVideo(m);
}

/** The thumbnails to show around `index`: [from, to), at most 2 × radius + 1. */
export function stripRange(index: number, count: number, radius: number): [number, number] {
  const n = Math.min(count, 2 * radius + 1);
  const from = Math.min(Math.max(0, index - radius), count - n);
  return [from, from + n];
}
