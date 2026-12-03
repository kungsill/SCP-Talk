import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM, clampZoom, keepCentre, stepZoom } from './readzoom';

describe('reader zoom', () => {
  it('steps through the usual sizes', () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.1, 1)).toBe(1.25); // after a pinch: to the next step up
    expect(stepZoom(1.1, -1)).toBe(1);
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });

  it('keeps a pinch between the smallest and largest size', () => {
    expect(clampZoom(0.2)).toBe(MIN_ZOOM);
    expect(clampZoom(9)).toBe(MAX_ZOOM);
    expect(clampZoom(1.2345)).toBe(1.23);
  });

  it('keeps the middle of the screen on the same spot of the page', () => {
    // 600 px tall view scrolled to 1000: the middle is at 1300. Twice as big: 2600, so scroll to 2300.
    expect(keepCentre(1000, 600, 2)).toBe(2300);
    expect(keepCentre(0, 600, 0.5)).toBe(0); // never above the top
  });
});
