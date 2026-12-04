import { describe, expect, it } from 'vitest';
import { pickFocus, tileWidth, TILE_STEPS } from './meetroom';
import { newPoll, reducePolls, tally, type Poll } from './meetpoll';
import { chunkPts, emptyBoard, pageStrokes, reduceBoard, type Stroke } from './board';

describe('meeting layout', () => {
  it('tile sizes: step 0 fits everyone, then fixed widths', () => {
    expect(tileWidth(0)).toBeNull();
    expect(tileWidth(1)).toBe(TILE_STEPS[1]);
    expect(tileWidth(99)).toBe(TILE_STEPS[TILE_STEPS.length - 1]);
  });

  it('the big picture: a shared screen, else whoever spoke last (not me), else the first', () => {
    const t = (id: string, o: Partial<{ isLocal: boolean; isScreen: boolean; lastSpokeAt: number }> = {}) => ({ id, isLocal: false, isScreen: false, lastSpokeAt: 0, ...o });
    expect(pickFocus([t('a'), t('b', { isScreen: true })])).toBe('b');
    expect(pickFocus([t('me', { isLocal: true, lastSpokeAt: 9 }), t('a', { lastSpokeAt: 3 }), t('b', { lastSpokeAt: 5 })])).toBe('b');
    expect(pickFocus([t('me', { isLocal: true }), t('a')])).toBe('a');
    expect(pickFocus([t('me', { isLocal: true })])).toBe('me');
    expect(pickFocus([])).toBeNull();
  });
});

describe('meeting poll', () => {
  const p = newPoll(' สั่งข้าวร้านไหน ', ['ป้าแดง', ' ', 'ลุงดำ'], 'host', 'หัวหน้า', 'p1')!;

  it('a poll needs a question and two answers', () => {
    expect(p.options).toEqual(['ป้าแดง', 'ลุงดำ']);
    expect(p.question).toBe('สั่งข้าวร้านไหน');
    expect(newPoll('q', ['a'], 'h', 'h', 'x')).toBeNull();
    expect(newPoll('  ', ['a', 'b'], 'h', 'h', 'x')).toBeNull();
    expect(newPoll('q', ['1', '2', '3', '4', '5', '6', '7'], 'h', 'h', 'x')?.options).toHaveLength(6);
  });

  it('votes count once per person and only while open; only its maker changes a poll', () => {
    let ps: Poll[] = reducePolls([], { t: 'state', poll: p }, 'host');
    ps = reducePolls(ps, { t: 'vote', id: 'p1', option: 0 }, 'a');
    ps = reducePolls(ps, { t: 'vote', id: 'p1', option: 1 }, 'a'); // changed their mind
    ps = reducePolls(ps, { t: 'vote', id: 'p1', option: 1 }, 'b');
    ps = reducePolls(ps, { t: 'vote', id: 'p1', option: 7 }, 'c'); // no such answer
    expect(tally(ps[0])).toEqual({ counts: [0, 2], total: 2, pct: [0, 100] });
    expect(reducePolls(ps, { t: 'state', poll: { ...p, open: false } }, 'mallory')[0].open).toBe(true);
    ps = reducePolls(ps, { t: 'state', poll: { ...ps[0], open: false } }, 'host');
    ps = reducePolls(ps, { t: 'vote', id: 'p1', option: 0 }, 'd');
    expect(tally(ps[0]).total).toBe(2);
  });
});

describe('whiteboard', () => {
  const s: Stroke = { id: 's1', by: 'a', color: '#000', width: 3, pts: [0.1, 0.1, 0.2, 0.2] };

  it('strokes grow, and only their drawer takes one back', () => {
    let b = reduceBoard(emptyBoard, { t: 'open' }, 'host');
    expect(b).toMatchObject({ open: true, by: 'host' });
    b = reduceBoard(b, { t: 'start', s }, 'a');
    b = reduceBoard(b, { t: 'more', id: 's1', pts: [0.3, 0.3] }, 'a');
    expect(b.strokes[0].pts).toEqual([0.1, 0.1, 0.2, 0.2, 0.3, 0.3]);
    expect(reduceBoard(b, { t: 'undo', id: 's1' }, 'b').strokes).toHaveLength(1);
    expect(reduceBoard(b, { t: 'undo', id: 's1' }, 'a').strokes).toHaveLength(0);
    // The same stroke again (from catching up) replaces it, not twice.
    expect(reduceBoard(b, { t: 'start', s: { ...s, pts: [0, 0] } }, 'host').strokes).toHaveLength(1);
    expect(reduceBoard(b, { t: 'clear' }, 'host').strokes).toEqual([]);
    expect(reduceBoard(b, { t: 'close' }, 'host').open).toBe(false);
  });

  it('slides: each page keeps its own drawing; the blank board keeps its own too', () => {
    let b = reduceBoard(emptyBoard, { t: 'open' }, 'host');
    b = reduceBoard(b, { t: 'start', s }, 'a'); // on the blank board
    b = reduceBoard(b, { t: 'slides', id: 'd1', name: 'งบ.pdf', pages: 3 }, 'host');
    expect(b.slides).toEqual({ id: 'd1', name: 'งบ.pdf', pages: 3, page: 0, by: 'host' });
    expect(pageStrokes(b)).toEqual([]);
    b = reduceBoard(b, { t: 'start', s: { ...s, id: 'p0', pg: 0 } }, 'a');
    b = reduceBoard(b, { t: 'page', page: 2 }, 'host');
    expect(pageStrokes(b)).toEqual([]);
    b = reduceBoard(b, { t: 'start', s: { ...s, id: 'p2', pg: 2 } }, 'a');
    // Clearing wipes this page only.
    expect(pageStrokes(reduceBoard(b, { t: 'clear' }, 'host'))).toEqual([]);
    expect(reduceBoard(b, { t: 'clear' }, 'host').strokes.map((x) => x.id)).toEqual(['s1', 'p0']);
    b = reduceBoard(b, { t: 'page', page: 0 }, 'host');
    expect(pageStrokes(b).map((x) => x.id)).toEqual(['p0']);
    // Pages stay in range.
    expect(reduceBoard(b, { t: 'page', page: 9 }, 'host').slides?.page).toBe(2);
    expect(reduceBoard(b, { t: 'page', page: -1 }, 'host').slides?.page).toBe(0);
    // A new deck starts clean; closing the slides goes back to the blank board's drawing.
    expect(reduceBoard(b, { t: 'slides', id: 'd2', name: 'x.pdf', pages: 1 }, 'host').strokes.map((x) => x.id)).toEqual(['s1']);
    const back = reduceBoard(b, { t: 'noslides' }, 'host');
    expect(back.slides).toBeNull();
    expect(pageStrokes(back).map((x) => x.id)).toEqual(['s1']);
    // Nonsense is ignored.
    expect(reduceBoard(b, { t: 'slides', id: '', name: 'x', pages: 0 }, 'host')).toBe(b);
    expect(reduceBoard(b, { t: 'slides', id: 'd3', name: 'x', pages: 5000 }, 'host')).toBe(b);
    expect(reduceBoard(emptyBoard, { t: 'page', page: 1 }, 'host')).toBe(emptyBoard);
  });

  it('long strokes go in pieces small enough to send', () => {
    const pts = Array.from({ length: 1000 }, (_, i) => i);
    const parts = chunkPts(pts, 400);
    expect(parts.map((x) => x.length)).toEqual([400, 400, 200]);
    expect(parts.flat()).toEqual(pts);
  });
});
