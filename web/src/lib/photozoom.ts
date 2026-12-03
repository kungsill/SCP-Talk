// Zoom and pan for the photo viewer. Offsets are in pixels from the stage
// centre; the picture is drawn fitted (object-fit: contain), then moved by
// (x, y) and scaled by `scale` around its centre.

export type View = { scale: number; x: number; y: number };
/** The stage and the fitted picture inside it. */
export type Size = { w: number; h: number; cw: number; ch: number };

export const MAX_ZOOM = 5;
export const FIT: View = { scale: 1, x: 0, y: 0 };

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The stage size and the size of a picture fitted into it. */
export function contentSize(w: number, h: number, naturalW: number, naturalH: number): Size {
  if (!naturalW || !naturalH) return { w, h, cw: w, ch: h };
  const fit = Math.min(w / naturalW, h / naturalH);
  return { w, h, cw: naturalW * fit, ch: naturalH * fit };
}

/** Keep the picture covering what it can: no dragging past its edges. */
export function clampView(v: View, s: Size): View {
  if (v.scale <= 1.001) return FIT;
  const mx = Math.max(0, (v.scale * s.cw - s.w) / 2);
  const my = Math.max(0, (v.scale * s.ch - s.h) / 2);
  return { scale: v.scale, x: clamp(v.x, -mx, mx) || 0, y: clamp(v.y, -my, my) || 0 };
}

/** Zoom to `scale`, keeping the point p (from the stage centre) where it is. */
export function zoomAt(v: View, scale: number, p: { x: number; y: number }, s: Size): View {
  const next = clamp(scale, 1, MAX_ZOOM);
  const k = next / v.scale;
  return clampView({ scale: next, x: p.x - (p.x - v.x) * k, y: p.y - (p.y - v.y) * k }, s);
}

export function panBy(v: View, dx: number, dy: number, s: Size): View {
  return clampView({ scale: v.scale, x: v.x + dx, y: v.y + dy }, s);
}
