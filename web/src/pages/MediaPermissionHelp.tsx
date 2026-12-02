import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { askMediaPermission } from '../lib/devices';
import { externalBrowserUrl } from '../lib/inapp';

/**
 * Popup when the browser was told "ไม่อนุญาต" for the microphone or camera:
 * points at the lock icon left of the web address and shows what to switch on.
 * Closes by itself once the browser allows them (no reload needed).
 */
export function MediaPermissionHelp({ want, onAllowed, onClose }: { want: { mic: boolean; camera: boolean }; onAllowed: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [still, setStill] = useState(false);
  const allowed = useRef(onAllowed);
  allowed.current = onAllowed;

  // Switched on in the browser's site settings: carry on without a reload.
  useEffect(() => {
    const watched: PermissionStatus[] = [];
    let gone = false;
    const check = () => {
      if (watched.length && watched.every((p) => p.state === 'granted')) allowed.current();
    };
    const names = [want.mic && 'microphone', want.camera && 'camera'].filter(Boolean) as string[];
    void Promise.all(names.map((n) => navigator.permissions?.query({ name: n as PermissionName }).catch(() => null))).then((list) => {
      if (gone) return;
      for (const p of list) {
        if (!p) continue;
        watched.push(p);
        p.addEventListener('change', check);
      }
    });
    return () => {
      gone = true;
      watched.forEach((p) => p.removeEventListener('change', check));
    };
  }, [want.mic, want.camera]);

  async function retry() {
    setBusy(true);
    setStill(false);
    const r = await askMediaPermission(want);
    setBusy(false);
    if (r === 'ok') onAllowed();
    else setStill(true);
  }

  const what = want.mic && want.camera ? 'ไมโครโฟนและกล้อง' : want.camera ? 'กล้อง' : 'ไมโครโฟน';
  // On document.body: the meeting page's dark media styles would turn the text white.
  return createPortal(
    <div className="dialog-backdrop perm-backdrop">
      <div className="perm-pointer" aria-hidden>
        <span className="perm-arrow">⬆</span>
        <span className="perm-pointer-text">กดไอคอน 🔒 ตรงนี้</span>
      </div>
      <div className="card dialog perm-dialog" role="dialog" aria-modal="true" aria-labelledby="perm-title">
        <h2 id="perm-title">กรุณาเปิดอนุญาต{what}</h2>
        <p>เบราว์เซอร์ยังไม่อนุญาตให้ใช้{what} จึงพูดหรือเปิดกล้องในประชุมไม่ได้ ทำตามนี้:</p>
        <ol className="perm-steps">
          <li>
            กดไอคอน <strong>🔒</strong> (หรือ <strong>⚙</strong>) ทางซ้ายของช่องที่อยู่เว็บ ด้านบนสุดของหน้าจอ
            <div className="perm-bar" aria-hidden>
              <span className="perm-lock">🔒</span>
              <span>{location.host}</span>
            </div>
          </li>
          <li>
            เปลี่ยน{what}เป็น <strong>อนุญาต</strong>
            <div className="perm-menu" aria-hidden>
              {want.mic && (
                <div>
                  🎤 ไมโครโฟน <span className="perm-on">อนุญาต</span>
                </div>
              )}
              {want.camera && (
                <div>
                  📷 กล้อง <span className="perm-on">อนุญาต</span>
                </div>
              )}
            </div>
          </li>
          <li>
            กดปุ่ม <strong>ลองอีกครั้ง</strong> ด้านล่าง (ถ้าเบราว์เซอร์ขึ้นปุ่ม "โหลดซ้ำ" ให้กดได้เลย)
          </li>
        </ol>
        <p className="muted small">ไมค์และกล้องยังปิดอยู่เหมือนเดิม การอนุญาตแค่ทำให้กดเปิดเองได้เมื่อพร้อม</p>
        {still && <p className="notice warn">ยังไม่ได้อนุญาต ทำตามข้อ 1-2 ก่อนแล้วกดลองอีกครั้ง</p>}
        <div className="perm-actions">
          <button className="btn ghost" onClick={onClose}>
            เข้าประชุมโดยไม่ใช้ไมค์และกล้อง
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void retry()}>
            {busy ? 'กำลังตรวจ…' : 'ลองอีกครั้ง'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Popup on a meeting page opened inside the LINE app: LINE's browser cannot use
 * the microphone or camera, so it shows how to move to Chrome / Safari (LINE's
 * ⋯ menu, top right) and offers the link to copy. Watching and listening still work.
 */
export function LineBrowserHelp({ onClose }: { onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const url = externalBrowserUrl(location.href);
  return createPortal(
    <div className="dialog-backdrop perm-backdrop">
      <div className="perm-pointer right" aria-hidden>
        <span className="perm-arrow">⬆</span>
        <span className="perm-pointer-text">กด ⋯ ตรงนี้</span>
      </div>
      <div className="card dialog perm-dialog" role="dialog" aria-modal="true" aria-labelledby="line-title">
        <h2 id="line-title">กรุณาเปิดใน Chrome หรือ Safari</h2>
        <p>ลิงก์นี้เปิดอยู่ในแอป LINE ซึ่งใช้ไมค์และกล้องในการประชุมไม่ได้ เปิดในเบราว์เซอร์ของโทรศัพท์ก่อนนะครับ</p>
        <a className="btn primary perm-open" href={url}>
          เปิดใน Chrome / Safari
        </a>
        <p className="muted small">ถ้ากดแล้วยังอยู่ใน LINE ทำตามนี้:</p>
        <ol className="perm-steps">
          <li>
            กดปุ่ม <strong>⋯</strong> มุมขวาบนของหน้าจอ
            <div className="perm-bar line" aria-hidden>
              <span>✕</span>
              <span className="perm-host">{location.host}</span>
              <span className="perm-lock">⋯</span>
            </div>
          </li>
          <li>
            เลือก <strong>เปิดในเบราว์เซอร์อื่น</strong> (iPhone: <strong>เปิดใน Safari</strong>)
          </li>
        </ol>
        <p className="muted small">
          หรือคัดลอกลิงก์ไปวางใน Chrome / Safari{' '}
          <button
            type="button"
            className="btn small"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(url)
                .then(() => setCopied(true))
                .catch(() => window.prompt('คัดลอกลิงก์นี้', url))
            }
          >
            {copied ? 'คัดลอกแล้ว ✓' : 'คัดลอกลิงก์'}
          </button>
        </p>
        <div className="perm-actions">
          <button className="btn ghost" onClick={onClose}>
            อยู่ใน LINE ต่อ (ดูและฟังอย่างเดียว)
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
