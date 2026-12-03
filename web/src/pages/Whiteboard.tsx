import { useCallback, useEffect, useRef, useState } from 'react';
import { useRoomContext } from '@livekit/components-react';
import { Download, Eraser, Trash2, Undo2, X } from 'lucide-react';
import { chunkPts, emptyBoard, reduceBoard, round4, type Board, type BoardMsg, type Stroke } from '../lib/board';
import { TOPIC } from '../lib/meetroom';
import { saveBlob } from '../lib/download';
import { useOnJoin, useTopic } from './MeetFx';

const COLORS = ['#111827', '#ef4444', '#2563eb', '#16a34a', '#f59e0b'];
const SIZES = [3, 6, 12]; // thousandths of the board's width
const ERASER = '#ffffff';
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/** The meeting's whiteboard, kept for the whole session. Whoever opened it catches up latecomers. */
export function useBoard() {
  const room = useRoomContext();
  const me = room.localParticipant.identity;
  const [board, setBoard] = useState<Board>(emptyBoard);
  const ref = useRef(board);
  ref.current = board;

  const replay = (to: string) => {
    send({ t: 'open' }, [to]);
    for (const s of ref.current.strokes) {
      const [first = [], ...rest] = chunkPts(s.pts);
      send({ t: 'start', s: { ...s, pts: first } }, [to]);
      for (const pts of rest) send({ t: 'more', id: s.id, pts }, [to]);
    }
  };
  const send = useTopic<BoardMsg>(TOPIC.board, (m, p) => {
    if (m.t === 'sync') {
      if (ref.current.open && ref.current.by === me) replay(p.identity);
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
  return { board, act, me };
}

function draw(c: HTMLCanvasElement, strokes: Stroke[]) {
  const g = c.getContext('2d')!;
  const W = c.width;
  const H = c.height;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const s of strokes) {
    if (s.pts.length < 2) continue;
    g.strokeStyle = s.color;
    g.lineWidth = Math.max(1, (s.width / 1000) * W);
    g.beginPath();
    g.moveTo(s.pts[0] * W, s.pts[1] * H);
    if (s.pts.length === 2) g.lineTo(s.pts[0] * W + 0.01, s.pts[1] * H);
    for (let i = 2; i + 1 < s.pts.length; i += 2) g.lineTo(s.pts[i] * W, s.pts[i + 1] * H);
    g.stroke();
  }
}

/** A white 16:9 sheet everyone in the meeting draws on together. */
export function Whiteboard({ state, canManage }: { state: ReturnType<typeof useBoard>; canManage: boolean }) {
  const { board, act, me } = state;
  const canvas = useRef<HTMLCanvasElement>(null);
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
    draw(c, board.strokes);
  }, [board.strokes]);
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
    act({ t: 'start', s: { id, by: me, color, width: eraser ? size * 4 : size, pts: at(e) } });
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

  const lastMine = [...board.strokes].reverse().find((s) => s.by === me);
  const save = () =>
    canvas.current?.toBlob((b) => {
      if (b) saveBlob(b, 'ไวท์บอร์ด.png');
    }, 'image/png');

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
            <button type="button" className="wb-btn" title="ล้างกระดาน" aria-label="ล้างกระดาน" disabled={!board.strokes.length} onClick={() => window.confirm('ล้างกระดานของทุกคน?') && act({ t: 'clear' })}>
              <Trash2 size={17} aria-hidden />
            </button>
            <button type="button" className="wb-btn" title="ปิดไวท์บอร์ด" aria-label="ปิดไวท์บอร์ด" onClick={() => act({ t: 'close' })}>
              <X size={17} aria-hidden />
            </button>
          </>
        )}
      </div>
      <div className="wb-area">
        <canvas ref={canvas} className="wb-sheet" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="กระดาน วาดด้วยเมาส์หรือนิ้ว" />
      </div>
    </div>
  );
}
