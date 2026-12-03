import { useEffect, useState } from 'react';
import { FileText, Film, Pencil, Send, X } from 'lucide-react';

// "Check before sending": pictures, videos and files chosen for the chat are
// shown first, so a wrong pick can be taken out before anyone sees it.

export interface Staged {
  key: string;
  file: File;
  kind: 'image' | 'video' | 'file';
  url: string; // object URL for the preview ('' for plain files)
}

/** Most items sent to the chat at once. */
export const MAX_STAGED = 10;

export function stageFiles(files: FileList | File[]): Staged[] {
  return Array.from(files).map((file, i) => {
      const kind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'file';
      return { key: `${Date.now()}-${i}-${file.name}`, file, kind, url: kind === 'file' ? '' : URL.createObjectURL(file) };
    });
}

export function releaseStaged(items: Staged[]) {
  for (const s of items) if (s.url) URL.revokeObjectURL(s.url);
}

export function fileSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} MB`;
}

/** A still from the video (about one second in) as a JPEG, or null. */
export function videoThumbnail(file: File, maxSide = 640): Promise<File | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    let done = false;
    const finish = (f: File | null) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      v.removeAttribute('src');
      resolve(f);
    };
    const timer = window.setTimeout(() => finish(null), 8000);
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    const grab = () => {
      const w = v.videoWidth;
      const h = v.videoHeight;
      if (!w || !h) return finish(null);
      const scale = Math.min(1, maxSide / Math.max(w, h));
      const c = document.createElement('canvas');
      c.width = Math.round(w * scale);
      c.height = Math.round(h * scale);
      c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
      c.toBlob(
        (b) => {
          window.clearTimeout(timer);
          finish(b ? new File([b], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }) : null);
        },
        'image/jpeg',
        0.8,
      );
    };
    v.onloadeddata = () => {
      // About a second in (past fade-ins); clips of unknown length use the first frame.
      if (Number.isFinite(v.duration) && v.duration > 0.5) {
        v.onseeked = grab;
        v.currentTime = Math.min(1, v.duration / 3);
      } else grab();
    };
    v.onerror = () => finish(null);
    v.src = url;
  });
}

export function UploadPreview({
  items,
  maxBytes,
  progress,
  onRemove,
  onEdit,
  onCancel,
  onSend,
}: {
  items: Staged[];
  maxBytes: number;
  /** While sending: which item (0-based) and how far along it is (0..1). */
  progress: { index: number; part: number } | null;
  onRemove: (key: string) => void;
  /** Open a picture in the editor (pen, mosaic, turn, crop…). */
  onEdit?: (key: string) => void;
  onCancel: () => void;
  onSend: () => void;
}) {
  const tooBig = items.filter((s) => maxBytes > 0 && s.file.size > maxBytes);
  const sending = progress !== null;
  const ready = items.length > 0 && tooBig.length === 0 && !sending;
  return (
    <div className="upload-preview" role="dialog" aria-label="ตรวจก่อนส่ง">
      <div className="upload-head">
        <strong>ตรวจก่อนส่ง</strong>
        <span className="muted small">{items.length} รายการ · ถูกต้องแล้วกดส่ง</span>
        <button type="button" className="icon-btn" aria-label="ยกเลิกการส่ง" onClick={onCancel} disabled={sending}>
          <X size={18} aria-hidden />
        </button>
      </div>
      <ul className={'upload-list' + (items.length === 1 ? ' single' : '')}>
        {items.map((s, i) => {
          const big = maxBytes > 0 && s.file.size > maxBytes;
          const state = !progress ? '' : i < progress.index ? 'done' : i === progress.index ? 'now' : 'wait';
          return (
            <li key={s.key} className={'upload-item ' + s.kind + (big ? ' too-big' : '') + (state ? ' ' + state : '')}>
              <div className="upload-media">
                {s.kind === 'image' ? (
                  <PreviewImage url={s.url} name={s.file.name} />
                ) : s.kind === 'video' ? (
                  <video src={s.url} muted playsInline controls preload="metadata" aria-label={'ตัวอย่างวิดีโอ ' + s.file.name} />
                ) : (
                  <span className="upload-file-icon">
                    <FileText size={30} aria-hidden />
                  </span>
                )}
                {!sending && (
                  <button type="button" className="upload-remove" aria-label={'เอาออก ' + s.file.name} onClick={() => onRemove(s.key)}>
                    <X size={15} aria-hidden />
                  </button>
                )}
                {!sending && s.kind === 'image' && onEdit && (
                  <button type="button" className="upload-edit" aria-label={'แก้ไขรูป ' + s.file.name} title="แก้ไขรูป" onClick={() => onEdit(s.key)}>
                    <Pencil size={14} aria-hidden />
                  </button>
                )}
                {state === 'now' && (
                  <span className="upload-progress" aria-hidden>
                    <i style={{ width: `${Math.round(progress!.part * 100)}%` }} />
                  </span>
                )}
                {state === 'done' && <span className="upload-done">ส่งแล้ว</span>}
              </div>
              <span className="upload-name ellipsis" title={s.file.name}>
                {s.kind === 'video' && <Film size={13} aria-hidden className="inline-icon" />} {s.file.name}
              </span>
              <span className={'small ' + (big ? 'error-text' : 'muted')}>{big ? `ใหญ่เกิน ${fileSize(maxBytes)}` : fileSize(s.file.size)}</span>
            </li>
          );
        })}
      </ul>
      {tooBig.length > 0 && <p className="error small upload-note">ไฟล์ใหญ่เกินกำหนด {tooBig.length} รายการ เอาออกก่อนจึงจะส่งได้</p>}
      <div className="upload-actions">
        <button type="button" className="btn ghost" onClick={onCancel} disabled={sending}>
          ยกเลิก
        </button>
        <button type="button" className="btn primary" onClick={onSend} disabled={!ready}>
          <Send size={16} aria-hidden />
          {sending ? `กำลังส่ง ${Math.min(progress!.index + 1, items.length)}/${items.length}…` : `ส่ง ${items.length} รายการ`}
        </button>
      </div>
    </div>
  );
}

function PreviewImage({ url, name }: { url: string; name: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  // Some phone formats (HEIC) cannot be previewed in the browser; still sendable.
  if (broken)
    return (
      <span className="upload-file-icon">
        <FileText size={30} aria-hidden />
        <span className="small">ดูตัวอย่างไม่ได้</span>
      </span>
    );
  return <img src={url} alt={'ตัวอย่างรูป ' + name} onError={() => setBroken(true)} />;
}
