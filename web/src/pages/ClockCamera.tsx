import { useEffect, useRef, useState } from 'react';
import { Camera, RotateCcw, X } from 'lucide-react';

/** Longest side of the picture sent to the server (small, still clear for HRD). */
const MAX_SIDE = 640;

function cameraError(name: string | undefined): string {
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'ไม่ได้รับอนุญาตให้ใช้กล้อง กดไอคอนที่ช่องที่อยู่เว็บเพื่ออนุญาต แล้วลองอีกครั้ง';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'ไม่พบกล้องในเครื่องนี้';
    case 'NotReadableError':
      return 'กล้องถูกแอปอื่นใช้อยู่ ปิดแอปนั้นแล้วลองอีกครั้ง';
    default:
      return 'เปิดกล้องไม่ได้';
  }
}

/** Draws the video frame (mirrored like the preview) with a time stamp, as a JPEG. */
function snapshot(video: HTMLVideoElement, stamp: string): Promise<Blob> {
  const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
  const w = Math.round(video.videoWidth * scale);
  const h = Math.round(video.videoHeight * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d')!;
  g.save();
  g.translate(w, 0);
  g.scale(-1, 1);
  g.drawImage(video, 0, 0, w, h);
  g.restore();
  const size = Math.max(14, Math.round(w / 28));
  g.font = `600 ${size}px sans-serif`;
  g.fillStyle = 'rgb(0 0 0 / 0.55)';
  g.fillRect(0, h - size * 1.8, w, size * 1.8);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(stamp, size * 0.6, h - size * 0.9);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('ถ่ายรูปไม่สำเร็จ'))), 'image/jpeg', 0.82));
}

/**
 * Camera for clocking in/out: a live picture only (no gallery), with the time
 * stamped on it. A device without a usable camera cannot clock: the person is
 * told to switch to a phone or a computer with a camera.
 */
export function ClockCamera({ kind, onPhoto, onClose }: { kind: 'in' | 'out'; onPhoto: (jpeg: Blob) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null);
  const label = kind === 'in' ? 'เข้างาน' : 'ออกงาน';

  useEffect(() => {
    let stopped = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('เบราว์เซอร์นี้เปิดกล้องไม่ได้ ลองใช้ Chrome หรือ Safari รุ่นใหม่');
      return;
    }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 960 } }, audio: false })
      .then((s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        stream.current = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play().catch(() => undefined);
        }
      })
      .catch((e: DOMException) => setError(cameraError(e?.name)));
    return () => {
      stopped = true;
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(
    () => () => {
      if (shot) URL.revokeObjectURL(shot.url);
    },
    [shot],
  );

  async function take() {
    if (!video.current) return;
    try {
      const stamp = `${label} ${new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'medium' })}`;
      const blob = await snapshot(video.current, stamp);
      setShot({ blob, url: URL.createObjectURL(blob) });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ถ่ายรูปไม่สำเร็จ');
    }
  }

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card clock-camera" role="dialog" aria-label={`ถ่ายรูปลงเวลา${label}`} onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>ถ่ายรูปลงเวลา{label}</h2>
          <button type="button" className="icon-btn" aria-label="ปิด" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </header>

        {!error && (
          <div className="clock-camera-view">
            {shot ? (
              <img src={shot.url} alt="รูปที่ถ่าย" />
            ) : (
              <video ref={video} playsInline muted autoPlay onLoadedData={() => setReady(true)} aria-label="ภาพจากกล้องหน้า" />
            )}
            {!shot && !ready && <span className="clock-camera-wait">กำลังเปิดกล้อง…</span>}
          </div>
        )}
        {error && (
          <div className="clock-camera-blocked" role="alert">
            <strong>ลงเวลาจากอุปกรณ์นี้ไม่ได้</strong>
            <span>{error}</span>
            <span>กรุณาเปลี่ยนไปใช้มือถือ หรือคอมที่มีกล้อง แล้วเปิดหน้าลงเวลาอีกครั้ง</span>
            <span className="muted small">ถ้าลงเวลาไม่ทัน แจ้ง HRD เพื่อแก้เวลา</span>
          </div>
        )}

        {!error && !shot && (
          <button className="btn primary clock-camera-shoot" disabled={!ready} onClick={take}>
            <Camera size={18} aria-hidden /> ถ่ายรูป
          </button>
        )}
        {shot && (
          <div className="actions">
            <button className="btn ghost" onClick={() => setShot(null)}>
              <RotateCcw size={16} aria-hidden /> ถ่ายใหม่
            </button>
            <button className="btn primary" onClick={() => onPhoto(shot.blob)}>
              ใช้รูปนี้ ลงเวลา{label}
            </button>
          </div>
        )}

        {error ? (
          <button className="btn" onClick={onClose}>
            ปิด
          </button>
        ) : (
          <p className="muted small">รูปนี้ HRD ใช้ตรวจสอบการลงเวลา ผู้ดูแลองค์กรและคุณเท่านั้นที่เห็น ระบบลบเองเมื่อครบ 90 วัน</p>
        )}
      </div>
    </div>
  );
}
