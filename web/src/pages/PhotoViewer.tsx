import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Forward, X, ZoomIn, ZoomOut } from 'lucide-react';
import { chat, type Message } from '../lib/api';
import { formatTime } from '../lib/time';
import { saveBlob } from '../lib/download';
import { contentSize, FIT, MAX_ZOOM, panBy, zoomAt, type View } from '../lib/photozoom';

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

/** Full-screen pictures: swipe or arrows to move, zoom (wheel, pinch, double-click, buttons), save, forward. */
export function PhotoViewer({ items, start, onClose, onForward }: { items: Message[]; start: string; onClose: () => void; onForward?: (m: Message) => void }) {
  const [index, setIndex] = useState(() => Math.max(0, items.findIndex((m) => m.id === start)));
  const m = items[Math.min(index, items.length - 1)];
  const url = usePhoto(m?.file?.id);
  const [busy, setBusy] = useState(false);
  const [view, setViewState] = useState<View>(FIT);
  const viewRef = useRef<View>(FIT);
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  // Fingers or the mouse on the picture, and where the gesture started.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ x: number; y: number; dist: number; view: View; pinched: boolean } | null>(null);

  const setView = useCallback((v: View) => {
    viewRef.current = v;
    setViewState(v);
  }, []);
  const go = useCallback((d: number) => setIndex((i) => Math.min(items.length - 1, Math.max(0, i + d))), [items.length]);

  /** Stage and fitted-picture size, and a screen point as an offset from the stage centre. */
  const measure = useCallback(() => {
    const r = stage.current?.getBoundingClientRect();
    const size = contentSize(r?.width ?? 0, r?.height ?? 0, img.current?.naturalWidth ?? 0, img.current?.naturalHeight ?? 0);
    const from = (x: number, y: number) => ({ x: x - (r ? r.left + r.width / 2 : 0), y: y - (r ? r.top + r.height / 2 : 0) });
    return { size, from };
  }, []);
  const zoomBy = useCallback(
    (factor: number, at?: { x: number; y: number }) => {
      const { size, from } = measure();
      const v = viewRef.current;
      setView(zoomAt(v, v.scale * factor, at ? from(at.x, at.y) : { x: 0, y: 0 }, size));
    },
    [measure, setView],
  );

  useEffect(() => setView(FIT), [index, setView]); // each picture opens fitted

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
      else if (e.key === '+' || e.key === '=') zoomBy(1.5);
      else if (e.key === '-') zoomBy(1 / 1.5);
      else if (e.key === '0') setView(FIT);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [go, onClose, zoomBy, setView]);

  useEffect(() => {
    // The wheel zooms around the cursor (a passive listener could not stop the page scrolling).
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY * 0.002), { x: e.clientX, y: e.clientY });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomBy, m]);

  const startGesture = () => {
    const ps = [...pointers.current.values()];
    const mid = ps.length >= 2 ? { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 } : ps[0];
    const dist = ps.length >= 2 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0;
    gesture.current = { x: mid.x, y: mid.y, dist, view: viewRef.current, pinched: (gesture.current?.pinched ?? false) || ps.length >= 2 };
  };

  if (!m) return null;
  const zoomed = view.scale > 1;
  return (
    <div className="photo-viewer" role="dialog" aria-label="ดูรูป">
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
        <button type="button" className="photo-btn zoom-ctl" aria-label="ซูมออก" disabled={!zoomed} onClick={() => zoomBy(1 / 1.5)}>
          <ZoomOut size={20} aria-hidden />
        </button>
        <button type="button" className="photo-zoom zoom-ctl" aria-label="พอดีจอ" title="พอดีจอ" disabled={!zoomed} onClick={() => setView(FIT)}>
          {Math.round(view.scale * 100)}%
        </button>
        <button type="button" className="photo-btn zoom-ctl" aria-label="ซูมเข้า" disabled={view.scale >= MAX_ZOOM} onClick={() => zoomBy(1.5)}>
          <ZoomIn size={20} aria-hidden />
        </button>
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
      <div
        ref={stage}
        className={'photo-stage' + (zoomed ? ' zoomed' : '')}
        onDoubleClick={(e) => {
          if (viewRef.current.scale > 1) setView(FIT);
          else zoomBy(2.5, { x: e.clientX, y: e.clientY });
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          if (pointers.current.size === 0) gesture.current = null;
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          startGesture();
        }}
        onPointerMove={(e) => {
          if (!pointers.current.has(e.pointerId)) return;
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const g = gesture.current;
          if (!g) return;
          const ps = [...pointers.current.values()];
          const { size, from } = measure();
          if (ps.length >= 2 && g.dist > 0) {
            // Pinch: zoom around where the fingers started, then follow them.
            const mid = { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 };
            const dist = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
            const z = zoomAt(g.view, (g.view.scale * dist) / g.dist, from(g.x, g.y), size);
            setView(panBy(z, mid.x - g.x, mid.y - g.y, size));
          } else if (g.view.scale > 1) {
            setView(panBy(g.view, e.clientX - g.x, e.clientY - g.y, size)); // drag the zoomed picture
          }
        }}
        onPointerUp={(e) => {
          const g = gesture.current;
          pointers.current.delete(e.pointerId);
          if (pointers.current.size > 0) {
            startGesture(); // one finger left after a pinch: carry on from here
            return;
          }
          gesture.current = null;
          if (!g || g.pinched || g.view.scale > 1) return;
          // Not zoomed: swipe sideways to move, down to close.
          const dx = e.clientX - g.x;
          const dy = e.clientY - g.y;
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
          else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) onClose();
        }}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          if (pointers.current.size === 0) gesture.current = null;
        }}
      >
        {url ? (
          <img
            ref={img}
            src={url}
            alt={m.file?.name ?? ''}
            draggable={false}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          />
        ) : (
          <span className="spinner" />
        )}
      </div>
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
