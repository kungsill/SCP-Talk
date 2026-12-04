// Slides for the meeting whiteboard: a PDF, or pictures (one per page), turned
// page by page into JPEG pictures the presenter's browser sends to the room.
// The file itself never leaves the presenter's computer.
import { MAX_SLIDES } from './board';

export interface Deck {
  name: string;
  pages: number;
  /** Page i (from 0) as a JPEG, at most `SLIDE_PX` wide. */
  render(i: number): Promise<Blob>;
}

export const SLIDE_PX = 1600;

/** Why these files cannot be shown, or '' when they can. */
export function slidesProblem(files: { name: string; type: string; size: number }[]): string {
  if (!files.length) return 'ยังไม่ได้เลือกไฟล์';
  const pdf = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  const pics = files.filter((f) => f.type.startsWith('image/'));
  if (files.some((f) => /\.(pptx?|key|odp)$/i.test(f.name))) return 'เปิดไฟล์ PowerPoint โดยตรงไม่ได้ กรุณาบันทึกเป็น PDF ก่อน (File › Save As › PDF)';
  if (pdf.length + pics.length !== files.length) return 'เปิดได้เฉพาะ PDF หรือรูปภาพ';
  if (pdf.length > 1 || (pdf.length && pics.length)) return 'เลือก PDF ได้ทีละ 1 ไฟล์ หรือเลือกรูปหลายรูป';
  if (pics.length > MAX_SLIDES) return `เลือกรูปได้ไม่เกิน ${MAX_SLIDES} รูป`;
  if (files.some((f) => f.size > 100 * 1024 * 1024)) return 'ไฟล์ใหญ่เกิน 100 MB';
  return '';
}

function toJpeg(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('jpeg'))), 'image/jpeg', 0.85));
}

function canvasFor(w: number, h: number) {
  const scale = Math.min(1, SLIDE_PX / w, SLIDE_PX / h);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  return { c, g, scale };
}

export async function openDeck(files: File[]): Promise<Deck> {
  const problem = slidesProblem(files);
  if (problem) throw new Error(problem);
  const first = files[0];
  if (first.type.startsWith('image/')) {
    const pics = [...files].sort((a, b) => a.name.localeCompare(b.name, 'th', { numeric: true }));
    return {
      name: pics.length === 1 ? first.name : `${pics.length} รูป`,
      pages: pics.length,
      async render(i) {
        const bmp = await createImageBitmap(pics[i]);
        const { c, g } = canvasFor(bmp.width, bmp.height);
        g.drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close();
        return toJpeg(c);
      },
    };
  }
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const doc = await pdfjs.getDocument({ data: await first.arrayBuffer(), isEvalSupported: false }).promise;
  if (doc.numPages > MAX_SLIDES) throw new Error(`PDF มีเกิน ${MAX_SLIDES} หน้า`);
  return {
    name: first.name,
    pages: doc.numPages,
    async render(i) {
      const page = await doc.getPage(i + 1);
      const base = page.getViewport({ scale: 1 });
      const { c, g, scale } = canvasFor(base.width * 2, base.height * 2); // sharp text: up to 2x, then capped
      await page.render({ canvasContext: g, viewport: page.getViewport({ scale: 2 * scale }) }).promise;
      return toJpeg(c);
    },
  };
}
