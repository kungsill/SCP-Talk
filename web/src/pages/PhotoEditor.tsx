import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Brush, Check, Circle, Minus, Crop, Grid3x3, Loader2, MoveUpRight, Pencil, Redo2, RotateCw, Shapes, Square, SquareDashed, Triangle, Type, Undo2, X } from 'lucide-react';
import { COLORS, dragCrop, editedName, isShape, push, snapLine, squareUp, redo, replaceAt, segmentStart, strokeWidth, textBox, textPx, undo, type Handle, type History, type Shape, type Op, type Pt, type Rect } from '../lib/photoedit';
import { FIT, panBy, zoomAt, type Size, type View } from '../lib/photozoom';
import { apply, drawOp, loadSource, measureText, mosaicOf, render, toJpeg } from '../lib/photoedit-render';

type Tool = 'pen' | 'shape' | 'arrow' | 'text' | 'blur' | 'crop';

const SHAPES: { id: Shape; label: string; icon: ReactNode }[] = [
  { id: 'rect', label: 'สี่เหลี่ยม', icon: <Square size={18} aria-hidden /> },
  { id: 'ellipse', label: 'วงกลม', icon: <Circle size={18} aria-hidden /> },
  { id: 'triangle', label: 'สามเหลี่ยม', icon: <Triangle size={18} aria-hidden /> },
  { id: 'line', label: 'เส้นตรง', icon: <Minus size={18} aria-hidden className="pe-line-icon" /> },
];

/** A way to finish: "เสร็จ", "บันทึก", "ส่ง". Gets the edited picture as a JPEG. */
export interface EditAction {
  label: string;
  icon: ReactNode;
  primary?: boolean;
  run: (file: File) => void | Promise<void>;
}

const TOOLS: { id: Tool; label: string; icon: ReactNode }[] = [
  { id: 'pen', label: 'ปากกา', icon: <Pencil size={20} aria-hidden /> },
  { id: 'shape', label: 'รูปทรง', icon: <Shapes size={20} aria-hidden /> },
  { id: 'arrow', label: 'ลูกศร', icon: <MoveUpRight size={20} aria-hidden /> },
  { id: 'text', label: 'ข้อความ', icon: <Type size={20} aria-hidden /> },
  { id: 'blur', label: 'เบลอ', icon: <Grid3x3 size={20} aria-hidden /> },
];

type Drag =
  | { kind: 'text'; index: number; start: Pt; at: Pt; moved: boolean }
  | { kind: 'newText'; at: Pt }
  | { kind: 'crop'; handle: Handle; x: number; y: number; from: Rect };

/**
 * Editing a picture, full screen (like LINE): pen, box, arrow, text, mosaic,
 * turn and crop, with undo. Nothing leaves the device; the result is a JPEG
 * with everything drawn in, so a mosaic cannot be taken off again.
 */
