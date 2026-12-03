// Picture editing (pen, box, arrow, text, mosaic, turn, crop): an edit is a list
// of steps replayed in order. Points are in the picture's pixels as they are at
// that step: a turn or a crop makes a new picture, and the steps after it use it.

export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Op =
  | { k: 'pen'; pts: Pt[]; color: string; width: number }
  | { k: Shape | 'arrow'; a: Pt; b: Pt; color: string; width: number }
  | { k: 'text'; at: Pt; text: string; color: string; size: number }
  | { k: 'blur'; pts: Pt[]; width: number }
  | { k: 'blurRect'; a: Pt; b: Pt }
  | { k: 'rotate' }
  | { k: 'crop'; rect: Rect };

/** Outlines drawn from corner a to corner b. */
export type Shape = 'rect' | 'ellipse' | 'triangle' | 'line';
export const isShape = (k: string): k is Shape => k === 'rect' || k === 'ellipse' || k === 'triangle' || k === 'line';

export const COLORS = ['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#ffffff', '#111827'];
export const MAX_SIDE = 2560;
export const MIN_CROP = 16;

/** The picture's size after the steps. */
export function sizeAfter(w: number, h: number, ops: Op[]): { w: number; h: number } {
  for (const op of ops) {
    if (op.k === 'rotate') [w, h] = [h, w];
    else if (op.k === 'crop') [w, h] = [op.rect.w, op.rect.h];
  }
  return { w, h };
}

export type History = { ops: Op[]; redo: Op[] };
export const push = (h: History, op: Op): History => ({ ops: [...h.ops, op], redo: [] });
export const undo = (h: History): History => (h.ops.length ? { ops: h.ops.slice(0, -1), redo: [h.ops[h.ops.length - 1], ...h.redo] } : h);
export const redo = (h: History): History => (h.redo.length ? { ops: [...h.ops, h.redo[0]], redo: h.redo.slice(1) } : h);
export const replaceAt = (h: History, i: number, op: Op): History => ({ ...h, ops: h.ops.map((o, j) => (j === i ? op : o)) });

export function normRect(a: Pt, b: Pt): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** A crop frame inside a w×h picture, at least `min` on each side. */
export function clampCrop(r: Rect, w: number, h: number, min = MIN_CROP): Rect {
  const cw = Math.min(w, Math.max(min, Math.min(r.w, w - Math.max(0, r.x))));
  const ch = Math.min(h, Math.max(min, Math.min(r.h, h - Math.max(0, r.y))));
  return { x: Math.round(Math.min(Math.max(0, r.x), w - cw)), y: Math.round(Math.min(Math.max(0, r.y), h - ch)), w: Math.round(cw), h: Math.round(ch) };
}

export type Handle = 'nw' | 'ne' | 'sw' | 'se' | 'move';

/** The crop frame after dragging a corner (or the middle) by dx, dy. */
export function dragCrop(r: Rect, handle: Handle, dx: number, dy: number, w: number, h: number, min = MIN_CROP): Rect {
  if (handle === 'move') {
    return { x: Math.round(Math.min(Math.max(0, r.x + dx), w - r.w)), y: Math.round(Math.min(Math.max(0, r.y + dy), h - r.h)), w: r.w, h: r.h };
  }
  let { x, y } = r;
  let right = r.x + r.w;
  let bottom = r.y + r.h;
  if (handle === 'nw' || handle === 'sw') x = Math.min(Math.max(0, x + dx), right - min);
  else right = Math.max(Math.min(w, right + dx), x + min);
  if (handle === 'nw' || handle === 'ne') y = Math.min(Math.max(0, y + dy), bottom - min);
  else bottom = Math.max(Math.min(h, bottom + dy), y + min);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(right - x), h: Math.round(bottom - y) };
}

/** The tip and the two back corners of an arrow head at b. */
export function arrowHead(a: Pt, b: Pt, width: number): [Pt, Pt, Pt] {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const len = Math.max(12, width * 4);
  const side = (d: number) => ({ x: b.x - len * Math.cos(ang + d), y: b.y - len * Math.sin(ang + d) });
  return [b, side(Math.PI / 7), side(-Math.PI / 7)];
}

/** A triangle in the box from a to b, its point on a's side (drag down: point up). */
export function trianglePts(a: Pt, b: Pt): [Pt, Pt, Pt] {
  return [{ x: (a.x + b.x) / 2, y: a.y }, { x: Math.max(a.x, b.x), y: b.y }, { x: Math.min(a.x, b.x), y: b.y }];
}

/** Corner b moved so the box from a is square (Shift: a circle, a square, an even triangle). */
export function squareUp(a: Pt, b: Pt): Pt {
  const d = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  return { x: a.x + (b.x < a.x ? -d : d), y: a.y + (b.y < a.y ? -d : d) };
}

/** End b of a line from a turned to the nearest 45° (Shift: level, upright or slanted evenly). */
export function snapLine(a: Pt, b: Pt): Pt {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  return { x: r(a.x + len * Math.cos(ang)), y: r(a.y + len * Math.sin(ang)) };
}

/** The size to edit at: the long side at most `max`. */
export function workSize(w: number, h: number, max = MAX_SIDE): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

/** Line width for a size 1..5, so it looks the same on a small or a big picture. */
export const strokeWidth = (size: number, w: number, h: number) => Math.max(1, Math.round((size * Math.max(w, h)) / 400));

/** Mosaic squares: big enough that faces and numbers cannot be read. */
export const mosaicBlock = (w: number, h: number) => Math.max(8, Math.round(Math.max(w, h) / 45));

/** Font size in pixels for text size 1..5. */
export const textPx = (size: number, w: number, h: number) => Math.max(12, Math.round((size * Math.max(w, h)) / 60));

export function editedName(name: string): string {
  return name.replace(/\.[^./\\]+$/, '') + '-แก้ไข.jpg';
}

/** Where a text sits (for picking it up to move). */
export function textBox(op: { at: Pt; text: string; size: number }, measure: (s: string, px: number) => number): Rect {
  return { x: op.at.x, y: op.at.y, w: measure(op.text, op.size), h: op.size * 1.3 };
}

/** The index of the first step after the last turn or crop: only these can be moved. */
export function segmentStart(ops: Op[]): number {
  for (let i = ops.length - 1; i >= 0; i--) if (ops[i].k === 'rotate' || ops[i].k === 'crop') return i + 1;
  return 0;
}
