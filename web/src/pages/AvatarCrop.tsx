import { useEffect, useRef, useState } from 'react';
import { X, ZoomIn, ZoomOut } from 'lucide-react';
import { AVATAR_PX } from '../lib/avatarImage';

// Choose which part of a photo becomes the profile picture: drag to move,
// zoom with the slider (or the mouse wheel), see it in the circle, then save.

const FRAME = 280; // px on screen

export function AvatarCrop({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: (jpeg: Blob) => void }) {
  const [bmp, setBmp] = useState<ImageBitmap | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 }); // image top-left inside the frame
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    let b: ImageBitmap | null = null;
    // createImageBitmap turns the photo upright (EXIF) like the gallery does.
    createImageBitmap(file)
      .then((x) => {
        b = x;
        setBmp(x);
        const s = FRAME / Math.min(x.width, x.height);
        setPos({ x: (FRAME - x.width * s) / 2, y: (FRAME - x.height * s) / 2 });
      })
      .catch(() => setError('เปิดรูปนี้ไม่ได้ ลองรูป JPG หรือ PNG'));
    return () => {
      URL.revokeObjectURL(u);
      b?.close();
    };
  }, [file]);

  const base = bmp ? FRAME / Math.min(bmp.width, bmp.height) : 1;
  const scale = base * zoom;
  const w = bmp ? bmp.width * scale : FRAME;
  const h = bmp ? bmp.height * scale : FRAME;
  const clamp = (p: { x: number; y: number }, ww = w, hh = h) => ({ x: Math.min(0, Math.max(FRAME - ww, p.x)), y: Math.min(0, Math.max(FRAME - hh, p.y)) });

  function setZoomKeepCentre(z: number) {
    if (!bmp) return;
    const nz = Math.min(4, Math.max(1, z));
    const ns = base * nz;
    // The point in the middle of the circle stays in the middle.
    const cx = (FRAME / 2 - pos.x) / scale;
    const cy = (FRAME / 2 - pos.y) / scale;
    setZoom(nz);
    setPos(clamp({ x: FRAME / 2 - cx * ns, y: FRAME / 2 - cy * ns }, bmp.width * ns, bmp.height * ns));
  }

  function save() {
    if (!bmp) return;
    const side = FRAME / scale; // in photo pixels
    const out = Math.round(Math.min(AVATAR_PX, side));
    const c = document.createElement('canvas');
    c.width = out;
    c.height = out;
    const g = c.getContext('2d');
    if (!g) return setError('เบราว์เซอร์นี้ย่อรูปไม่ได้');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, out, out);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, -pos.x / scale, -pos.y / scale, side, side, 0, 0, out, out);
    c.toBlob((b) => (b ? onDone(b) : setError('ย่อรูปไม่สำเร็จ')), 'image/jpeg', 0.9);
  }

  return (
    <div className="dialog-backdrop" onClick={onCancel}>
      <div className="dialog card form avatar-crop" role="dialog" aria-label="จัดรูปโปรไฟล์" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>จัดรูปโปรไฟล์</h2>
          <button className="icon-btn" aria-label="ปิด" onClick={onCancel}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <p className="muted small">ลากรูปเพื่อเลื่อน · ใช้แถบด้านล่างซูม</p>
        <div
          className="crop-frame"
          style={{ width: FRAME, height: FRAME }}
          onPointerDown={(e) => {
            (e.target as Element).setPointerCapture?.(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d) setPos(clamp({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y }));
          }}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onWheel={(e) => setZoomKeepCentre(zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08))}
        >
          {url && bmp && <img src={url} alt="" draggable={false} style={{ width: w, height: h, transform: `translate(${pos.x}px, ${pos.y}px)` }} />}
          <span className="crop-ring" aria-hidden />
        </div>
        <div className="crop-zoom">
          <button type="button" className="icon-btn" aria-label="ซูมออก" onClick={() => setZoomKeepCentre(zoom / 1.2)}>
            <ZoomOut size={18} aria-hidden />
          </button>
          <input type="range" min={1} max={4} step={0.01} value={zoom} onChange={(e) => setZoomKeepCentre(Number(e.target.value))} aria-label="ซูม" />
          <button type="button" className="icon-btn" aria-label="ซูมเข้า" onClick={() => setZoomKeepCentre(zoom * 1.2)}>
            <ZoomIn size={18} aria-hidden />
          </button>
        </div>
        {error && <p className="error small">{error}</p>}
        <div className="upload-actions">
          <button type="button" className="btn ghost" onClick={onCancel}>
            ยกเลิก
          </button>
          <button type="button" className="btn primary" onClick={save} disabled={!bmp}>
            ใช้รูปนี้
          </button>
        </div>
      </div>
    </div>
  );
}
