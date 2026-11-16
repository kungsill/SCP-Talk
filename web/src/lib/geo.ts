// Clock-in area geometry, mirroring server/internal/geo. The server decides;
// this only enables the button and shows how far away the boundary is.
import type { AttendanceSettings } from './api';

export type LatLng = [number, number];

const M_PER_DEG = 111320;

/** x (east) and y (north) in metres relative to origin. */
function project(o: LatLng, p: LatLng): [number, number] {
  return [(p[1] - o[1]) * M_PER_DEG * Math.cos((o[0] * Math.PI) / 180), (p[0] - o[0]) * M_PER_DEG];
}

const edges = (poly: LatLng[]) => poly.map((p, i) => [poly[(i + poly.length - 1) % poly.length], p] as const);

export function contains(poly: LatLng[], p: LatLng): boolean {
  let inside = false;
  for (const [a, b] of edges(poly)) {
    const [xa, ya] = project(p, a);
    const [xb, yb] = project(p, b);
    if (ya > 0 !== yb > 0 && 0 < xb + ((0 - yb) * (xa - xb)) / (ya - yb)) inside = !inside;
  }
  return inside;
}

export function distanceToEdgeM(poly: LatLng[], p: LatLng): number {
  let best = Infinity;
  for (const [a, b] of edges(poly)) {
    const [ax, ay] = project(p, a);
    const [bx, by] = project(p, b);
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

export function distanceM(a: LatLng, b: LatLng): number {
  const [x, y] = project(a, b);
  return Math.hypot(x, y);
}

export function areaM2(poly: LatLng[]): number {
  if (poly.length < 3) return 0;
  const xy = poly.map((p) => project(poly[0], p));
  let sum = 0;
  xy.forEach(([x, y], i) => {
    const [nx, ny] = xy[(i + 1) % xy.length];
    sum += x * ny - nx * y;
  });
  return Math.abs(sum) / 2;
}

export function perimeterM(poly: LatLng[]): number {
  return poly.length < 2 ? 0 : edges(poly).reduce((s, [a, b]) => s + distanceM(a, b), 0);
}

export function selfIntersects(poly: LatLng[]): boolean {
  const n = poly.length;
  if (n < 4) return false;
  const xy = poly.map((p) => project(poly[0], p));
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const [p1, p2, q1, q2] = [xy[i], xy[(i + 1) % n], xy[j], xy[(j + 1) % n]];
      const d = [cross(q1, q2, p1), cross(q1, q2, p2), cross(p1, p2, q1), cross(p1, p2, q2)];
      if (d.every((v) => v !== 0) && d[0] > 0 !== d[1] > 0 && d[2] > 0 !== d[3] > 0) return true;
    }
  }
  return false;
}

export interface AreaState {
  kind: 'free' | 'waiting' | 'inside' | 'outside';
  distanceM?: number;
}

/** Whether the clock-in button should be enabled at this position. */
export function areaStatus(s: AttendanceSettings, pos: { lat: number; lng: number; accuracy: number } | null): AreaState {
  if (s.areaMode === 'none' || (s.areaMode === 'circle' && (s.officeLat == null || s.officeLng == null))) return { kind: 'free' };
  if (!pos) return { kind: 'waiting' };
  const me: LatLng = [pos.lat, pos.lng];
  if (s.areaMode === 'circle') {
    const d = distanceM([s.officeLat!, s.officeLng!], me);
    const allowed = s.officeRadiusM + Math.min(pos.accuracy, 100);
    return d <= allowed ? { kind: 'inside' } : { kind: 'outside', distanceM: d - s.officeRadiusM };
  }
  const d = distanceToEdgeM(s.areaPolygon, me);
  if (contains(s.areaPolygon, me) || d <= s.areaMarginM) return { kind: 'inside' };
  return { kind: 'outside', distanceM: d };
}
