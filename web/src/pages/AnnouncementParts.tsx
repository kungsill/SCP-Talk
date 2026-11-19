import { chat, type AnnouncementLink, type FileInfo } from '../lib/api';
import { LinkPreview } from './LinkPreview';
import { FileCard } from './FileCard';

/** Announcement text with web links that open (never rendered as HTML). */
export function LinkedText({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/(https?:\/\/[^\s<>"']+)/g);
  return (
    <p className={className}>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer">
            {p}
          </a>
        ) : (
          p
        ),
      )}
    </p>
  );
}

/** The files attached to an announcement. */
export function AnnouncementFiles({ files }: { files?: FileInfo[] }) {
  if (!files?.length) return null;
  return (
    <div className="ann-files" aria-label="ไฟล์แนบ">
      {files.map((f) => (
        <FileCard key={f.id} name={f.name} size={f.size} mime={f.mime} load={() => chat.fileBlob(f.id)} />
      ))}
    </div>
  );
}

/** The web links attached to an announcement, as cards. */
export function AnnouncementLinks({ links }: { links?: AnnouncementLink[] }) {
  if (!links?.length) return null;
  return (
    <div className="ann-links" aria-label="ลิงก์แนบ">
      {links.map((l, i) => (
        <LinkPreview key={i + l.url} url={l.url} title={l.title} always />
      ))}
    </div>
  );
}

/** "forms.gle/abc" -> "https://forms.gle/abc"; null when it is not a web link. */
export function normalizeLink(raw: string): string | null {
  let v = raw.trim();
  if (!v) return null;
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  try {
    const u = new URL(v);
    return u.hostname.includes('.') ? u.toString() : null;
  } catch {
    return null;
  }
}
