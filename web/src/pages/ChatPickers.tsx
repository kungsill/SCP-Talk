import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Search } from 'lucide-react';
import { blobUrl, errorMessage, fun, type GifResult, type OrgSticker } from '../lib/api';
import { EMOJI_GROUPS, REACTIONS, findSticker, loadStickers, orgStickerPath, stickerSrc, withOrgPacks, type ReactionChip, type StickerCatalog } from '../lib/chatfun';

/** Built-in packs plus the organization's own, once loaded (null until then). */
export function useStickers(orgId?: string | null): StickerCatalog | null {
  const [catalog, setCatalog] = useState<StickerCatalog | null>(null);
  useEffect(() => {
    let live = true;
    const own: Promise<OrgSticker[]> = orgId ? fun.orgStickers(orgId).catch(() => []) : Promise.resolve([]);
    void Promise.all([loadStickers(), own]).then(([c, mine]) => live && setCatalog(c || mine.length ? withOrgPacks(c, mine) : null));
    return () => {
      live = false;
    };
  }, [orgId]);
  return catalog;
}

/** An image that needs sign-in (org sticker, GIF preview), as an object URL. */
function useBlob(path: string | null): string | null | 'error' {
  const [url, setUrl] = useState<string | null | 'error'>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    if (path) blobUrl(path).then((u) => live && setUrl(u), () => live && setUrl('error'));
    return () => {
      live = false;
    };
  }, [path]);
  return url;
}

/** A sticker picture: built-in packs are static files, the organization's load signed in. */
export function StickerImg({ id, thumb = false, size, alt = '', onError }: { id: string; thumb?: boolean; size: number; alt?: string; onError?: () => void }) {
  const own = orgStickerPath(id);
  const blob = useBlob(own);
  useEffect(() => {
    if (blob === 'error') onError?.();
  }, [blob, onError]);
  const src = own ? (blob === 'error' ? null : blob) : stickerSrc(id, thumb);
  if (!src) return <span className="sticker-placeholder" style={{ width: size, height: size }} aria-hidden />;
  return <img src={src} alt={alt} width={size} height={size} loading="lazy" onError={onError} />;
}

/** Closes a popover on Escape or a click outside it. */
function useDismiss(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current && !ref.current.contains(t) && !t.closest('[data-picker-toggle]')) onClose();
    };
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', down);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', down);
    };
  }, [onClose]);
  return ref;
}

export function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const [group, setGroup] = useState(0);
  const ref = useDismiss(onClose);
  return (
    <div className="picker emoji-picker" role="dialog" aria-label="เลือกอิโมจิ" ref={ref}>
      <div className="picker-tabs" role="tablist">
        {EMOJI_GROUPS.map((g, i) => (
          <button key={g.name} type="button" role="tab" aria-selected={i === group} title={g.name} aria-label={g.name} onClick={() => setGroup(i)}>
            {g.icon}
          </button>
        ))}
      </div>
      <div className="emoji-grid">
        {EMOJI_GROUPS[group].emoji.map((e) => (
          <button key={e} type="button" onClick={() => onPick(e)} aria-label={e}>
            {e}
          </button>
        ))}
      </div>
    </div>
  );
}

interface StickerPickerProps {
  catalog: StickerCatalog | null;
  /** GIPHY search is set up on the server. */
  gifSearch: boolean;
  onPick: (id: string) => void;
  onGif: (gif: GifResult) => void;
  onDeviceGif: (file: File) => void;
  onClose: () => void;
}

const GIF_TAB = -1;

export function StickerPicker({ catalog, gifSearch, onPick, onGif, onDeviceGif, onClose }: StickerPickerProps) {
  const [pack, setPack] = useState(0);
  const ref = useDismiss(onClose);
  const fileInput = useRef<HTMLInputElement>(null);
  const p = pack === GIF_TAB ? undefined : catalog?.packs[pack];
  return (
    <div className="picker sticker-picker" role="dialog" aria-label="เลือกสติกเกอร์" ref={ref}>
      <div className="picker-tabs" role="tablist">
        {catalog?.packs.map((x, i) => (
          <button key={i} type="button" role="tab" aria-selected={i === pack} className="pack-tab" onClick={() => setPack(i)}>
            {x.stickers[0] && <StickerImg id={`${x.id}/${x.stickers[0].id}`} thumb size={22} />}
            {x.name}
          </button>
        ))}
        {gifSearch && (
          <button type="button" role="tab" aria-selected={pack === GIF_TAB} className="pack-tab gif-tab" onClick={() => setPack(GIF_TAB)}>
            GIF
          </button>
        )}
      </div>
      {pack === GIF_TAB ? (
        <GifPanel onGif={onGif} />
      ) : !catalog ? (
        <p className="muted small pad">กำลังโหลดสติกเกอร์…</p>
      ) : (
        <div className="sticker-grid">
          {p?.stickers.map((s) => (
            <button key={s.id} type="button" title={s.label} aria-label={'สติกเกอร์ ' + (s.label || p.name)} onClick={() => onPick(`${p.id}/${s.id}`)}>
              <StickerImg id={`${p.id}/${s.id}`} thumb size={72} />
              {s.caption && <span>{s.caption}</span>}
            </button>
          ))}
        </div>
      )}
      <div className="picker-foot">
        <input
          ref={fileInput}
          type="file"
          accept="image/gif,image/webp,image/png"
          hidden
          aria-label="เลือกไฟล์ GIF"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onDeviceGif(f);
            e.target.value = '';
          }}
        />
        <button type="button" className="btn ghost small" onClick={() => fileInput.current?.click()}>
          <ImagePlus size={15} aria-hidden /> GIF จากเครื่อง
        </button>
        <span className="picker-credit grow">{pack === GIF_TAB ? 'Powered by GIPHY' : p?.credit}</span>
      </div>
    </div>
  );
}

