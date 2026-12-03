import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { clampZoom, keepCentre, MAX_ZOOM, MIN_ZOOM, stepZoom } from '../lib/readzoom';

/**
 * Zoom for a file reader: a pinch with two fingers or Ctrl+wheel (a laptop
 * touchpad pinch) on `surface`, and the + - 0 keys. The page's own pinch would
 * zoom the whole screen, buttons and all, so it is turned off there
 * (touch-action in the CSS). `scroller` is what scrolls the zoomed content: its
 * middle stays on the same spot.
 */
export function useReaderZoom(surface: RefObject<HTMLElement | null>, scroller: () => HTMLElement | null | undefined) {
  const [zoom, setZoomState] = useState(1);
  const zoomRef = useRef(1);
  const scrollerRef = useRef(scroller);
  scrollerRef.current = scroller;

  const setZoom = useCallback((z: number) => {
    const next = clampZoom(z);
    const k = next / zoomRef.current;
    if (k === 1) return;
    const el = scrollerRef.current();
    const top = el?.scrollTop ?? 0;
    const left = el?.scrollLeft ?? 0;
    zoomRef.current = next;
    setZoomState(next);
    if (el)
      requestAnimationFrame(() => {
        el.scrollTop = keepCentre(top, el.clientHeight, k);
        el.scrollLeft = keepCentre(left, el.clientWidth, k);
      });
  }, []);

  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    let pinch: { dist: number; zoom: number } | null = null;
    const apart = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const start = (e: TouchEvent) => {
      if (e.touches.length === 2) pinch = { dist: apart(e.touches), zoom: zoomRef.current };
    };
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      setZoom((pinch.zoom * apart(e.touches)) / pinch.dist);
    };
    const end = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return; // plain wheel scrolls
      e.preventDefault();
      setZoom(zoomRef.current * Math.exp(-e.deltaY * 0.01));
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('wheel', wheel);
    };
  }, [surface, setZoom]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === '+' || e.key === '=') setZoom(stepZoom(zoomRef.current, 1));
      else if (e.key === '-') setZoom(stepZoom(zoomRef.current, -1));
      else if (e.key === '0') setZoom(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [setZoom]);

  return { zoom, setZoom };
}

/** Smaller, the size (tap: back to 100%), larger. */
export function ZoomButtons({ zoom, setZoom }: { zoom: number; setZoom: (z: number) => void }) {
  return (
    <div className="pdfv-zoom" role="group" aria-label="ย่อ-ขยาย">
      <button type="button" className="pdfv-btn" aria-label="ย่อ" title="ย่อ (-)" disabled={zoom <= MIN_ZOOM} onClick={() => setZoom(stepZoom(zoom, -1))}>
        <ZoomOut size={19} aria-hidden />
      </button>
      <button type="button" className="pdfv-btn pdfv-zoom-size" aria-label="ขนาดเดิม" title="ขนาดเดิม (0)" onClick={() => setZoom(1)}>
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className="pdfv-btn" aria-label="ขยาย" title="ขยาย (+)" disabled={zoom >= MAX_ZOOM} onClick={() => setZoom(stepZoom(zoom, 1))}>
        <ZoomIn size={19} aria-hidden />
      </button>
    </div>
  );
}
