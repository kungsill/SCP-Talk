// Zoom for the file readers (PDF, Word, Excel, PowerPoint): buttons step
// through usual sizes, a pinch or Ctrl+wheel goes anywhere in between.

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;
const STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 2.5, 3, 4];

export function clampZoom(z: number): number {
  return Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) * 100) / 100;
}

/** The next usual size up (dir 1) or down (dir -1). */
export function stepZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return STEPS.find((s) => s > z + 0.001) ?? MAX_ZOOM;
  return [...STEPS].reverse().find((s) => s < z - 0.001) ?? MIN_ZOOM;
}

/** Where to scroll after the content grows k times, to keep the middle of the view in place. */
export function keepCentre(scroll: number, view: number, k: number): number {
  return Math.max(0, (scroll + view / 2) * k - view / 2);
}
