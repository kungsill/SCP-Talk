// A whiteboard shared in a meeting. Points are 0..1 of the board's width and
// height, flat [x, y, x, y, ...], so every screen draws the same picture.

export interface Stroke {
  id: string;
  by: string; // identity of who drew it
  color: string;
  width: number; // thousandths of the board's width
  pts: number[];
}

export interface Board {
  open: boolean;
  by: string; // who opened it (and answers late joiners)
  strokes: Stroke[];
}

export type BoardMsg =
  | { t: 'open' }
  | { t: 'close' }
  | { t: 'start'; s: Stroke }
  | { t: 'more'; id: string; pts: number[] }
  | { t: 'undo'; id: string }
  | { t: 'clear' }
  | { t: 'sync' };

export const emptyBoard: Board = { open: false, by: '', strokes: [] };

export function reduceBoard(b: Board, msg: BoardMsg, from: string): Board {
  switch (msg.t) {
    case 'open':
      return { open: true, by: from, strokes: b.open ? b.strokes : [] };
    case 'close':
      return { ...b, open: false };
    case 'start': {
      const s = msg.s;
      if (!s?.id || !Array.isArray(s.pts)) return b;
      const i = b.strokes.findIndex((x) => x.id === s.id);
      return { ...b, strokes: i < 0 ? [...b.strokes, s] : b.strokes.map((x, j) => (j === i ? s : x)) };
    }
    case 'more':
      return { ...b, strokes: b.strokes.map((x) => (x.id === msg.id ? { ...x, pts: [...x.pts, ...msg.pts] } : x)) };
    case 'undo':
      return { ...b, strokes: b.strokes.filter((x) => !(x.id === msg.id && x.by === from)) };
    case 'clear':
      return { ...b, strokes: [] };
    default:
      return b;
  }
}

/** A long stroke in pieces, each small enough for one data message. */
export function chunkPts(pts: number[], n = 400): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < pts.length; i += n) out.push(pts.slice(i, i + n));
  return out;
}

export const round4 = (v: number) => Math.round(v * 1e4) / 1e4;
