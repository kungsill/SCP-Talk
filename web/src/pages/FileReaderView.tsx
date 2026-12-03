import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Loader2, X } from 'lucide-react';
import { saveBlob } from '../lib/download';
import { readKind } from '../lib/fileread';
import { OfficeReader } from './OfficeReader';
import { PdfViewer } from './PdfViewer';
import { useReaderZoom, ZoomButtons } from './ReaderZoom';

/**
 * A file from a chat, read full screen in the app: PDFs in the PDF reader,
 * Word / Excel / PowerPoint / text in the office reader. Close and download
 * at the top. On document.body, so nothing in the page sits over it.
 */
export function FileReaderView({ name, mime, load, onClose }: { name: string; mime?: string; load: () => Promise<Blob>; onClose: () => void }) {
  const download = () => void load().then((b) => saveBlob(b, name));
  if (readKind(name, mime) === 'pdf') return createPortal(<PdfViewer name={name} load={load} onClose={onClose} onDownload={download} />, document.body);
  return createPortal(<OfficeView name={name} load={load} onClose={onClose} onDownload={download} />, document.body);
}

function OfficeView({ name, load, onClose, onDownload }: { name: string; load: () => Promise<Blob>; onClose: () => void; onDownload: () => void }) {
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  const [error, setError] = useState('');
  const body = useRef<HTMLDivElement>(null);
  // CSS zoom, not a transform: the text grows and wraps again to the screen's width.
  const { zoom, setZoom } = useReaderZoom(body, () => body.current);
  useEffect(() => {
    let live = true;
    load()
      .then((b) => b.arrayBuffer())
      .then((a) => live && setBytes(a))
      .catch(() => live && setError('เปิดไฟล์ไม่ได้ ลองดาวน์โหลดไปเปิดในเครื่อง'));
    return () => {
      live = false;
    };
  }, [load]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="pdfv fread" role="dialog" aria-modal="true" aria-label={'อ่านไฟล์ ' + name}>
      <header className="pdfv-bar">
        <button type="button" className="pdfv-btn" aria-label="ปิด" title="ปิด (Esc)" onClick={onClose}>
          <X size={20} aria-hidden />
        </button>
        <strong className="pdfv-name" title={name}>
          {name}
        </strong>
        {bytes && <ZoomButtons zoom={zoom} setZoom={setZoom} />}
        <button type="button" className="pdfv-btn" aria-label="ดาวน์โหลด" title="ดาวน์โหลด" onClick={onDownload}>
          <Download size={19} aria-hidden /> <span className="hide-phone">ดาวน์โหลด</span>
        </button>
      </header>
      <div className="fread-body" ref={body}>
        <div className="fread-page">
          {bytes ? (
            <div className="fread-zoom" style={{ zoom }}>
              <OfficeReader name={name} bytes={bytes} />
            </div>
          ) : error ? (
            <p className="oread-msg error">{error}</p>
          ) : (
            <p className="oread-msg">
              <Loader2 size={18} className="spin" aria-hidden /> กำลังเปิดไฟล์…
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
