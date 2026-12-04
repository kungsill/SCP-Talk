// A whiteboard shared in a meeting. Points are 0..1 of the board's width and
// height, flat [x, y, x, y, ...], so every screen draws the same picture.
// Slides (a PDF or pictures) can be put under the drawing: their pages go from
// the presenter's browser to everyone's as pictures; each page keeps its own
// drawing, and the blank board keeps its own.

export interface Stroke {
  id: string;
  by: string; // identity of who drew it
  color: string;
  width: number; // thousandths of the board's width
  pts: number[];
  /** The slide page it was drawn on; none: the blank board. */
  pg?: number;
}

export interface Slides {
  id: string; // a new id for each deck opened
  name: string;
  pages: number;
  page: number; // shown now, from 0
  by: string; // the presenter: whose browser has the file and sends the pages
}

export interface Board {
  open: boolean;
  by: string; // who opened it (and answers late joiners)
  strokes: Stroke[];
  slides: Slides | null;
}

export const MAX_SLIDES = 300;

export type BoardMsg =
  | { t: 'open' }
  | { t: 'close' }
  | { t: 'start'; s: Stroke }
  | { t: 'more'; id: string; pts: number[] }
  | { t: 'undo'; id: string }
  | { t: 'clear' }
  | { t: 'sync' }
  /** `by`: the presenter, when someone else catches a latecomer up. */
  | { t: 'slides'; id: string; name: string; pages: number; by?: string }
  | { t: 'page'; page: number }
  | { t: 'noslides' }
  /** Asks the presenter for a page's picture (someone who joined late, or missed it). */
  | { t: 'need'; id: string; page: number };

export const emptyBoard: Board = { open: false, by: '', strokes: [], slides: null };

const blank = (s: Stroke) => s.pg === undefined;

/** The strokes on what is shown now: the current slide, or the blank board. */
export function pageStrokes(b: Board): Stroke[] {
  return b.slides ? b.strokes.filter((s) => s.pg === b.slides!.page) : b.strokes.filter(blank);
}

export function reduceBoard(b: Board, msg: BoardMsg, from: string): Board {
  switch (msg.t) {
    case 'open':
      return b.open ? { ...b, by: from } : { open: true, by: from, strokes: [], slides: null };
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
    case 'clear': {
      const here = new Set(pageStrokes(b).map((s) => s.id));
      return { ...b, strokes: b.strokes.filter((s) => !here.has(s.id)) };
    }
    case 'slides': {
      const pages = Math.floor(Number(msg.pages));
      if (!msg.id || typeof msg.id !== 'string' || !(pages >= 1 && pages <= MAX_SLIDES)) return b;
      const name = String(msg.name ?? '').slice(0, 200);
      // Same deck again (catching up): keep its drawing.
      if (b.slides?.id === msg.id) return { ...b, slides: { ...b.slides, name, pages } };
      const by = typeof msg.by === 'string' && msg.by ? msg.by : from;
      return { ...b, slides: { id: msg.id, name, pages, page: 0, by }, strokes: b.strokes.filter(blank) };
    }
    case 'page': {
      if (!b.slides) return b;
      const page = Math.min(b.slides.pages - 1, Math.max(0, Math.floor(Number(msg.page)) || 0));
      return page === b.slides.page ? b : { ...b, slides: { ...b.slides, page } };
    }
    case 'noslides':
      return b.slides ? { ...b, slides: null, strokes: b.strokes.filter(blank) } : b;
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