export function PhotoEditor({ source, name, actions, onCancel }: { source: Blob; name: string; actions: EditAction[]; onCancel: () => void }) {
  const [src, setSrc] = useState<HTMLCanvasElement | null>(null);
  const [error, setError] = useState('');
  const [hist, setHist] = useState<History>({ ops: [], redo: [] });
  const [tool, setTool] = useState<Tool>('pen');
  const [blurBox, setBlurBox] = useState(false);
  const [shape, setShape] = useState<Shape>('rect');
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(3);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [typing, setTypingState] = useState<{ at: Pt; value: string; index: number | null } | null>(null);
  const typingRef = useRef(typing);
  const setTyping = (t: typeof typing) => {
    typingRef.current = t;
    setTypingState(t);
  };
  const [busy, setBusy] = useState(false);
  const [box, setBox] = useState({ left: 0, top: 0, scale: 1 }); // the canvas on screen: where in the stage, screen px per picture px
  const view = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const done = useRef<{ ops: Op[]; canvas: HTMLCanvasElement } | null>(null); // the steps drawn so far
  const draft = useRef<Op | null>(null); // the step being drawn now
  const draftMosaic = useRef<HTMLCanvasElement | null>(null);
  const drag = useRef<Drag | null>(null);
  // Zoom (two fingers, the wheel, + - 0): the picture is scaled on screen, lines and
  // text are made thinner by as much so they look the same size while drawing.
  const fit = useRef<HTMLDivElement>(null);
  const [zv, setZvState] = useState<View>(FIT);
  const zvRef = useRef<View>(FIT);
  const setZv = useCallback((v: View) => {
    zvRef.current = v;
    setZvState(v);
  }, []);
  const fingers = useRef(new Map<number, Pt>()); // screen points of touches, and of a middle-button drag
  const pinch = useRef<{ mid: Pt; dist: number; view: View } | null>(null);
  const lastDims = useRef('');

  useEffect(() => {
    let live = true;
    loadSource(source)
      .then((c) => live && setSrc(c))
      .catch(() => live && setError('เปิดรูปนี้แก้ไม่ได้ (เบราว์เซอร์อ่านรูปแบบนี้ไม่ได้)'));
    return () => {
      live = false;
    };
  }, [source]);

  const measure = useCallback(() => {
    const v = view.current;
    const s = stage.current;
    if (!v || !s) return;
    const vr = v.getBoundingClientRect();
    const sr = s.getBoundingClientRect();
    const next = { left: vr.left - sr.left, top: vr.top - sr.top, scale: vr.width / v.width || 1 };
    setBox((b) => (Math.abs(b.left - next.left) < 0.5 && Math.abs(b.top - next.top) < 0.5 && Math.abs(b.scale - next.scale) < 1e-4 ? b : next));
  }, []);

  const paint = useCallback(() => {
    const d = done.current;
    const v = view.current;
    if (!d || !v) return;
    if (v.width !== d.canvas.width || v.height !== d.canvas.height) {
      v.width = d.canvas.width;
      v.height = d.canvas.height;
    }
    v.getContext('2d')!.drawImage(d.canvas, 0, 0);
    if (draft.current) drawOp(v, draft.current, draftMosaic.current ?? undefined);
    requestAnimationFrame(measure);
  }, [measure]);

  // A text being changed is left out of the picture while its box is open.
  const hidden = typing?.index ?? null;
  const ops = useMemo(() => (hidden === null ? hist.ops : hist.ops.filter((_, j) => j !== hidden)), [hist.ops, hidden]);
  useLayoutEffect(() => {
    if (!src) return;
    const prev = done.current;
    // One step more than last time: draw just that one.
    const more = prev && ops.length === prev.ops.length + 1 && prev.ops.every((o, i) => o === ops[i]);
    done.current = { ops, canvas: more ? apply(prev.canvas, ops[ops.length - 1]) : render(src, ops) };
    const dims = done.current.canvas.width + 'x' + done.current.canvas.height;
    if (dims !== lastDims.current) {
      lastDims.current = dims;
      setZv(FIT); // turned or cropped: start fitted again
    }
    paint();
  }, [src, ops, paint, setZv]);

  useEffect(() => {
    requestAnimationFrame(measure); // the text box and crop frame follow the zoom
  }, [zv, measure]);

  const zoomSize = (): Size => ({ w: fit.current?.clientWidth ?? 0, h: fit.current?.clientHeight ?? 0, cw: view.current?.offsetWidth ?? 0, ch: view.current?.offsetHeight ?? 0 });
  const fromCentre = (p: Pt): Pt => {
    const r = stage.current!.getBoundingClientRect();
    return { x: p.x - (r.left + r.width / 2), y: p.y - (r.top + r.height / 2) };
  };
  const zoomBy = (k: number, at?: Pt) => {
    const v = zvRef.current;
    setZv(zoomAt(v, v.scale * k, at ? fromCentre(at) : { x: 0, y: 0 }, zoomSize()));
  };
  const zoomRef = useRef(zoomBy);
  zoomRef.current = zoomBy;

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault(); // a passive listener could not stop the page scrolling
      zoomRef.current(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), { x: e.clientX, y: e.clientY });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [src]);

  const midOf = (ps: Pt[]): Pt => ({ x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 });
  const distOf = (ps: Pt[]) => Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
  /** Before the picture sees it: a second finger, or the middle button, zooms and moves instead of drawing. */
  const gestureDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const middle = e.pointerType === 'mouse' && e.button === 1;
    if (e.pointerType === 'mouse' && !middle) return;
    const at = { x: e.clientX, y: e.clientY };
    fingers.current.set(e.pointerId, at);
    if (middle) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      pinch.current = { mid: at, dist: 0, view: zvRef.current };
    } else if (fingers.current.size === 2) {
      draft.current = null; // the first finger had started a line: it was the start of a pinch
      draftMosaic.current = null;
      drag.current = null;
      paint();
      e.currentTarget.setPointerCapture(e.pointerId);
      const ps = [...fingers.current.values()];
      pinch.current = { mid: midOf(ps), dist: distOf(ps), view: zvRef.current };
    }
  };
  /** True when the move belonged to a zoom or a pan. */
  const gestureMove = (e: ReactPointerEvent): boolean => {
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = pinch.current;
    if (!g) return false;
    const ps = [...fingers.current.values()];
    const s = zoomSize();
    if (g.dist === 0 && ps.length >= 1) setZv(panBy(g.view, ps[0].x - g.mid.x, ps[0].y - g.mid.y, s));
    else if (ps.length >= 2) {
      const mid = midOf(ps);
      setZv(panBy(zoomAt(g.view, (g.view.scale * distOf(ps)) / g.dist, fromCentre(g.mid), s), mid.x - g.mid.x, mid.y - g.mid.y, s));
    }
    return true;
  };

  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(s);
    return () => ro.disconnect();
  }, [measure, src]);

  const picSize = () => ({ w: done.current?.canvas.width ?? 1, h: done.current?.canvas.height ?? 1 });
  const toPic = (e: { clientX: number; clientY: number }): Pt => {
    const v = view.current!;
    const r = v.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * v.width) / r.width, y: ((e.clientY - r.top) * v.height) / r.height };
  };

  const commitText = () => {
    const t = typingRef.current;
    if (!t) return;
    setTyping(null);
    const text = t.value.trim();
    const { w, h } = picSize();
    if (t.index !== null) {
      const i = t.index;
      setHist((hs) => {
        const old = hs.ops[i];
        if (old?.k !== 'text') return hs;
        return text ? replaceAt(hs, i, { ...old, text, color }) : { ops: hs.ops.filter((_, j) => j !== i), redo: [] };
      });
    } else if (text) setHist((hs) => push(hs, { k: 'text', at: t.at, text, color, size: Math.max(6, Math.round(textPx(size, w, h) / zvRef.current.scale)) }));
  };

  /** The size of the text being typed, in picture pixels. */
  const typingPx = () => {
    const old = typing?.index != null ? hist.ops[typing.index] : null;
    if (old?.k === 'text') return old.size;
    return Math.max(6, Math.round(textPx(size, picSize().w, picSize().h) / zv.scale));
  };

  const textAt = (p: Pt): number => {
    for (let i = hist.ops.length - 1; i >= segmentStart(hist.ops); i--) {
      const op = hist.ops[i];
      if (op.k !== 'text') continue;
      const r = textBox(op, measureText);
      const pad = op.size * 0.3;
      if (p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad) return i;
    }
    return -1;
  };

  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!e.isPrimary || e.button > 0 || busy || !done.current) return;
    if (typingRef.current) return commitText(); // a tap off the text box keeps what was typed
    if (tool === 'crop') return;
    const p = toPic(e);
    const { w, h } = picSize();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === 'text') {
      const i = textAt(p);
      const op = hist.ops[i];
      if (op?.k === 'text') drag.current = { kind: 'text', index: i, start: p, at: op.at, moved: false };
      // The box opens when the finger lifts: opened now, the press would take its focus away.
      else drag.current = { kind: 'newText', at: p };
      return;
    }
    const z = zvRef.current.scale;
    const width = Math.max(1, Math.round(strokeWidth(size, w, h) / z));
    if (tool === 'pen') draft.current = { k: 'pen', pts: [p], color, width };
    else if (tool === 'shape' || tool === 'arrow') draft.current = { k: tool === 'shape' ? shape : 'arrow', a: p, b: p, color, width };
    else if (tool === 'blur') {
      draftMosaic.current = mosaicOf(done.current.canvas);
      draft.current = blurBox ? { k: 'blurRect', a: p, b: p } : { k: 'blur', pts: [p], width: Math.max(2, Math.round((size * Math.max(w, h)) / 40 / z)) };
    }
    paint();
  };

  const move = (e: ReactPointerEvent) => {
    if (gestureMove(e)) return;
    const d = drag.current;
    if (d?.kind === 'crop') {
      const { w, h } = picSize();
      setCrop(dragCrop(d.from, d.handle, (e.clientX - d.x) / box.scale, (e.clientY - d.y) / box.scale, w, h));
      return;
    }
    if (!view.current) return;
    const p = toPic(e);
    if (d?.kind === 'text') {
      const dx = p.x - d.start.x;
      const dy = p.y - d.start.y;
      if (!d.moved && Math.hypot(dx, dy) * box.scale < 4) return;
      d.moved = true;
      setHist((hs) => {
        const op = hs.ops[d.index];
        return op?.k === 'text' ? replaceAt(hs, d.index, { ...op, at: { x: d.at.x + dx, y: d.at.y + dy } }) : hs;
      });
      return;
    }
    const op = draft.current;
    if (!op) return;
    if (op.k === 'pen' || op.k === 'blur') op.pts.push(p);
    else if (op.k === 'line' || op.k === 'arrow') op.b = e.shiftKey ? snapLine(op.a, p) : p; // Shift: level, upright or 45°
    else if (isShape(op.k) && 'a' in op) op.b = e.shiftKey ? squareUp(op.a, p) : p; // Shift: a circle, a square
    else if (op.k === 'blurRect') op.b = p;
    paint();
  };

  const up = (e: ReactPointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (pinch.current) {
      if (fingers.current.size === 0) pinch.current = null; // drawing starts again with a fresh touch
      return;
    }
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'newText') return setTyping({ at: d.at, value: '', index: null });
    if (d?.kind === 'text' && !d.moved) {
      const op = hist.ops[d.index];
      if (op?.k === 'text') {
        setColor(op.color);
        setTyping({ at: op.at, value: op.text, index: d.index });
      }
      return;
    }
    const op = draft.current;
    draft.current = null;
    draftMosaic.current = null;
    if (!op) return;
    // A box or an arrow too small to see is a slip.
    const tiny = (isShape(op.k) || op.k === 'arrow' || op.k === 'blurRect') && 'a' in op && Math.hypot(op.a.x - op.b.x, op.a.y - op.b.y) * box.scale < 6;
    if (tiny) paint();
    else setHist((hs) => push(hs, op));
  };

  const startCrop = (e: ReactPointerEvent, handle: Handle) => {
    if (!crop) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { kind: 'crop', handle, x: e.clientX, y: e.clientY, from: crop };
  };

  const pickTool = (t: Tool) => {
    commitText();
    setCrop(null);
    setTool(t);
    if (t === 'crop') {
      const { w, h } = picSize();
      setCrop({ x: 0, y: 0, w, h });
    }
  };
  const doCrop = () => {
    const { w, h } = picSize();
    if (crop && (crop.x || crop.y || crop.w !== w || crop.h !== h)) setHist((hs) => push(hs, { k: 'crop', rect: crop }));
    setCrop(null);
    setTool('pen');
  };
  const turn = () => {
    commitText();
    setCrop(null);
    if (tool === 'crop') setTool('pen');
    setHist((hs) => push(hs, { k: 'rotate' }));
  };
  const back = () => {
    setTyping(null);
    setCrop(null);
    if (tool === 'crop') setTool('pen');
    setHist(undo);
  };
  const again = () => {
    setTyping(null);
    setHist(redo);
  };
  const cancel = () => {
    if (hist.ops.length && !window.confirm('ทิ้งการแก้ไขรูปนี้?')) return;
    onCancel();
  };
  const finish = async (a: EditAction) => {
    commitText();
    setBusy(true);
    try {
      // Wait a frame so a text just typed is in the picture.
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const c = done.current?.canvas;
      if (c) await a.run(await toJpeg(c, editedName(name)));
    } finally {
      setBusy(false);
    }
  };

  const keysRef = useRef({ back, again, cancel });
  keysRef.current = { back, again, cancel };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return; // the text box has its own keys
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') keysRef.current.cancel();
      else if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) keysRef.current.back();
      else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) keysRef.current.again();
      else if (e.ctrlKey || e.metaKey || e.altKey) return;
      else if (e.key === '+' || e.key === '=') zoomRef.current(1.5);
      else if (e.key === '-') zoomRef.current(1 / 1.5);
      else if (e.key === '0') zoomRef.current(0);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const colorable = tool === 'pen' || tool === 'shape' || tool === 'arrow' || tool === 'text';
  return createPortal(
    <div className="pe" role="dialog" aria-modal="true" aria-label="แก้ไขรูป">
      <header className="pe-top">
        <button type="button" className="photo-btn" aria-label="ยกเลิกการแก้ไข" title="ยกเลิก (Esc)" onClick={cancel}>
          <X size={22} aria-hidden />
        </button>
        <span className="grow" />
        <button type="button" className="photo-btn" aria-label="ย้อนกลับ" title="ย้อนกลับ (Ctrl+Z)" disabled={!hist.ops.length || busy} onClick={back}>
          <Undo2 size={20} aria-hidden />
        </button>
        <button type="button" className="photo-btn" aria-label="ทำซ้ำ" title="ทำซ้ำ (Ctrl+Y)" disabled={!hist.redo.length || busy} onClick={again}>
          <Redo2 size={20} aria-hidden />
        </button>
        <span className="grow" />
        {actions.map((a) => (
          <button key={a.label} type="button" className={'pe-act' + (a.primary ? ' primary' : '')} disabled={!src || busy || !!crop} onClick={() => void finish(a)}>
            {busy && a.primary ? <Loader2 size={18} className="spin" aria-hidden /> : a.icon} {a.label}
          </button>
        ))}
      </header>

      <div className="pe-stage" ref={stage} onPointerDownCapture={gestureDown} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {error ? (
          <p className="pe-msg">{error}</p>
        ) : !src ? (
          <p className="pe-msg">
            <Loader2 size={20} className="spin" aria-hidden /> กำลังเปิดรูป…
          </p>
        ) : null}
        <div className="pe-fit" ref={fit} style={zv.scale > 1 ? { transform: `translate(${zv.x}px, ${zv.y}px) scale(${zv.scale})` } : undefined}>
          <canvas ref={view} className={'pe-canvas t-' + tool} hidden={!src} onPointerDown={down} aria-label={'รูป ' + name} />
        </div>
        {typing && (
          <input
            className="pe-text"
            autoFocus
            aria-label="ข้อความบนรูป"
            enterKeyHint="done"
            value={typing.value}
            placeholder="พิมพ์ข้อความ"
            style={{ left: box.left + typing.at.x * box.scale, top: box.top + typing.at.y * box.scale, color, fontSize: typingPx() * box.scale }}
            onChange={(e) => setTyping({ ...typing, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitText();
              else if (e.key === 'Escape') setTyping(null);
            }}
            onBlur={commitText}
          />
        )}
        {crop && (
          <div
            className="pe-crop"
            style={{ left: box.left + crop.x * box.scale, top: box.top + crop.y * box.scale, width: crop.w * box.scale, height: crop.h * box.scale }}
            onPointerDown={(e) => startCrop(e, 'move')}
          >
            {(['nw', 'ne', 'sw', 'se'] as const).map((hd) => (
              <span key={hd} className={'pe-handle ' + hd} onPointerDown={(e) => startCrop(e, hd)} />
            ))}
          </div>
        )}
        {zv.scale > 1 && (
          <button type="button" className="pe-zoom" aria-label="พอดีจอ" title="พอดีจอ (0)" onClick={() => setZv(FIT)}>
            {Math.round(zv.scale * 100)}% · พอดีจอ
          </button>
        )}
      </div>

      <footer className="pe-bottom">
        {crop ? (
          <div className="pe-opts">
            <span className="muted-on-dark">ลากมุมกรอบเพื่อเลือกส่วนที่เก็บไว้</span>
            <button type="button" className="pe-act" onClick={() => pickTool('pen')}>
              ยกเลิก
            </button>
            <button type="button" className="pe-act primary" onClick={doCrop}>
              <Check size={18} aria-hidden /> ตัด
            </button>
          </div>
        ) : (
          <div className="pe-opts">
            {tool === 'shape' &&
              SHAPES.map((s) => (
                <button key={s.id} type="button" className={'pe-tool small icon' + (shape === s.id ? ' on' : '')} aria-label={s.label} title={s.label} aria-pressed={shape === s.id} onClick={() => setShape(s.id)}>
                  {s.icon}
                </button>
              ))}
            {colorable &&
              COLORS.map((c) => (
                <button key={c} type="button" className={'pe-color' + (c === color ? ' on' : '')} style={{ background: c }} aria-label={'สี ' + c} aria-pressed={c === color} onClick={() => setColor(c)} />
              ))}
            {tool === 'blur' && (
              <>
                <button type="button" className={'pe-tool small' + (!blurBox ? ' on' : '')} aria-pressed={!blurBox} onClick={() => setBlurBox(false)}>
                  <Brush size={18} aria-hidden /> ระบาย
                </button>
                <button type="button" className={'pe-tool small' + (blurBox ? ' on' : '')} aria-pressed={blurBox} onClick={() => setBlurBox(true)}>
                  <SquareDashed size={18} aria-hidden /> ตีกรอบ
                </button>
              </>
            )}
            {!(tool === 'blur' && blurBox) && (
              <label className="pe-size">
                ขนาด
                <input type="range" min={1} max={5} step={1} value={size} onChange={(e) => setSize(Number(e.target.value))} />
              </label>
            )}
          </div>
        )}
        <nav className="pe-tools" aria-label="เครื่องมือแก้รูป">
          {TOOLS.map((t) => (
            <button key={t.id} type="button" className={'pe-tool' + (tool === t.id ? ' on' : '')} aria-pressed={tool === t.id} disabled={!src} onClick={() => pickTool(t.id)}>
              {t.icon}
              {t.label}
            </button>
          ))}
          <button type="button" className="pe-tool" disabled={!src} onClick={turn}>
            <RotateCw size={20} aria-hidden />
            หมุน
          </button>
          <button type="button" className={'pe-tool' + (tool === 'crop' ? ' on' : '')} aria-pressed={tool === 'crop'} disabled={!src} onClick={() => pickTool('crop')}>
            <Crop size={20} aria-hidden />
            ครอป
          </button>
        </nav>
      </footer>
    </div>,
    document.body,
  );
}
