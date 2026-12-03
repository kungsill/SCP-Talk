import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, GalleryHorizontal, Rows3, X } from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { useReaderZoom, ZoomButtons } from './ReaderZoom';

// Read a PDF inside SCP Talk: one page at a time like slides (swipe, arrow
// keys, buttons) or all pages one under another. Pages are drawn only near the
// one being read, so long manuals open quickly. pdf.js loads on first use.

type Mode = 'slide' | 'scroll';
const MODE_KEY = 'scp.pdfMode';

function savedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'scroll' ? 'scroll' : 'slide';
  } catch {
    return 'slide';
  }
}

async function openPdf(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs.getDocument({ data, isEvalSupported: false }).promise;
}

/**
 * One page, fitted to the box it is given, times the zoom. It takes the new
 * size at once while zooming (stretched) and is drawn sharp again at `sharp`,
 * the zoom once the reader stops (sharp on high-density screens too).
 */
function Page({ doc, n, near, boxW, boxH, mode, zoom, sharp }: { doc: PDFDocumentProxy; n: number; near: boolean; boxW: number; boxH: number; mode: Mode; zoom: number; sharp: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null); // at zoom 1
  useEffect(() => {
    if (!near || boxW <= 0) return;
    let task: RenderTask | null = null;
    let live = true;
    void doc.getPage(n).then((page) => {
      if (!live || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      const fit = mode === 'slide' ? Math.min(boxW / base.width, boxH / base.height) : boxW / base.width;
      // Pixels per CSS pixel: the screen's density, less if a big zoom would make the canvas too large.
      const dpr = Math.min(window.devicePixelRatio || 1, 2, 8192 / (base.width * fit * sharp));
      const vp = page.getViewport({ scale: fit * sharp * dpr });
      const c = canvas.current;
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      setSize({ w: Math.floor(base.width * fit), h: Math.floor(base.height * fit) });
      task = page.render({ canvasContext: c.getContext('2d')!, viewport: vp });
      task.promise.catch(() => undefined);
    });
    return () => {
      live = false;
      task?.cancel();
    };
  }, [doc, n, near, boxW, boxH, mode, sharp]);
  const w = size ? size.w : mode === 'slide' ? Math.min(boxW, boxH / 1.414) : boxW;
  return (
    <canvas
      ref={canvas}
      className="pdfv-page"
      aria-label={'หน้า ' + n}
      style={size ? { width: size.w * zoom, height: size.h * zoom } : { width: w * zoom, aspectRatio: '1 / 1.414' }}
    />
  );
}

export function PdfViewer({ name, load, onClose, onDownload }: { name: string; load: () => Promise<Blob>; onClose: () => void; onDownload?: () => void }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<Mode>(savedMode);
  const track = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const count = doc?.numPages ?? 0;
  // Zoom: in scroll mode the pages scroll together; in slide mode, the page shown scrolls inside its slide.
  const pageRef = useRef(1);
  pageRef.current = page;
  const { zoom, setZoom } = useReaderZoom(track, () => (mode === 'scroll' ? track.current : (track.current?.children[pageRef.current - 1] as HTMLElement | undefined)));
  const [sharp, setSharp] = useState(1);
  useEffect(() => {
    const t = window.setTimeout(() => setSharp(zoom), 250); // redraw once the pinch stops
    return () => window.clearTimeout(t);
  }, [zoom]);

  useEffect(() => {
    let live = true;
    let opened: PDFDocumentProxy | null = null;
    load()
      .then((b) => b.arrayBuffer())
      .then(openPdf)
      .then((d) => {
        opened = d;
        if (live) setDoc(d);
        else void d.destroy();
      })
      .catch(() => live && setError('เปิดไฟล์ PDF ไม่ได้ ลองดาวน์โหลดแทน'));
    return () => {
      live = false;
      void opened?.destroy();
    };
  }, [load]);

  // The area pages are fitted into.
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const measure = () => {
      const pad = window.innerWidth < 700 ? 16 : 48;
      setBox({ w: Math.max(100, el.clientWidth - pad), h: Math.max(100, el.clientHeight - pad) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // While the reader moves to a page itself, the counter stays on that page.
  const aim = useRef<{ page: number; until: number } | null>(null);
  const goTo = useCallback(
    (n: number, smooth = true) => {
      const el = track.current;
      if (!el || !count) return;
      const i = Math.max(1, Math.min(count, n));
      aim.current = smooth ? { page: i, until: Date.now() + 900 } : null;
      const target = el.children[i - 1] as HTMLElement | undefined;
      if (!target) return;
      const behavior: ScrollBehavior = smooth ? 'smooth' : 'auto';
      if (mode === 'slide') el.scrollTo({ left: target.offsetLeft - el.offsetLeft, behavior });
      else el.scrollTo({ top: target.offsetTop - el.offsetTop - 8, behavior });
      setPage(i);
    },
    [count, mode],
  );

  // Which page is in view.
  function inView(el: HTMLDivElement): number {
    if (mode === 'slide') return Math.max(1, Math.min(count, Math.round(el.scrollLeft / el.clientWidth) + 1));
    // The last page cannot reach the top of the screen: at the bottom, it is the one read.
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) return count;
    const mid = el.scrollTop + el.clientHeight / 3;
    let current = 1;
    for (let i = 0; i < el.children.length; i++) {
      if ((el.children[i] as HTMLElement).offsetTop - el.offsetTop <= mid) current = i + 1;
      else break;
    }
    return current;
  }
  /** The reader touches the pages: the counter follows them again. */
  function handBack() {
    aim.current = null;
  }
  function onScroll() {
    const el = track.current;
    if (!el || !count) return;
    const p = inView(el);
    const a = aim.current;
    if (a) {
      if (p === a.page || Date.now() > a.until) aim.current = null;
      else return; // still on the way there
    }
    setPage(p);
  }

  // Switching mode keeps the page being read.
  const keep = useRef(page);
  keep.current = page;
  useEffect(() => {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* private window */
    }
    const p = keep.current;
    requestAnimationFrame(() => goTo(p, false));
  }, [mode, goTo]);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight' || e.key === 'PageDown' || (mode === 'slide' && e.key === ' ')) goTo(keep.current + 1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') goTo(keep.current - 1);
      else if (e.key === 'Home') goTo(1);
      else if (e.key === 'End') goTo(count);
      else return;
      e.preventDefault();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [goTo, onClose, mode, count]);

  return (
    <div className={'pdfv pdfv-' + mode + (zoom > 1 ? ' zoomed' : '')} role="dialog" aria-modal="true" aria-label={'อ่านไฟล์ ' + name}>
      <header className="pdfv-bar">
        <button type="button" className="pdfv-btn" aria-label="ปิด" title="ปิด (Esc)" onClick={onClose}>
          <X size={20} aria-hidden />
        </button>
        <strong className="pdfv-name" title={name}>
          {name}
        </strong>
        <span className="pdfv-count" aria-live="polite">
          {count ? `${page} / ${count}` : ''}
        </span>
        <div className="pdfv-modes" role="group" aria-label="รูปแบบการอ่าน">
          <button type="button" className={'pdfv-btn' + (mode === 'slide' ? ' on' : '')} aria-pressed={mode === 'slide'} title="สไลด์: ทีละหน้า ปัดซ้าย-ขวา" onClick={() => setMode('slide')}>
            <GalleryHorizontal size={18} aria-hidden /> <span>สไลด์</span>
          </button>
          <button type="button" className={'pdfv-btn' + (mode === 'scroll' ? ' on' : '')} aria-pressed={mode === 'scroll'} title="เลื่อนลง: ต่อกันทุกหน้า" onClick={() => setMode('scroll')}>
            <Rows3 size={18} aria-hidden /> <span>เลื่อนลง</span>
          </button>
        </div>
        <ZoomButtons zoom={zoom} setZoom={setZoom} />
        {onDownload && (
          <button type="button" className="pdfv-btn" aria-label="ดาวน์โหลด" title="ดาวน์โหลด" onClick={onDownload}>
            <Download size={19} aria-hidden />
          </button>
        )}
      </header>

      {error && (
        <p className="pdfv-msg" role="alert">
          {error}
        </p>
      )}
      {!doc && !error && <p className="pdfv-msg">กำลังเปิดไฟล์…</p>}

      <div
        className="pdfv-track"
        ref={track}
        onScroll={onScroll}
        onPointerDown={handBack}
        onWheel={handBack}
        onTouchStart={handBack}
        tabIndex={-1}
      >
        {doc &&
          Array.from({ length: count }, (_, i) => (
            <div className="pdfv-slide" key={i}>
              <Page doc={doc} n={i + 1} near={Math.abs(i + 1 - page) <= 2} boxW={box.w} boxH={box.h} mode={mode} zoom={zoom} sharp={sharp} />
            </div>
          ))}
      </div>

      {doc && mode === 'slide' && (
        <>
          <button type="button" className="pdfv-nav prev" aria-label="หน้าก่อนหน้า" disabled={page <= 1} onClick={() => goTo(page - 1)}>
            <ChevronLeft size={30} aria-hidden />
          </button>
          <button type="button" className="pdfv-nav next" aria-label="หน้าถัดไป" disabled={page >= count} onClick={() => goTo(page + 1)}>
            <ChevronRight size={30} aria-hidden />
          </button>
        </>
      )}
      {count > 1 && (
        <footer className="pdfv-foot">
          <input type="range" min={1} max={count} value={page} aria-label="ไปหน้า" onChange={(e) => goTo(Number(e.target.value), false)} />
        </footer>
      )}
    </div>
  );
}

/** PDFs open in the viewer; other files keep their usual open/download. */
export const isPdf = (name: string, mime?: string) => mime === 'application/pdf' || /\.pdf$/i.test(name);
