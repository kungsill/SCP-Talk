// Face measurements in the browser, used only to guide the person through a
// scan (the server measures the pictures again and decides). The landmark
// indices and formulas match tools/face_service/face_service.py.

import type { FaceLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';

export type FaceStep = 'front' | 'turn_left' | 'turn_right' | 'blink' | 'smile';

export const stepLabel: Record<FaceStep, string> = {
  front: 'มองตรงที่กล้อง',
  turn_left: 'หันซ้าย',
  turn_right: 'หันขวา',
  blink: 'หลับตาสักครู่',
  smile: 'ยิ้ม',
};

// Slightly stricter than the server so a captured picture passes there too
// (server: turn 0.15, closed eyes 0.5, smile 0.5). Light is the face's mean
// grey 0..255: below `dim` the screen turns white to light the face, below
// `dark` the person is told (the server still matches dim faces well).
export const LIMITS = { frontYaw: 0.08, turnYaw: 0.18, eyesOpen: 0.3, blink: 0.55, smile: 0.55, mask: 30, dim: 70, dark: 40 };

const NOSE = 1;
const EDGE_IMAGE_LEFT = 234;
const EDGE_IMAGE_RIGHT = 454;
const FOREHEAD = [151, 9, 108, 337];
const LOWER_FACE = [199, 175, 207, 427];

export interface FaceMetrics {
  faces: number;
  yaw: number; // + = the person's left (raw, unmirrored picture)
  blink: number;
  smile: number;
  mask: number;
  /** Mean grey of the face (of the whole picture when no single face), 0..255. */
  light: number;
}

/** Nose offset from the face's middle as a share of face width. */
export function yawScore(p: NormalizedLandmark[], width: number): number {
  const l = p[EDGE_IMAGE_LEFT].x * width;
  const r = p[EDGE_IMAGE_RIGHT].x * width;
  const n = p[NOSE].x * width;
  const w = r - l;
  return Math.abs(w) < 1e-6 ? 0 : (n - (l + r) / 2) / w;
}

/** sRGB (0–255) to CIELAB (D65). */
export function toLab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function patchMean(img: ImageData, p: NormalizedLandmark[], idx: number[], radius: number): [number, number, number] {
  let n = 0;
  const sum = [0, 0, 0];
  for (const i of idx) {
    const cx = Math.round(p[i].x * img.width);
    const cy = Math.round(p[i].y * img.height);
    for (let y = Math.max(0, cy - radius); y <= Math.min(img.height - 1, cy + radius); y++) {
      for (let x = Math.max(0, cx - radius); x <= Math.min(img.width - 1, cx + radius); x++) {
        const o = (y * img.width + x) * 4;
        const lab = toLab(img.data[o], img.data[o + 1], img.data[o + 2]);
        sum[0] += lab[0];
        sum[1] += lab[1];
        sum[2] += lab[2];
        n++;
      }
    }
  }
  return n ? [sum[0] / n, sum[1] / n, sum[2] / n] : [0, 0, 0];
}

/** Colour distance between forehead skin and chin/lower cheeks (a face covering). */
export function maskScore(img: ImageData, p: NormalizedLandmark[]): number {
  const faceW = Math.hypot((p[EDGE_IMAGE_RIGHT].x - p[EDGE_IMAGE_LEFT].x) * img.width, (p[EDGE_IMAGE_RIGHT].y - p[EDGE_IMAGE_LEFT].y) * img.height);
  const radius = Math.max(2, Math.round(faceW * 0.04));
  const a = patchMean(img, p, FOREHEAD, radius);
  const b = patchMean(img, p, LOWER_FACE, radius);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** How far along the step a frame is, 0..1 (1: shown), for the bar under the camera. */
export function stepProgress(step: FaceStep, m: FaceMetrics): number {
  if (m.faces !== 1) return 0;
  const part = (v: number, full: number) => Math.max(0, Math.min(1, v / full));
  switch (step) {
    case 'front':
      return stepShown('front', m) ? 1 : part(LIMITS.frontYaw * 3 - Math.abs(m.yaw), LIMITS.frontYaw * 3);
    case 'turn_left':
      return part(m.yaw, LIMITS.turnYaw);
    case 'turn_right':
      return part(-m.yaw, LIMITS.turnYaw);
    case 'blink':
      return part(m.blink, LIMITS.blink);
    case 'smile':
      return part(m.smile, LIMITS.smile);
  }
}

/** Mean grey (0..255) of a box of the picture, sampling every few pixels. */
export function meanLight(img: ImageData, x0: number, y0: number, x1: number, y1: number): number {
  const ax = Math.max(0, Math.floor(x0));
  const ay = Math.max(0, Math.floor(y0));
  const bx = Math.min(img.width, Math.ceil(x1));
  const by = Math.min(img.height, Math.ceil(y1));
  const step = Math.max(1, Math.round(Math.min(bx - ax, by - ay) / 40));
  let sum = 0;
  let n = 0;
  for (let y = ay; y < by; y += step) {
    for (let x = ax; x < bx; x += step) {
      const o = (y * img.width + x) * 4;
      sum += 0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2];
      n++;
    }
  }
  return n ? sum / n : 0;
}

/** Whether a measured frame shows the step (for live guidance). */
export function stepShown(step: FaceStep, m: FaceMetrics): boolean {
  if (m.faces !== 1 || m.mask > LIMITS.mask) return false;
  switch (step) {
    case 'front':
      return Math.abs(m.yaw) < LIMITS.frontYaw && m.blink < LIMITS.eyesOpen;
    case 'turn_left':
      return m.yaw > LIMITS.turnYaw;
    case 'turn_right':
      return m.yaw < -LIMITS.turnYaw;
    case 'blink':
      return m.blink > LIMITS.blink;
    case 'smile':
      return m.smile > LIMITS.smile;
  }
}

/**
 * WebAssembly is allowed only on a page loaded at /attendance (the server's
 * content policy). After moving here inside the app, reload once to get it.
 * Returns false while the page reloads.
 */
export function ensureWasmAllowed(): boolean {
  try {
    new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    try {
      sessionStorage.removeItem('face-wasm-reload');
    } catch {
      /* ignore */
    }
    return true;
  } catch {
    let reloaded = false;
    try {
      reloaded = sessionStorage.getItem('face-wasm-reload') === location.pathname;
      sessionStorage.setItem('face-wasm-reload', location.pathname);
    } catch {
      /* storage blocked: reload anyway */
    }
    if (reloaded) return true; // already tried; let loading fail with a message
    location.reload();
    return false;
  }
}

let loading: Promise<FaceLandmarker> | null = null;

/** MediaPipe Face Landmarker, served from this site (/face/), loaded once. */
export function loadLandmarker(): Promise<FaceLandmarker> {
  if (!loading) {
    loading = (async () => {
      const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
      const files = await FilesetResolver.forVisionTasks('/face/wasm');
      const options = (delegate: 'GPU' | 'CPU') => ({
        baseOptions: { modelAssetPath: '/face/face_landmarker.task', delegate },
        runningMode: 'VIDEO' as const,
        numFaces: 2,
        outputFaceBlendshapes: true,
      });
      try {
        return await FaceLandmarker.createFromOptions(files, options('GPU'));
      } catch {
        return FaceLandmarker.createFromOptions(files, options('CPU'));
      }
    })();
    loading.catch(() => (loading = null));
  }
  return loading;
}

/** Measures one frame drawn on canvas. */
export function measure(lm: FaceLandmarker, canvas: HTMLCanvasElement, at: number): FaceMetrics {
  const r = lm.detectForVideo(canvas, at);
  const faces = r.faceLandmarks.length;
  const img = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height);
  if (faces !== 1) return { faces, yaw: 0, blink: 0, smile: 0, mask: 0, light: meanLight(img, 0, 0, img.width, img.height) };
  const p = r.faceLandmarks[0];
  const shapes = new Map((r.faceBlendshapes[0]?.categories ?? []).map((c) => [c.categoryName, c.score]));
  const xs = p.map((q) => q.x * img.width);
  const ys = p.map((q) => q.y * img.height);
  return {
    light: meanLight(img, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)),
    faces,
    yaw: yawScore(p, canvas.width),
    blink: Math.min(shapes.get('eyeBlinkLeft') ?? 0, shapes.get('eyeBlinkRight') ?? 0),
    smile: ((shapes.get('mouthSmileLeft') ?? 0) + (shapes.get('mouthSmileRight') ?? 0)) / 2,
    mask: maskScore(img, p),
  };
}
