import { useCallback, useEffect, useRef, useState } from 'react';
import { useRoomContext } from '@livekit/components-react';
import { ChevronLeft, ChevronRight, Download, Eraser, FileUp, FileX, Trash2, Undo2, X } from 'lucide-react';
import { chunkPts, emptyBoard, pageStrokes, reduceBoard, round4, type Board, type BoardMsg, type Stroke } from '../lib/board';
import { openDeck, type Deck } from '../lib/slides';
import { TOPIC } from '../lib/meetroom';
import { saveBlob } from '../lib/download';
import { useOnJoin, useTopic } from './MeetFx';

const COLORS = ['#111827', '#ef4444', '#2563eb', '#16a34a', '#f59e0b'];
const SIZES = [3, 6, 12]; // thousandths of the board's width
const ERASER = '#ffffff';
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

const SLIDE_TOPIC = 'scp.slide';
const slideKey = (deck: string, page: number) => deck + ':' + page;

/**
 * The meeting's whiteboard, kept for the whole session. Whoever opened it
 * catches up latecomers. Slides: the presenter's browser keeps the file and
 * sends each page as a picture (LiveKit file stream) when it is first shown,
 * and to anyone who asks for one they missed.
 */
export function useBoard() {
  const room = useRoomContext();
  const me = room.localParticipant.identity;
  const [board, setBoard] = useState<Board>(emptyBoard);
  const ref = useRef(board);
  ref.current = board;
  // Slide pictures received or made here: deck:page -> object URL.
  const [pics, setPics] = useState<Record<string, string>>({});
  const picsRef = useRef(pics);
  picsRef.current = pics;
  const deck = useRef<{ id: string; deck: Deck; sent: Set<number> } | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState('');

  const keep = useCallback((key: string, blob: Blob) => {
    const url = URL.createObjectURL(blob);
    setPics((p) => {
      if (p[key]) URL.revokeObjectURL(p[key]);
      return { ...p, [key]: url };
    });
  }, []);
  // Drop the pictures of decks no longer shown.
  const deckId = board.slides?.id ?? '';
  useEffect(() => {
    setPics((p) => {
      const out: Record<string, string> = {};
      for (const [k, u] of Object.entries(p)) {
        if (k.startsWith(deckId + ':') && deckId) out[k] = u;
        else URL.revokeObjectURL(u);
      }
      return out;
    });
    if (deck.current && deck.current.id !== deckId) deck.current = null;
  }, [deckId]);

  /** Presenter: send page `page` to everyone, or only to `to`. */
  const sendPage = useCallback(
    async (page: number, to?: string[]) => {
      const d = deck.current;
      if (!d || page < 0 || page >= d.deck.pages) return;
      try {
        const blob = await d.deck.render(page);
        const key = slideKey(d.id, page);
        if (!picsRef.current[key]) keep(key, blob);
        if (room.remoteParticipants.size === 0) return;
        await room.localParticipant.sendFile(new File([blob], key, { type: 'image/jpeg' }), { topic: SLIDE_TOPIC, mimeType: 'image/jpeg', destinationIdentities: to, compress: false });
      } catch {
        /* the next page change or ask tries again */
      }
    },
    [room, keep],
  );

  // Pictures from the presenter.
  useEffect(() => {
    room.registerByteStreamHandler(SLIDE_TOPIC, async (reader) => {
      const key = reader.info.name;
      try {
        const chunks = await reader.readAll();
        if (key.startsWith(ref.current.slides?.id + ':')) keep(key, new Blob(chunks as BlobPart[], { type: 'image/jpeg' }));
      } catch {
        /* lost: asked for again below */
      }
    });
    return () => room.unregisterByteStreamHandler(SLIDE_TOPIC);
  }, [room, keep]);

  const replay = (to: string) => {
    const b = ref.current;
    send({ t: 'open' }, [to]);
    if (b.slides) {
      send({ t: 'slides', id: b.slides.id, name: b.slides.name, pages: b.slides.pages, by: b.slides.by }, [to]);
      send({ t: 'page', page: b.slides.page }, [to]);
    }
    for (const s of b.strokes) {
      const [first = [], ...rest] = chunkPts(s.pts);
      send({ t: 'start', s: { ...s, pts: first } }, [to]);
      for (const pts of rest) send({ t: 'more', id: s.id, pts }, [to]);
    }
  };
  const send = useTopic<BoardMsg>(TOPIC.board, (m, p) => {
    if (m.t === 'sync') {
      if (ref.current.open && ref.current.by === me) replay(p.identity);
    } else if (m.t === 'need') {
      if (deck.current?.id === m.id) void sendPage(m.page, [p.identity]);
    } else setBoard((b) => reduceBoard(b, m, p.identity));
  });
  useOnJoin(
    () => send({ t: 'sync' }),
    (p) => ref.current.open && ref.current.by === me && replay(p.identity),
  );
  const act = useCallback(
    (m: BoardMsg) => {
      setBoard((b) => reduceBoard(b, m, me));
      send(m);
    },
    [me, send],
  );

  // Presenter: a page shown for the first time goes to everyone.
  const page = board.slides?.page ?? -1;
  useEffect(() => {
    const d = deck.current;
    if (!d || d.id !== deckId || page < 0 || d.sent.has(page)) return;
    d.sent.add(page);
    void sendPage(page);
  }, [deckId, page, sendPage]);
  // Everyone else: a page still missing after a moment is asked for (joined late, or it got lost).
  const presenter = board.slides?.by ?? '';
  const missing = !!deckId && page >= 0 && !pics[slideKey(deckId, page)] && presenter !== me;
  useEffect(() => {
    if (!missing) return;
    const ask = () => send({ t: 'need', id: deckId, page }, [presenter]);
    const t = window.setTimeout(ask, 1500);
    const again = window.setInterval(ask, 6000);
    return () => {
      window.clearTimeout(t);
      window.clearInterval(again);
    };
  }, [missing, deckId, page, presenter, send]);

  /** Presenter: put a PDF or pictures on the board. */
  const openSlides = useCallback(
    async (files: File[]) => {
      setProblem('');
      setLoading(true);
      try {
        const d = await openDeck(files);
        const id = newId();
        deck.current = { id, deck: d, sent: new Set() };
        act({ t: 'slides', id, name: d.name, pages: d.pages });
      } catch (e) {
        setProblem(e instanceof Error ? e.message : 'เปิดไฟล์ไม่ได้');
      } finally {
        setLoading(false);
      }
    },
    [act],
  );

  const slideUrl = deckId && page >= 0 ? pics[slideKey(deckId, page)] : undefined;
  return { board, act, me, openSlides, slideUrl, loading, problem, presenting: !!deck.current && deck.current.id === deckId };
}

