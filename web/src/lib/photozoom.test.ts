import { describe, expect, it } from 'vitest';
import { FIT, MAX_ZOOM, clampView, contentSize, panBy, zoomAt } from './photozoom';

// A 1000×800 stage showing a tall 600×1200 picture: it fits as 400×800.
const stage = contentSize(1000, 800, 600, 1200);

describe('photo zoom', () => {
  it('fits a tall picture to the height of the stage', () => {
    expect(stage).toEqual({ w: 1000, h: 800, cw: 400, ch: 800 });
  });

  it('keeps the point under the cursor still while zooming', () => {
    const p = { x: 50, y: -200 }; // from the stage centre
    const v = zoomAt(FIT, 3, p, stage); // 1200×2400: wider and taller than the stage
    expect(v.scale).toBe(3);
    // The picture point that was under p: (p - offset) / scale. It must still be at p.
    const before = { x: (p.x - FIT.x) / FIT.scale, y: (p.y - FIT.y) / FIT.scale };
    expect(v.x + before.x * v.scale).toBeCloseTo(p.x);
    expect(v.y + before.y * v.scale).toBeCloseTo(p.y);
  });

  it('stays between fit and the largest zoom', () => {
    expect(zoomAt(FIT, 0.3, { x: 50, y: 50 }, stage)).toEqual(FIT);
    expect(zoomAt(FIT, 40, { x: 0, y: 0 }, stage).scale).toBe(MAX_ZOOM);
  });

  it('does not let the picture be dragged past its edges', () => {
    const v = zoomAt(FIT, 2, { x: 0, y: 0 }, stage); // 800×1600 on a 1000×800 stage
    const far = panBy(v, 5000, 5000, stage);
    expect(far.x).toBe(0); // narrower than the stage: stays centred
    expect(far.y).toBe(400); // (1600 - 800) / 2
    expect(panBy(v, -5000, -5000, stage).y).toBe(-400);
  });

  it('returns to fit when zoomed all the way out', () => {
    expect(clampView({ scale: 1, x: 120, y: -40 }, stage)).toEqual(FIT);
  });
});
