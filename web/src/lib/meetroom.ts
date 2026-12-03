// Meeting room layout: how big the pictures are and who is shown big.

/** Smallest tile width per step of the size slider; step 0 fits everyone on the screen. */
export const TILE_STEPS = [0, 200, 300, 420, 600];

export function tileWidth(step: number): number | null {
  const i = Math.min(TILE_STEPS.length - 1, Math.max(0, Math.round(step)));
  return i === 0 ? null : TILE_STEPS[i];
}

export type Layout = 'grid' | 'speaker' | 'top';

export interface FocusCandidate {
  id: string;
  isLocal: boolean;
  isScreen: boolean;
  lastSpokeAt: number; // ms, 0 when never
}

/** Who is shown big: a shared screen first, else whoever spoke last (not yourself), else the first other person. */
export function pickFocus(ts: FocusCandidate[]): string | null {
  const screen = ts.find((t) => t.isScreen);
  if (screen) return screen.id;
  const others = ts.filter((t) => !t.isLocal);
  if (!others.length) return ts[0]?.id ?? null;
  const spoke = [...others].sort((a, b) => b.lastSpokeAt - a.lastSpokeAt)[0];
  return spoke.id;
}

/** Data messages between the people in a meeting (LiveKit data channel). */
export const TOPIC = { react: 'scp.react', hand: 'scp.hand', poll: 'scp.poll', board: 'scp.board' } as const;

const enc = new TextEncoder();
const dec = new TextDecoder();
export const pack = (v: unknown) => enc.encode(JSON.stringify(v));
export function unpack<T>(b: Uint8Array): T | null {
  try {
    return JSON.parse(dec.decode(b)) as T;
  } catch {
    return null;
  }
}