let layer: HTMLCanvasElement | null = null;

/** The sheet: white, the slide (if any) whole and centred, then the drawing on its own layer (the eraser rubs out ink, never the slide). */
function draw(c: HTMLCanvasElement, strokes: Stroke[], bg?: HTMLImageElement | null) {
  const g = c.getContext('2d')!;
  const W = c.width;
  const H = c.height;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  if (bg?.naturalWidth) {
    const s = Math.min(W / bg.naturalWidth, H / bg.naturalHeight);
    const w = bg.naturalWidth * s;
    const h = bg.naturalHeight * s;
    g.drawImage(bg, (W - w) / 2, (H - h) / 2, w, h);
  }
  layer ??= document.createElement('canvas');
  layer.width = W;
  layer.height = H;
  const l = layer.getContext('2d')!;
  l.clearRect(0, 0, W, H);
  l.lineCap = 'round';
  l.lineJoin = 'round';
  for (const s of strokes) {
    if (s.pts.length < 2) continue;
    l.globalCompositeOperation = s.color === ERASER ? 'destination-out' : 'source-over';
    l.strokeStyle = s.color;
    l.lineWidth = Math.max(1, (s.width / 1000) * W);
    l.beginPath();
    l.moveTo(s.pts[0] * W, s.pts[1] * H);
    if (s.pts.length === 2) l.lineTo(s.pts[0] * W + 0.01, s.pts[1] * H);
    for (let i = 2; i + 1 < s.pts.length; i += 2) l.lineTo(s.pts[i] * W, s.pts[i + 1] * H);
    l.stroke();
  }
  g.drawImage(layer, 0, 0);
}

