// Drawing the edit steps of lib/photoedit onto canvases (browser only).
import { arrowHead, mosaicBlock, trianglePts, workSize, type Op, type Pt } from './photoedit';

export function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d')!;

export function copyCanvas(c: HTMLCanvasElement): HTMLCanvasElement {
  const n = newCanvas(c.width, c.height);
  ctx2d(n).drawImage(c, 0, 0);
  return n;
}

/** The picture to edit, its long side at most 2560 px. Throws if the browser cannot read it (HEIC on most browsers). */
export async function loadSource(blob: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob); // turned the way the camera meant (EXIF)
  try {
    const { w, h } = workSize(bmp.width, bmp.height);
    const c = newCanvas(w, h);
    const g = ctx2d(c);
    g.fillStyle = '#fff'; // see-through PNGs become white, as in a JPEG
    g.fillRect(0, 0, w, h);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, w, h);
    return c;
  } finally {
    bmp.close();
  }
}

/** The whole picture in big squares; blurring copies parts of it. */
export function mosaicOf(c: HTMLCanvasElement): HTMLCanvasElement {
  const b = mosaicBlock(c.width, c.height);
  const small = newCanvas(Math.ceil(c.width / b), Math.ceil(c.height / b));
  const s = ctx2d(small);
  s.imageSmoothingQuality = 'high';
  s.drawImage(c, 0, 0, c.width / b, c.height / b);
  const big = newCanvas(c.width, c.height);
  const g = ctx2d(big);
  g.imageSmoothingEnabled = false;
  g.drawImage(small, 0, 0, small.width * b, small.height * b);
  return big;
}

export function fontFor(px: number): string {
  const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
  return `600 ${px}px ${family}`;
}

export function measureText(text: string, px: number): number {
  const g = ctx2d(newCanvas(1, 1));
  g.font = fontFor(px);
  return Math.max(...text.split('\n').map((l) => g.measureText(l).width), px / 2);
}

function path(g: CanvasRenderingContext2D, pts: Pt[]) {
  g.beginPath();
  g.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) g.lineTo(pts[0].x + 0.01, pts[0].y); // a tap still leaves a dot
  for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
}

/**
 * Draws a step that does not change the picture's size onto `c`. `mosaic` is
 * mosaicOf(c) as it was before the step (made here when not given).
 */
export function drawOp(c: HTMLCanvasElement, op: Op, mosaic?: HTMLCanvasElement) {
  const g = ctx2d(c);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  switch (op.k) {
    case 'pen':
      if (!op.pts.length) break;
      g.strokeStyle = op.color;
      g.lineWidth = op.width;
      path(g, op.pts);
      g.stroke();
      break;
    case 'rect':
      g.strokeStyle = op.color;
      g.lineWidth = op.width;
      g.strokeRect(Math.min(op.a.x, op.b.x), Math.min(op.a.y, op.b.y), Math.abs(op.a.x - op.b.x), Math.abs(op.a.y - op.b.y));
      break;
    case 'ellipse':
      g.strokeStyle = op.color;
      g.lineWidth = op.width;
      g.beginPath();
      g.ellipse((op.a.x + op.b.x) / 2, (op.a.y + op.b.y) / 2, Math.abs(op.a.x - op.b.x) / 2, Math.abs(op.a.y - op.b.y) / 2, 0, 0, Math.PI * 2);
      g.stroke();
      break;
    case 'line':
      g.strokeStyle = op.color;
      g.lineWidth = op.width;
      path(g, [op.a, op.b]);
      g.stroke();
      break;
    case 'triangle':
      g.strokeStyle = op.color;
      g.lineWidth = op.width;
      path(g, trianglePts(op.a, op.b));
      g.closePath();
      g.stroke();
      break;
    case 'arrow': {
      const [tip, l, r] = arrowHead(op.a, op.b, op.width);
      g.strokeStyle = g.fillStyle = op.color;
      g.lineWidth = op.width;
      // The line stops inside the head so its round end does not poke out of the point.
      const mid = { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 };
      path(g, [op.a, mid]);
      g.stroke();
      g.beginPath();
      g.moveTo(tip.x, tip.y);
      g.lineTo(l.x, l.y);
      g.lineTo(r.x, r.y);
      g.closePath();
      g.fill();
      break;
    }
    case 'text': {
      if (!op.text) break;
      g.font = fontFor(op.size);
      g.textBaseline = 'top';
      const light = ['#ffffff', '#facc15'].includes(op.color);
      g.strokeStyle = light ? 'rgba(0,0,0,.75)' : 'rgba(255,255,255,.9)';
      g.lineWidth = Math.max(2, op.size / 7);
      g.fillStyle = op.color;
      op.text.split('\n').forEach((line, i) => {
        const y = op.at.y + i * op.size * 1.3;
        g.strokeText(line, op.at.x, y);
        g.fillText(line, op.at.x, y);
      });
      break;
    }
    case 'blur': {
      if (!op.pts.length) break;
      const m = mosaic ?? mosaicOf(c);
      const t = newCanvas(c.width, c.height);
      const tg = ctx2d(t);
      tg.lineCap = 'round';
      tg.lineJoin = 'round';
      tg.lineWidth = op.width;
      tg.strokeStyle = '#000';
      path(tg, op.pts);
      tg.stroke();
      tg.globalCompositeOperation = 'source-in';
      tg.drawImage(m, 0, 0);
      g.drawImage(t, 0, 0);
      break;
    }
    case 'blurRect': {
      const m = mosaic ?? mosaicOf(c);
      const x = Math.max(0, Math.min(op.a.x, op.b.x));
      const y = Math.max(0, Math.min(op.a.y, op.b.y));
      const w = Math.min(c.width - x, Math.abs(op.a.x - op.b.x));
      const h = Math.min(c.height - y, Math.abs(op.a.y - op.b.y));
      if (w >= 1 && h >= 1) g.drawImage(m, x, y, w, h, x, y, w, h);
      break;
    }
  }
  g.restore();
}

/** One step on `c`: a turn or a crop gives a new canvas, the rest draw on `c` itself. */
export function apply(c: HTMLCanvasElement, op: Op): HTMLCanvasElement {
  if (op.k === 'rotate') {
    const n = newCanvas(c.height, c.width);
    const g = ctx2d(n);
    g.translate(n.width, 0);
    g.rotate(Math.PI / 2); // clockwise
    g.drawImage(c, 0, 0);
    return n;
  }
  if (op.k === 'crop') {
    const n = newCanvas(op.rect.w, op.rect.h);
    ctx2d(n).drawImage(c, op.rect.x, op.rect.y, op.rect.w, op.rect.h, 0, 0, op.rect.w, op.rect.h);
    return n;
  }
  drawOp(c, op);
  return c;
}

/** The source with every step, on a new canvas (the source is not changed). */
export function render(src: HTMLCanvasElement, ops: Op[]): HTMLCanvasElement {
  let c = copyCanvas(src);
  for (const op of ops) c = apply(c, op);
  return c;
}

export function toJpeg(c: HTMLCanvasElement, name: string): Promise<File> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(new File([b], name, { type: 'image/jpeg' })) : reject(new Error('toBlob'))), 'image/jpeg', 0.9),
  );
}
