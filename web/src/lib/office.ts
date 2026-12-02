// SCP Office in the browser: which app edits a Drive file, and how a save goes back.

export type OfficeApp = 'word' | 'grid' | 'deck' | 'pdf';

const EXT: Record<string, OfficeApp> = {
  docx: 'word', docm: 'word', dotx: 'word', doc: 'word', odt: 'word', rtf: 'word', txt: 'word', md: 'word',
  xlsx: 'grid', xlsm: 'grid', xls: 'grid', ods: 'grid', csv: 'grid',
  pptx: 'deck', ppt: 'deck', odp: 'deck',
  pdf: 'pdf',
};

export const OFFICE_NAMES: Record<OfficeApp, string> = { word: 'WordSCP', grid: 'GridSCP', deck: 'DeckSCP', pdf: 'PdfSCP' };

const ext = (name: string) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
};

/** The app that opens this file, or null. */
export function officeAppFor(name: string): OfficeApp | null {
  return EXT[ext(name)] ?? null;
}

/** Whether the file can be opened online with an app the server has. */
export function canEditOnline(name: string, installed: string[]): boolean {
  const app = officeAppFor(name);
  return !!app && installed.includes(app);
}

/**
 * Where a save goes: a new version of the file when the app wrote the same
 * format, otherwise a new file beside it (e.g. a .doc saved as .docx).
 */
export function saveTarget(original: string, saved: string): { replace: boolean; name: string } {
  return ext(original) === ext(saved) ? { replace: true, name: original } : { replace: false, name: saved };
}

/** The file name from a download's Content-Disposition header. */
export function filenameFromDisposition(header: string | null): string {
  if (!header) return '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      /* fall back to the plain name */
    }
  }
  const plain = /filename="([^"]*)"/i.exec(header);
  return plain ? plain[1] : '';
}

/** Who else has the file open: "A", "A และ B", "A และอีก N คน"; empty when nobody. */
export function editorsText(editors: { name: string }[]): string {
  if (editors.length === 0) return '';
  if (editors.length === 1) return editors[0].name;
  if (editors.length === 2) return `${editors[0].name} และ ${editors[1].name}`;
  return `${editors[0].name} และอีก ${editors.length - 1} คน`;
}

/** A Drive file name from the title: no path or reserved characters. */
export function officeFileName(title: string, ext: string): string {
  return `${title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'เอกสารใหม่'}.${ext}`;
}
