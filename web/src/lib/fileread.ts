import { viewKindFor } from './officeview';

/** How a file opens to read inside the app, or null when it can only be downloaded. */
export type ReadKind = 'pdf' | 'office' | null;

export function readKind(name: string, mime = ''): ReadKind {
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  return viewKindFor(name) ? 'office' : null;
}
