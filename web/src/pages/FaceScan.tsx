import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Circle, X } from 'lucide-react';
import { loadLandmarker, measure, stepLabel, stepShown, LIMITS, type FaceMetrics, type FaceStep } from '../lib/face';

const SIDE = 640; // picture size sent to the server (longest side)
const FRONT_HOLD_MS = 500;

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

const arrow: Partial<Record<FaceStep, string>> = { turn_left: '⬅️', turn_right: '➡️', blink: '😌', smile: '😄' };

function guidance(step: FaceStep, m: FaceMetrics | null): string {
  if (!m) return 'กำลังเริ่มสแกน…';
  if (m.faces === 0) return 'ไม่พบใบหน้า ให้ใบหน้าอยู่ในกรอบ';
  if (m.faces > 1) return 'พบหลายใบหน้า ให้มีเพียงคุณคนเดียว';
  if (m.mask > LIMITS.mask) return '⚠️ กรุณาถอดหน้ากาก';
  if (step === 'front') {
    if (Math.abs(m.yaw) >= LIMITS.frontYaw) return 'มองตรงที่กล้อง';
    if (m.blink >= LIMITS.eyesOpen) return 'ลืมตามองกล้อง';
    return 'ดีมาก ค้างไว้…';
  }
  return `${arrow[step] ?? ''} ${stepLabel[step]}`;
}

/**
 * Guided face scan: opens the front camera, follows the face with MediaPipe
 * and takes one picture per step when the step shows (no button to press).
 * A device without a usable camera cannot continue.
 */
export function FaceScan({
  title,
  steps,
  expiresAt,
  onDone,
  onClose,
}: {
  title: string;
  steps: FaceStep[];
  expiresAt?: number;
  onDone: (pictures: Blob[]) => void;
  onClose: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [index, setIndex] = useState(0);
  const [metrics, setMetrics] = useState<FaceMetrics | null>(null);
  const [now, setNow] = useState(Date.now());
  const done = useRef(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer = 0;
    const canvas = document.createElement('canvas');
    const pictures: Blob[] = [];
    let step = 0;
    let heldSince = 0;
    let busy = false;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'NotSupported' });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 960 } }, audio: false });
      if (stopped) return;
      const v = video.current!;
      v.srcObject = stream;
      await v.play().catch(() => undefined);
      const lm = await loadLandmarker();
      if (stopped) return;
      setLoading(false);
      const tick = () => {
        if (stopped || done.current) return;
        timer = window.setTimeout(tick, 100);
        if (busy || !v.videoWidth) return;
        const scale = Math.min(1, SIDE / Math.max(v.videoWidth, v.videoHeight));
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        canvas.getContext('2d', { willReadFrequently: true })!.drawImage(v, 0, 0, canvas.width, canvas.height);
        const m = measure(lm, canvas, performance.now());
        setMetrics(m);
        const want = steps[step];
        if (!stepShown(want, m)) {
          heldSince = 0;
          return;
        }
        if (want === 'front') {
          heldSince ||= Date.now();
          if (Date.now() - heldSince < FRONT_HOLD_MS) return;
        }
        // Keep exactly the frame that was measured.
        busy = true;
        canvas.toBlob(
          (b) => {
            busy = false;
            if (!b || stopped) return;
            pictures.push(b);
            step++;
            heldSince = 0;
            setIndex(step);
            if (step >= steps.length) {
              done.current = true;
              onDone(pictures);
            }
          },
          'image/jpeg',
          0.88,
        );
      };
      tick();
    }
    start().catch((e: DOMException) => setError(e?.name === 'NotSupported' ? 'เบราว์เซอร์นี้เปิดกล้องไม่ได้ ลองใช้ Chrome หรือ Safari รุ่นใหม่' : e?.name ? cameraError(e.name) : 'โหลดระบบสแกนใบหน้าไม่สำเร็จ ลองใหม่อีกครั้ง'));
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // steps and onDone are fixed for one scan
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!expiresAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);
  const left = expiresAt ? Math.max(0, Math.round((expiresAt - now) / 1000)) : null;
  const expired = left === 0;
  const current = steps[Math.min(index, steps.length - 1)];
  const ok = metrics && stepShown(current, metrics);

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card face-scan" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="ปิด" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </header>
        {error ? (
          <div className="clock-camera-blocked" role="alert">
            <strong>สแกนใบหน้าจากอุปกรณ์นี้ไม่ได้</strong>
            <span>{error}</span>
            <span>กรุณาเปลี่ยนไปใช้มือถือ หรือคอมที่มีกล้อง แล้วลองอีกครั้ง</span>
          </div>
        ) : (
          <>
            <p className="face-scan-say" aria-live="polite">
              {expired ? 'หมดเวลา กรุณาเริ่มใหม่' : index >= steps.length ? 'กำลังตรวจ…' : guidance(current, metrics)}
            </p>
            <div className={'face-scan-view' + (ok ? ' ok' : metrics && metrics.mask > LIMITS.mask ? ' warn' : '')}>
              <video ref={video} playsInline muted autoPlay aria-label="ภาพจากกล้องหน้า" />
              <span className="face-scan-oval" aria-hidden />
              {loading && <span className="face-scan-wait">กำลังเปิดกล้องและโหลดระบบสแกน…</span>}
            </div>
            <ol className="face-scan-steps">
              {steps.map((s, i) => (
                <li key={i} className={i < index ? 'done' : i === index ? 'now' : ''}>
                  {i < index ? <CheckCircle2 size={16} aria-hidden /> : <Circle size={16} aria-hidden />}
                  {stepLabel[s]}
                </li>
              ))}
            </ol>
            {left != null && <p className="muted small">เหลือเวลา {left} วินาที</p>}
          </>
        )}
        <p className="muted small">ถอดหน้ากากและแว่นกันแดด อยู่ในที่มีแสงสว่าง ภาพใช้ตรวจสอบตัวตนเท่านั้น ไม่ส่งออกนอกเซิร์ฟเวอร์ของโรงพยาบาล</p>
        {error && (
          <button className="btn" onClick={onClose}>
            ปิด
          </button>
        )}
      </div>
    </div>
  );
}