/** A white 16:9 sheet everyone in the meeting draws on together, or slides to draw on. */
export function Whiteboard({ state, canManage }: { state: ReturnType<typeof useBoard>; canManage: boolean }) {
  const { board, act, me, slideUrl, openSlides, loading, problem } = state;
  const slides = board.slides;
  const strokes = pageStrokes(board);
  const canvas = useRef<HTMLCanvasElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [bg, setBg] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!slideUrl) return setBg(null);
    const img = new Image();
    img.onload = () => setBg(img);
    img.src = slideUrl;
  }, [slideUrl]);
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(SIZES[0]);
  const drawing = useRef<{ id: string; buf: number[]; timer: number } | null>(null);

  const redraw = useCallback(() => {
    const c = canvas.current;
    if (!c) return;
    const r = c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    draw(c, strokes, slides ? bg : null);
  }, [strokes, slides, bg]);
  useEffect(redraw, [redraw]);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ro = new ResizeObserver(() => redraw());
    ro.observe(c);
    return () => ro.disconnect();
  }, [redraw]);

  const at = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return [round4((e.clientX - r.left) / r.width), round4((e.clientY - r.top) / r.height)];
  };
  const flush = () => {
    const d = drawing.current;
    if (d?.buf.length) {
      act({ t: 'more', id: d.id, pts: d.buf });
      d.buf = [];
    }
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!e.isPrimary || e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const id = newId();
    const eraser = color === ERASER;
    act({ t: 'start', s: { id, by: me, color, width: eraser ? size * 4 : size, pts: at(e), pg: slides ? slides.page : undefined } });
    // Points go out in small batches, about 20 a second.
    drawing.current = { id, buf: [], timer: window.setInterval(flush, 50) };
  };
  const move = (e: React.PointerEvent) => {
    const d = drawing.current;
    if (!d) return;
    d.buf.push(...at(e));
    if (d.buf.length >= 400) flush();
  };
  const up = () => {
    const d = drawing.current;
    if (!d) return;
    flush();
    window.clearInterval(d.timer);
    drawing.current = null;
  };
  useEffect(() => () => window.clearInterval(drawing.current?.timer), []);

  const lastMine = [...strokes].reverse().find((s) => s.by === me);
  const save = () =>
    canvas.current?.toBlob((b) => {
      if (b) saveBlob(b, slides ? `${slides.name.replace(/\.[^.]+$/, '')} หน้า ${slides.page + 1}.png` : 'ไวท์บอร์ด.png');
    }, 'image/png');
  const go = useCallback(
    (d: number) => {
      if (slides && canManage) act({ t: 'page', page: slides.page + d });
    },
    [slides, canManage, act],
  );
  // Presenter and hosts: arrow keys and Page Up/Down turn the page (not while typing).
  useEffect(() => {
    if (!slides || !canManage) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') go(1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [slides, canManage, go]);

  return (
    <div className="wb" role="region" aria-label="ไวท์บอร์ด">
      <div className="wb-tools" role="toolbar" aria-label="เครื่องมือไวท์บอร์ด">
        {COLORS.map((c) => (
          <button key={c} type="button" className={'wb-color' + (color === c ? ' on' : '')} style={{ background: c }} aria-label={'สี ' + c} aria-pressed={color === c} onClick={() => setColor(c)} />
        ))}
        <button type="button" className={'wb-btn' + (color === ERASER ? ' on' : '')} aria-pressed={color === ERASER} title="ยางลบ" aria-label="ยางลบ" onClick={() => setColor(ERASER)}>
          <Eraser size={17} aria-hidden />
        </button>
        <span className="wb-sep" />
        {SIZES.map((s) => (
          <button key={s} type="button" className={'wb-btn' + (size === s ? ' on' : '')} aria-label={'เส้นขนาด ' + s} aria-pressed={size === s} onClick={() => setSize(s)}>
            <i className="wb-dot" style={{ width: 4 + s, height: 4 + s }} />
          </button>
        ))}
        <span className="wb-sep" />
        <button type="button" className="wb-btn" title="ย้อนเส้นล่าสุดของฉัน" aria-label="ย้อนเส้นล่าสุดของฉัน" disabled={!lastMine} onClick={() => lastMine && act({ t: 'undo', id: lastMine.id })}>
          <Undo2 size={17} aria-hidden />
        </button>
        <button type="button" className="wb-btn" title="บันทึกเป็นรูป" aria-label="บันทึกเป็นรูป" onClick={save}>
          <Download size={17} aria-hidden />
        </button>
        {canManage && (
          <>
            <button type="button" className="wb-btn" title={slides ? 'ล้างเส้นบนหน้านี้' : 'ล้างกระดาน'} aria-label={slides ? 'ล้างเส้นบนหน้านี้' : 'ล้างกระดาน'} disabled={!strokes.length} onClick={() => window.confirm(slides ? 'ล้างเส้นของทุกคนบนหน้านี้?' : 'ล้างกระดานของทุกคน?') && act({ t: 'clear' })}>
              <Trash2 size={17} aria-hidden />
            </button>
            <span className="wb-sep" />
            <button type="button" className="wb-btn" title="เปิดสไลด์ (PDF หรือรูป)" aria-label="เปิดสไลด์" disabled={loading} onClick={() => picker.current?.click()}>
              <FileUp size={17} aria-hidden />
            </button>
            {slides && (
              <button type="button" className="wb-btn" title="ปิดสไลด์ กลับไปกระดานเปล่า" aria-label="ปิดสไลด์" onClick={() => act({ t: 'noslides' })}>
                <FileX size={17} aria-hidden />
              </button>
            )}
            <input
              ref={picker}
              type="file"
              hidden
              multiple
              accept="application/pdf,.pdf,image/*"
              aria-label="เลือกไฟล์สไลด์"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (files.length) void openSlides(files);
              }}
            />
            <button type="button" className="wb-btn" title="ปิดไวท์บอร์ด" aria-label="ปิดไวท์บอร์ด" onClick={() => act({ t: 'close' })}>
              <X size={17} aria-hidden />
            </button>
          </>
        )}
      </div>
      {(loading || problem) && (
        <p className={'wb-note' + (problem ? ' bad' : '')} role={problem ? 'alert' : 'status'}>
          {loading ? 'กำลังเปิดสไลด์…' : problem}
        </p>
      )}
      <div className="wb-area">
        <canvas ref={canvas} className="wb-sheet" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label={slides ? `สไลด์ ${slides.name} หน้า ${slides.page + 1} วาดทับได้` : 'กระดาน วาดด้วยเมาส์หรือนิ้ว'} />
        {slides && !bg && <span className="wb-wait">กำลังโหลดสไลด์…</span>}
      </div>
      {slides && (
        <div className="wb-pager" role="group" aria-label="เปลี่ยนหน้าสไลด์">
          {canManage && (
            <button type="button" className="wb-btn" aria-label="หน้าก่อน" title="หน้าก่อน (←)" disabled={slides.page <= 0} onClick={() => go(-1)}>
              <ChevronLeft size={18} aria-hidden />
            </button>
          )}
          <span className="wb-page" aria-live="polite">
            {slides.page + 1} / {slides.pages}
          </span>
          {canManage && (
            <button type="button" className="wb-btn" aria-label="หน้าถัดไป" title="หน้าถัดไป (→)" disabled={slides.page >= slides.pages - 1} onClick={() => go(1)}>
              <ChevronRight size={18} aria-hidden />
            </button>
          )}
          <span className="wb-deck" title={slides.name}>
            {slides.name}
          </span>
        </div>
      )}
    </div>
  );
}
