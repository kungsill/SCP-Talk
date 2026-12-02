// Reading Office files on a phone, without the desktop-style SCP Office apps:
// spreadsheets become plain tables, slides become cards of their text and
// pictures. Everything is rendered by React (escaped), never as raw HTML.

import type JSZip from 'jszip';

/** A phone-sized screen: Office files open in the reading view there. */
export function phoneScreen(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(max-width: 760px)').matches === true;
}

export type ViewKind = 'docx' | 'sheet' | 'slides' | 'text' | null;

/** Which reading view a file name gets (null: phones cannot read it here). */
export function viewKindFor(name: string): ViewKind {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (['docx', 'docm', 'dotx'].includes(ext)) return 'docx';
  if (['xlsx', 'xlsm', 'xls', 'ods', 'csv'].includes(ext)) return 'sheet';
  if (ext === 'pptx') return 'slides';
  if (['txt', 'md'].includes(ext)) return 'text';
  return null;
}

export interface Sheet {
  name: string;
  rows: string[][];
  /** More rows or columns than shown. */
  cut: boolean;
}

const MAX_ROWS = 1000;
const MAX_COLS = 40;

/** Every sheet as rows of displayed text (dates and numbers as formatted in the file). */
export async function readSheets(bytes: ArrayBuffer): Promise<Sheet[]> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(bytes, { type: 'array', cellDates: false });
  return wb.SheetNames.map((name) => {
    const all = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: false, defval: '', blankrows: false });
    let cut = all.length > MAX_ROWS;
    const rows = all.slice(0, MAX_ROWS).map((r) => {
      if (r.length > MAX_COLS) cut = true;
      return r.slice(0, MAX_COLS).map((c) => (c == null ? '' : String(c)));
    });
    // Drop columns that are empty all the way down (trailing ones).
    const width = rows.reduce((w, r) => {
      let last = r.length;
      while (last > 0 && r[last - 1] === '') last--;
      return Math.max(w, last);
    }, 0);
    return { name, rows: rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')), cut };
  });
}

export interface Slide {
  title: string;
  lines: string[];
  /** Object URLs of the pictures on the slide (revoke with releaseSlides). */
  images: string[];
}

const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml');

/** Relationship id → zip path, for the part at `part` (e.g. ppt/slides/slide1.xml). */
async function rels(zip: JSZip, part: string): Promise<Map<string, string>> {
  const dir = part.slice(0, part.lastIndexOf('/'));
  const relPath = `${dir}/_rels/${part.slice(dir.length + 1)}.rels`;
  const text = await zip.file(relPath)?.async('string');
  const out = new Map<string, string>();
  if (!text) return out;
  for (const r of Array.from(xml(text).getElementsByTagName('Relationship'))) {
    const target = r.getAttribute('Target') ?? '';
    if (r.getAttribute('TargetMode') === 'External') continue;
    out.set(r.getAttribute('Id') ?? '', resolve(dir, target));
  }
  return out;
}

/** "ppt/slides" + "../media/image1.png" → "ppt/media/image1.png". */
export function resolve(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };

/** The slides of a .pptx in order: title, text lines and pictures. */
export async function readSlides(bytes: ArrayBuffer): Promise<Slide[]> {
  const { default: JSZipCtor } = await import('jszip');
  const zip = await JSZipCtor.loadAsync(bytes);
  const pres = await zip.file('ppt/presentation.xml')?.async('string');
  if (!pres) throw new Error('ไม่ใช่ไฟล์ PowerPoint (.pptx)');
  const presRels = await rels(zip, 'ppt/presentation.xml');
  const ids = Array.from(xml(pres).getElementsByTagNameNS(P_NS, 'sldId')).map((e) => e.getAttributeNS(R_NS, 'id') ?? '');
  const slides: Slide[] = [];
  for (const id of ids) {
    const path = presRels.get(id);
    const text = path && (await zip.file(path)?.async('string'));
    if (!path || !text) continue;
    const doc = xml(text);
    const slideRels = await rels(zip, path);
    let title = '';
    const lines: string[] = [];
    for (const sp of Array.from(doc.getElementsByTagNameNS(P_NS, 'sp'))) {
      const ph = sp.getElementsByTagNameNS(P_NS, 'ph')[0]?.getAttribute('type') ?? '';
      const paras = Array.from(sp.getElementsByTagNameNS(A_NS, 'p'))
        .map((p) => Array.from(p.getElementsByTagNameNS(A_NS, 't')).map((t) => t.textContent ?? '').join(''))
        .map((s) => s.trim())
        .filter(Boolean);
      if (!paras.length) continue;
      if (!title && (ph === 'title' || ph === 'ctrTitle')) title = paras.join(' ');
      else lines.push(...paras);
    }
    // Table cells (a:tbl) are inside graphic frames, not shapes.
    for (const tc of Array.from(doc.getElementsByTagNameNS(A_NS, 'tc'))) {
      const s = Array.from(tc.getElementsByTagNameNS(A_NS, 't')).map((t) => t.textContent ?? '').join('').trim();
      if (s) lines.push(s);
    }
    const images: string[] = [];
    for (const blip of Array.from(doc.getElementsByTagNameNS(A_NS, 'blip'))) {
      const media = slideRels.get(blip.getAttributeNS(R_NS, 'embed') ?? '');
      const type = IMAGE_TYPES[media?.split('.').pop()?.toLowerCase() ?? ''];
      const file = media && type ? zip.file(media) : null;
      if (file) images.push(URL.createObjectURL(new Blob([await file.async('arraybuffer')], { type })));
    }
    slides.push({ title, lines, images });
  }
  return slides;
}

export function releaseSlides(slides: Slide[]) {
  for (const s of slides) s.images.forEach((u) => URL.revokeObjectURL(u));
}

/** Links in a rendered Word file: only web, mail and in-document links stay clickable. */
export function safeHref(href: string | null): boolean {
  if (!href) return false;
  if (href.startsWith('#')) return true;
  try {
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(href, location.href).protocol);
  } catch {
    return false;
  }
}
