import { useEffect, useState } from 'react';
import { Link2 } from 'lucide-react';
import { request } from '../lib/api';

// The card under a message that has a web link: picture, site, title and
// description, fetched once per link for the whole page.

interface Preview {
  url: string;
  host: string;
  title?: string;
  description?: string;
  siteName?: string;
  image?: string;
}

const cache = new Map<string, Promise<Preview | null>>();

function load(url: string): Promise<Preview | null> {
  let p = cache.get(url);
  if (!p) {
    p = request<Preview>('GET', '/api/v1/link-preview?url=' + encodeURIComponent(url)).catch(() => null);
    cache.set(url, p);
  }
  return p;
}

/** The first web link in a message, if any. */
export function firstLink(text: string): string | null {
  const m = /https?:\/\/[^\s<>"']+/.exec(text);
  return m ? m[0].replace(/[).,!?]+$/, '') : null;
}

export function LinkPreview({ url, title, always = false }: { url: string; title?: string; always?: boolean }) {
  const [p, setP] = useState<Preview | null>(null);
  useEffect(() => {
    let live = true;
    setP(null);
    void load(url).then((x) => live && setP(x));
    return () => {
      live = false;
    };
  }, [url]);
  if (!p || (!p.title && !p.description)) {
    if (!always) return null;
    let host = url;
    try {
      host = new URL(url).hostname;
    } catch {
      /* shown as typed */
    }
    return (
      <a className="link-preview plain" href={url} target="_blank" rel="noopener noreferrer">
        <span className="link-preview-icon" aria-hidden>
          <Link2 size={20} />
        </span>
        <span className="link-preview-text">
          <strong className="link-preview-title">{title || host}</strong>
          <span className="link-preview-host">{url}</span>
        </span>
      </a>
    );
  }
  return (
    <a className="link-preview" href={url} target="_blank" rel="noopener noreferrer">
      <span className="link-preview-text">
        {(title || p.title) && <strong className="link-preview-title">{title || p.title}</strong>}
        {p.description && <span className="link-preview-desc">{p.description}</span>}
        <span className="link-preview-host">{p.siteName || p.host}</span>
      </span>
      {p.image && <img className="link-preview-img" src={p.image} alt="" loading="lazy" />}
    </a>
  );
}
