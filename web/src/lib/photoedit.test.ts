import { describe, expect, it } from 'vitest';
import { arrowHead, clampCrop, snapLine, squareUp, trianglePts, dragCrop, editedName, mosaicBlock, push, redo, replaceAt, sizeAfter, strokeWidth, undo, workSize, type History, type Op } from './photoedit';

describe('photo edit', () => {
  it('replay size: a turn swaps the sides, a crop sets them', () => {
    expect(sizeAfter(1000, 500, [])).toEqual({ w: 1000, h: 500 });
    expect(sizeAfter(1000, 500, [{ k: 'rotate' }])).toEqual({ w: 500, h: 1000 });
    expect(sizeAfter(1000, 500, [{ k: 'rotate' }, { k: 'crop', rect: { x: 0, y: 0, w: 200, h: 300 } }])).toEqual({ w: 200, h: 300 });
    expect(sizeAfter(1000, 500, [{ k: 'rotate' }, { k: 'rotate' }])).toEqual({ w: 1000, h: 500 });
  });

  it('history: undo and redo, a new edit drops what was undone', () => {
    const pen: Op = { k: 'pen', pts: [{ x: 1, y: 1 }], color: '#ef4444', width: 4 };
    let h: History = { ops: [], redo: [] };
    h = push(push(h, pen), { k: 'rotate' });
    expect(h.ops).toHaveLength(2);
    h = undo(h);
    expect(h.ops).toEqual([pen]);
    expect(h.redo).toEqual([{ k: 'rotate' }]);
    expect(redo(h).ops).toEqual([pen, { k: 'rotate' }]);
    expect(push(h, pen).redo).toEqual([]);
    expect(undo({ ops: [], redo: [] })).toEqual({ ops: [], redo: [] });
    expect(replaceAt(h, 0, { k: 'rotate' }).ops).toEqual([{ k: 'rotate' }]);
  });

  it('clampCrop keeps the frame inside the picture and not too small', () => {
    expect(clampCrop({ x: -20, y: 10, w: 100, h: 100 }, 500, 400)).toEqual({ x: 0, y: 10, w: 100, h: 100 });
    expect(clampCrop({ x: 450, y: 0, w: 100, h: 100 }, 500, 400)).toEqual({ x: 450, y: 0, w: 50, h: 100 });
    expect(clampCrop({ x: 10, y: 10, w: 3, h: 2 }, 500, 400)).toEqual({ x: 10, y: 10, w: 16, h: 16 });
    expect(clampCrop({ x: 495, y: 395, w: 3, h: 2 }, 500, 400)).toEqual({ x: 484, y: 384, w: 16, h: 16 });
  });

  it('dragCrop: corners resize, the middle moves and stays inside', () => {
    const r = { x: 100, y: 100, w: 200, h: 100 };
    expect(dragCrop(r, 'se', 50, 20, 500, 400)).toEqual({ x: 100, y: 100, w: 250, h: 120 });
    expect(dragCrop(r, 'nw', -50, -20, 500, 400)).toEqual({ x: 50, y: 80, w: 250, h: 120 });
    expect(dragCrop(r, 'move', 1000, -1000, 500, 400)).toEqual({ x: 300, y: 0, w: 200, h: 100 });
    // A corner dragged past the opposite one stops at the smallest size.
    expect(dragCrop(r, 'se', -500, 0, 500, 400)).toEqual({ x: 100, y: 100, w: 16, h: 100 });
  });

  it('sizes follow the picture', () => {
    expect(workSize(5120, 2560)).toEqual({ w: 2560, h: 1280 });
    expect(workSize(800, 600)).toEqual({ w: 800, h: 600 });
    expect(mosaicBlock(600, 400)).toBe(13);
    expect(mosaicBlock(1200, 800)).toBe(27);
    expect(mosaicBlock(100, 100)).toBe(8);
    expect(strokeWidth(3, 800, 400)).toBe(6);
    expect(strokeWidth(1, 100, 50)).toBeGreaterThanOrEqual(1);
  });

  it('names and arrow heads', () => {
    expect(editedName('a.png')).toBe('a-แก้ไข.jpg');
    expect(editedName('รูป')).toBe('รูป-แก้ไข.jpg');
    const [tip, l, r] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 4);
    expect(tip).toEqual({ x: 100, y: 0 });
    expect(l.x).toBeLessThan(100);
    expect(l.y).toBeCloseTo(-r.y);
  });

  it('shapes: a triangle points the way it was dragged, Shift makes it even', () => {
    // Dragged down: the point at the top middle, the base along the bottom.
    expect(trianglePts({ x: 0, y: 0 }, { x: 100, y: 80 })).toEqual([{ x: 50, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }]);
    // Dragged up: upside down.
    expect(trianglePts({ x: 0, y: 80 }, { x: 100, y: 0 })[0]).toEqual({ x: 50, y: 80 });
    expect(squareUp({ x: 10, y: 10 }, { x: 110, y: 40 })).toEqual({ x: 110, y: 110 });
    expect(squareUp({ x: 10, y: 10 }, { x: -20, y: 70 })).toEqual({ x: -50, y: 70 });
  });

  it('Shift keeps a straight line level, upright or at 45°', () => {
    // The line keeps its length and only turns.
    expect(snapLine({ x: 0, y: 0 }, { x: 100, y: 8 })).toEqual({ x: Math.round(Math.hypot(100, 8) * 1e6) / 1e6, y: 0 });
    const up = snapLine({ x: 0, y: 0 }, { x: -6, y: 90 });
    expect(up.x).toBeCloseTo(0);
    expect(up.y).toBeCloseTo(Math.hypot(6, 90));
    const d = snapLine({ x: 0, y: 0 }, { x: 70, y: -64 });
    expect(d.x).toBeCloseTo(-d.y);
    expect(Math.hypot(d.x, d.y)).toBeCloseTo(Math.hypot(70, 64));
  });
});
