import { useState } from 'react';
import { Download, File, FileArchive, FileImage, FileSpreadsheet, FileText, FileType2, Presentation } from 'lucide-react';
import { saveBlob } from '../lib/download';

// A file the way LINE shows it: a coloured icon by type, the name, the size,
// and what tapping does (opens to read where the page can show it; others
// download). Every card has the download button, so they all look alike.

export interface FileKind {
  label: string;
  color: string;
  Icon: typeof File;
  viewable: boolean; // opens in the browser instead of downloading
}

export function fileKind(name: string, mime = ''): FileKind {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'pdf' || mime === 'application/pdf') return { label: 'PDF', color: '#dc2626', Icon: FileText, viewable: true };
  if (['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return { label: 'Excel', color: '#16a34a', Icon: FileSpreadsheet, viewable: false };
  if (['doc', 'docx', 'odt', 'rtf'].includes(ext)) return { label: 'Word', color: '#2563eb', Icon: FileType2, viewable: false };
  if (['ppt', 'pptx', 'odp'].includes(ext)) return { label: 'PowerPoint', color: '#ea580c', Icon: Presentation, viewable: false };
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(ext)) return { label: 'ZIP', color: '#7c3aed', Icon: FileArchive, viewable: false };
  if (mime.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext)) return { label: 'รูป', color: '#0891b2', Icon: FileImage, viewable: true };
  if (['txt', 'md'].includes(ext)) return { label: 'ข้อความ', color: '#64748b', Icon: FileText, viewable: false };
  return { label: ext ? ext.toUpperCase() : 'ไฟล์', color: '#64748b', Icon: File, viewable: false };
}

export const fileSize = (b: number) => (b >= 1024 * 1024 ? (b / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

export function FileCard({ name, size, mime, load, className, onOpen }: { name: string; size: number; mime?: string; load: () => Promise<Blob>; className?: string; onOpen?: () => void }) {
  const kind = fileKind(name, mime);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { Icon } = kind;

  async function open() {
    if (onOpen) return onOpen(); // shown inside the app (PDF reader)
    setBusy(true);
    setError('');
    // Open the tab now (inside the tap) so the browser does not block it.
    const tab = kind.viewable ? window.open('', '_blank') : null;
    try {
      const blob = await load();
      if (tab) {
        const typed = mime && !blob.type.startsWith(mime) ? new Blob([blob], { type: mime }) : blob;
        tab.location.href = URL.createObjectURL(typed);
      } else await saveBlob(blob, name);
    } catch {
      tab?.close();
      setError('เปิดไฟล์ไม่ได้');
    } finally {
      setBusy(false);
    }
  }

  async function download(e: React.MouseEvent) {
    e.stopPropagation();
    setBusy(true);
    try {
      await saveBlob(await load(), name);
    } catch {
      setError('ดาวน์โหลดไม่ได้');
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className={'file-card' + (className ? ' ' + className : '')}>
      <button type="button" className="file-card-main" onClick={() => void open()} disabled={busy} title={onOpen || kind.viewable ? 'เปิดอ่าน' : 'ดาวน์โหลด'}>
        <span className="file-card-icon" style={{ color: kind.color, background: `color-mix(in srgb, ${kind.color} 12%, transparent)` }} aria-hidden>
          <Icon size={24} />
        </span>
        <span className="file-card-text">
          <span className="file-card-name">{name}</span>
          <span className="file-card-meta">
            {error || (busy ? 'กำลังเปิด…' : `${kind.label} · ${fileSize(size)}`)}
          </span>
        </span>
      </button>
      <button type="button" className="file-card-save" onClick={(e) => void download(e)} disabled={busy} aria-label={'ดาวน์โหลด ' + name} title="ดาวน์โหลด">
        <Download size={17} aria-hidden />
      </button>
    </span>
  );
}