/** Search GIPHY through our server; the first view shows what is trending. */
function GifPanel({ onGif }: { onGif: (gif: GifResult) => void }) {
  const [q, setQ] = useState('');
  const [gifs, setGifs] = useState<GifResult[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | string>('loading');
  useEffect(() => {
    let live = true;
    setState('loading');
    const t = setTimeout(() => {
      fun.searchGifs(q.trim()).then(
        (r) => {
          if (!live) return;
          setGifs(r.gifs);
          setNext(r.next);
          setState('ready');
        },
        (e) => live && setState(errorMessage(e)),
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  async function more() {
    if (next == null) return;
    const r = await fun.searchGifs(q.trim(), next).catch(() => null);
    if (r) {
      setGifs((g) => [...g, ...r.gifs.filter((x) => !g.some((y) => y.id === x.id))]);
      setNext(r.next);
    }
  }
  return (
    <div className="gif-panel">
      <label className="search gif-search">
        <Search size={16} aria-hidden />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="ค้นหา GIF เช่น ขอบคุณ, cat, happy" aria-label="ค้นหา GIF" />
      </label>
      {state !== 'ready' && state !== 'loading' && <p className="muted small pad">{state}</p>}
      <div className="gif-grid" aria-busy={state === 'loading'}>
        {gifs.map((g) => (
          <button key={g.id} type="button" title={g.title} aria-label={'GIF ' + (g.title || g.id)} onClick={() => onGif(g)}>
            <GifThumb id={g.id} />
          </button>
        ))}
        {state === 'ready' && gifs.length === 0 && <p className="muted small pad">ไม่พบ GIF</p>}
      </div>
      {next != null && (
        <button type="button" className="btn ghost small gif-more" onClick={() => void more()}>
          ดูเพิ่ม
        </button>
      )}
    </div>
  );
}

function GifThumb({ id }: { id: string }) {
  const src = useBlob(`/api/v1/gifs/${encodeURIComponent(id)}/preview`);
  return src && src !== 'error' ? <img src={src} alt="" /> : <span className="gif-placeholder" aria-hidden />;
}

/** A sticker as sent in chat: the picture, plus its caption for captioned packs. */
export function StickerView({ id, catalog }: { id: string; catalog: StickerCatalog | null }) {
  const info = findSticker(id, catalog);
  const [broken, setBroken] = useState(false);
  if ((!stickerSrc(id) && !orgStickerPath(id)) || broken) return <span className="muted">[สติกเกอร์]</span>;
  return (
    <span className="sticker">
      <StickerImg id={id} size={132} alt={'สติกเกอร์ ' + (info?.label ?? '')} onError={() => setBroken(true)} />
      {info?.caption && <span className="sticker-caption">{info.caption}</span>}
    </span>
  );
}

/** The quick reactions row (in the message menu and on hover). */
export function ReactionBar({ current, onPick }: { current: string | null; onPick: (emoji: string | null) => void }) {
  return (
    <div className="reaction-bar" role="group" aria-label="ตอบด้วยอิโมจิ">
      {REACTIONS.map((e) => (
        <button key={e} type="button" className={e === current ? 'on' : undefined} aria-pressed={e === current} aria-label={'ตอบด้วย ' + e} onClick={() => onPick(e === current ? null : e)}>
          {e}
        </button>
      ))}
    </div>
  );
}

/** Reaction counts under a bubble; tapping one adds or removes mine. */
export function ReactionChips({ chips, onToggle }: { chips: ReactionChip[]; onToggle: (emoji: string, mine: boolean) => void }) {
  if (chips.length === 0) return null;
  return (
    <div className="reactions">
      {chips.map((c) => (
        <button key={c.emoji} type="button" className={'reaction' + (c.mine ? ' mine' : '')} title={c.title} aria-label={`${c.emoji} ${c.count} คน: ${c.title}`} aria-pressed={c.mine} onClick={() => onToggle(c.emoji, c.mine)}>
          {c.emoji}
          {c.count > 1 && <span>{c.count}</span>}
        </button>
      ))}
    </div>
  );
}
