import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Forward, X } from 'lucide-react';
import { chat, type Message } from '../lib/api';
import { formatTime } from '../lib/time';
import { saveBlob } from '../lib/download';

// Chat pictures: one shared cache, a grid for pictures sent together, and a
// full-screen viewer that swipes through every picture in the chat (like LINE).

const cache = new Map<string, Promise<string>>();
const MAX_CACHED = 80;

/** A chat picture as an object URL, fetched once and shared by every view. */
export function photoUrl(fileId: string): Promise<string> {
  let p = cache.get(fileId);
  if (!p) {
    p = chat.fileBlob(fileId).then((b) => URL.createObjectURL(b));
    p.catch(() => cache.delete(fileId));
    cache.set(fileId, p);
    if (cache.size > MAX_CACHED) {
      const [oldest, op] = cache.entries().next().value as [string, Promise<string>];
      cache.delete(oldest);
      void op.then((u) => URL.revokeObjectURL(u)).catch(() => undefined);
    }
  }
  return p;
}

export function usePhoto(fileId: string | undefined): string {
  const [url, setUrl] = useState('');
  useEffect(() => {
    setUrl('');
    if (!fileId) return;
    let live = true;
    photoUrl(fileId)
      .then((u) => live && setUrl(u))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [fileId]);
  return url;
}

/** Pictures in a chat that the viewer can show. */
export function isPhoto(m: Message): boolean {
  return m.type === 'image' && !m.recalled && !!m.file;
}

/** Pictures one person sent together (within 2 minutes, nothing in between) form a set. */
export function photoSets(msgs: Message[]): { sets: Map<string, Message[]>; inSet: Set<string> } {
  const sets = new Map<string, Message[]>();
  const inSet = new Set<string>();
  let cur: Message[] = [];
  const flush = () => {
    if (cur.length >= 2) {
      sets.set(cur[0].id, cur);
      for (const m of cur.slice(1)) inSet.add(m.id);
    }
    cur = [];
  };
  for (const m of msgs) {
    const prev = cur[cur.length - 1];
    const joins =
      prev && isPhoto(m) && !m.replyTo && !m.forwardedFrom && m.senderId === prev.senderId && m.createdAt - prev.createdAt < 120_000 && new Date(m.createdAt).toDateString() === new Date(prev.createdAt).toDateString();
    if (joins) cur.push(m);
    else {
      flush();
      if (isPhoto(m) && !m.replyTo && !m.forwardedFrom) cur = [m];
    }
  }
  flush();
  return { sets, inSet };
}

/** A set of pictures as one grid in a single bubble. */
export function PhotoGrid({ items, onOpen }: { items: Message[]; onOpen: (msgId: string) => void }) {
  const shown = items.slice(0, 6);
  const extra = items.length - shown.length;
  return (
    <div className={'photo-grid n' + Math.min(items.length, 6)}>
      {shown.map((m, i) => (
        <GridTile key={m.id} m={m} more={i === shown.length - 1 && extra > 0 ? extra : 0} onOpen={() => onOpen(m.id)} />
      ))}
    </div>
  );
}

function GridTile({ m, more, onOpen }: { m: Message; more: number; onOpen: () => void }) {
  const url = usePhoto(m.file?.id);
  return (
    <button type="button" className="photo-tile" onClick={onOpen} aria-label={more ? `ดูรูปอีก ${more} รูป` : 'ดูรูป ' + (m.file?.name ?? '')}>
      {url ? <img src={url} alt="" /> : <span className="photo-wait" />}
      {more > 0 && <span className="photo-more">+{more}</span>}
    </button>
  );
}

/** Full-screen pictures: swipe or arrows to move, save, forward. */
export function PhotoViewer({ items, start, onClose, onForward }: { items: Message[]; start: string; onClose: () => void; onForward?: (m: Message) => void }) {
  const [index, setIndex] = useState(() => Math.max(0, items.findIndex((m) => m.id === start)));
  const m = items[Math.min(index, items.length - 1)];
  const url = usePhoto(m?.file?.id);
  const [busy, setBusy] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const go = useCallback((d: number) => setIndex((i) => Math.min(items.length - 1, Math.max(0, i + d))), [items.length]);

  useEffect(() => {
    // Load the neighbours so swiping feels instant.
    for (const d of [-1, 1]) {
      const n = items[index + d];
      if (n?.file) void photoUrl(n.file.id).catch(() => undefined);
    }
  }, [index, items]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [go, onClose]);

  if (!m) return null;
  return (
    <div
      className="photo-viewer"
      role="dialog"
      aria-label="ดูรูป"
      onPointerDown={(e) => (touch.current = { x: e.clientX, y: e.clientY })}
      onPointerUp={(e) => {
        const t = touch.current;
        touch.current = null;
        if (!t) return;
        const dx = e.clientX - t.x;
        const dy = e.clientY - t.y;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
        else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) onClose(); // swipe down to close
      }}
    >
      <header className="photo-top">
        <button type="button" className="photo-btn" aria-label="ปิด" onClick={onClose}>
          <X size={22} aria-hidden />
        </button>
        <span className="photo-title">
          <strong>{m.senderName}</strong>
          <span>
            {formatTime(m.createdAt)} · {index + 1}/{items.length}
          </span>
        </span>
        {onForward && (
          <button type="button" className="photo-btn" aria-label="ส่งต่อรูปนี้" onClick={() => onForward(m)}>
            <Forward size={20} aria-hidden />
          </button>
        )}
        <button
          type="button"
          className="photo-btn"
          aria-label="บันทึกรูป"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            chat
              .fileBlob(m.file!.id)
              .then((b) => saveBlob(b, m.file!.name))
              .catch(() => undefined)
              .finally(() => setBusy(false));
          }}
        >
          <Download size={20} aria-hidden />
        </button>
      </header>
      <div className="photo-stage">{url ? <img src={url} alt={m.file?.name ?? ''} draggable={false} /> : <span className="spinner" />}</div>
      {index > 0 && (
        <button type="button" className="photo-nav prev" aria-label="รูปก่อนหน้า" onClick={() => go(-1)}>
          <ChevronLeft size={28} aria-hidden />
        </button>
      )}
      {index < items.length - 1 && (
        <button type="button" className="photo-nav next" aria-label="รูปถัดไป" onClick={() => go(1)}>
          <ChevronRight size={28} aria-hidden />
        </button>
      )}
    </div>
  );
}
